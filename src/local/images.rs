//! Image metadata projection. History command lines, environment / label values
//! and arbitrary command arguments must never enter HTTP responses or logs.
use super::*;
use std::net::IpAddr;
use std::time::Duration;

pub(super) fn pinned(a: &Value) -> Result<&str> {
    let id = field(a, "imageId");
    if !id.strip_prefix("sha256:").is_some_and(engine::full_id) {
        return Err("Select an existing local image by its complete SHA-256 ID.".into());
    }
    Ok(id)
}
fn command(input: &Value) -> Value {
    let Some(argv) = input.as_array().filter(|v| !v.is_empty()) else {
        return Value::Null;
    };
    let cmd = argv[0]
        .as_str()
        .filter(|v| {
            v.len() <= 128
                && v.split('/')
                    .filter(|v| !v.is_empty())
                    .all(engine::valid_name)
        })
        .unwrap_or("[hidden]");
    json!({"executable":cmd,"arguments":argv.len()-1})
}
fn operation(raw: &str) -> &'static str {
    let trimmed = raw
        .rsplit_once("#(nop)")
        .map(|(_, v)| v.trim())
        .unwrap_or(raw.trim());
    match trimmed.split_whitespace().next().unwrap_or_default() {
        "ADD" => "ADD",
        "COPY" => "COPY",
        "ENV" => "ENV",
        "RUN" => "RUN",
        "CMD" => "CMD",
        "ARG" => "ARG",
        "WORKDIR" => "WORKDIR",
        "LABEL" => "LABEL",
        "SHELL" => "SHELL",
        "HEALTHCHECK" => "HEALTHCHECK",
        "ENTRYPOINT" => "ENTRYPOINT",
        "USER" => "USER",
        "EXPOSE" => "EXPOSE",
        "STOPSIGNAL" => "STOPSIGNAL",
        "VOLUME" => "VOLUME",
        "/bin/sh" => "RUN",
        _ => "Layer",
    }
}

fn describe(info: &Value, history: &[Value]) -> Value {
    let config = &info["Config"];
    let env = config["Env"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s.as_str()?.split_once('=').map(|p| p.0))
        .filter(|s| engine::valid_name(s))
        .take(256)
        .collect::<Vec<_>>();
    let keys = |key: &str| {
        config[key]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(k, _)| k.chars().take(160).collect::<String>())
            .take(256)
            .collect::<Vec<_>>()
    };
    let operations = history
        .iter()
        .take(1024)
        .map(|row| {
            let size = row["Size"]
                .as_u64()
                .or_else(|| row["Size"].as_str()?.parse::<u64>().ok());
            json!({"step":operation(field(row,"CreatedBy")),"size":size,"created":row["CreatedAt"]})
        })
        .collect::<Vec<_>>();
    json!({
        "id":info["Id"],"size":info["Size"],"os":info["Os"],"architecture":info["Architecture"],"variant":info["Variant"],
        "created":info["Created"],"layers":info["RootFS"]["Layers"],"entrypoint":command(&config["Entrypoint"]),
        "command":command(&config["Cmd"]),"user":config["User"],"ports":keys("ExposedPorts"),"volumes":keys("Volumes"),
        "labels":keys("Labels"),"environment":env,"history":operations
    })
}
pub(super) async fn explore(ctx: &str, a: &Value) -> Result<Value> {
    let id = pinned(a)?;
    let inspect = ["image", "inspect", "--format", "{{json .}}", id];
    let history = [
        "image",
        "history",
        "--no-trunc",
        "--human=false",
        "--format",
        "{{json .}}",
        id,
    ];
    let (info, steps) = tokio::join!(read(ctx, &inspect), rows(ctx, &history));
    let err = "The local image changed or is unavailable. Refresh the image list.";
    let info: Value = serde_json::from_str(&info.map_err(|_| err)?).map_err(|_| err)?;
    if info["Id"] != id {
        return Err(err.into());
    }
    let mut result = describe(&info, steps.as_deref().unwrap_or_default());
    result["historyAvailable"] = json!(steps.is_ok());
    Ok(result)
}

fn safe_path(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 512
        && s.split('/').all(|segment| {
            !matches!(segment, "" | "." | "..")
                && !segment.starts_with('-')
                && segment
                    .bytes()
                    .all(|v| v.is_ascii_alphanumeric() || b"._-+".contains(&v))
        })
}

fn context_host(url: &str, dockerfile: &str) -> Result<String> {
    let err = "Use a public HTTPS .git repository or tar archive and a relative Dockerfile path. Credentials and query strings are unsupported.";
    let (host, path) = url
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .ok_or(err)?;
    if !host.contains('.')
        || host.len() > 253
        || host.contains([':', '@'])
        || !engine::valid_registry(host)
        || host.parse::<IpAddr>().is_ok()
        || host.split('.').next_back().is_none_or(|t| {
            !t.bytes().all(|c| c.is_ascii_alphabetic())
                || matches!(t, "local" | "localhost" | "internal" | "lan" | "home")
        })
        || !safe_path(dockerfile)
    {
        return Err(err.into());
    }
    let (path, revision) = path
        .split_once('#')
        .map(|(p, r)| (p, Some(r)))
        .unwrap_or((path, None));
    if !safe_path(path)
        || (path.ends_with(".git")
            && revision.is_some_and(|r| {
                let (rev, sub) = r
                    .split_once(':')
                    .map(|(r, s)| (r, Some(s)))
                    .unwrap_or((r, None));
                !safe_path(rev) || sub.is_some_and(|s| !safe_path(s))
            }))
        || (!path.ends_with(".git")
            && (revision.is_some()
                || ![".tar", ".tar.gz", ".tgz", ".tar.xz", ".tar.bz2"]
                    .iter()
                    .any(|e| path.ends_with(e))))
    {
        return Err(err.into());
    }
    Ok(host.into())
}
fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v) => {
            let [a, b, _, _] = v.octets();
            !v.is_private()
                && !v.is_loopback()
                && !v.is_multicast()
                && !v.is_documentation()
                && !v.is_link_local()
                && a != 0
                && a < 224
                && !matches!((a, b), (100, 64..=127) | (198, 18..=19) | (192, 0))
        }
        IpAddr::V6(v) => {
            v.segments()[0] >> 13 == 1
                && !matches!(v.segments(), [0x2001, 0xdb8, ..] | [0x2002, ..])
        }
    }
}
pub(super) async fn remote(ctx: &str, a: &Value) -> Result<Value> {
    let target = field(a, "name");
    engine::tag_parts(target)?;
    policy::check_image(target)?;
    let url = field(a, "url");
    let dockerfile = field(a, "file");
    let host = context_host(url, dockerfile)?;
    if a["confirm"] != target {
        return Err("Type the image tag to authorize this remote build.".into());
    }
    let err =
        "The source must resolve to public addresses. Private and local hosts are unsupported.";
    let mut addrs = tokio::time::timeout(
        Duration::from_secs(8),
        tokio::net::lookup_host((host.as_str(), 443)),
    )
    .await
    .map_err(|_| err)?
    .map_err(|_| err)?
    .peekable();
    if addrs.peek().is_none() || !addrs.all(|address| public(address.ip())) {
        return Err(err.into());
    }
    // BuildKit fetches the context. Validation checks the initial URL only;
    // administrators must trust the origin, redirects and Dockerfile.
    run(
        Some(ctx),
        &["build", "--file", dockerfile, "--tag", target, url],
        None,
        1200,
    )
    .await
    .map_err(
        |_| "Remote build failed. Check source access, Dockerfile path, BuildKit and engine logs.",
    )?;
    Ok(json!({"text":format!("Built {target} from {host}.")}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inspect_does_not_expose_values() {
        let d = describe(
            &json!({"Config":{"Env":["KEY=secret"],"Labels":{"example":"secret"},"Entrypoint":["node","secret"],"Cmd":["echo","secret"]}}),
            &[json!({"CreatedBy":"RUN secret","Size":"321"})],
        );
        assert!(!d.to_string().contains("secret"));
        assert_eq!(d["command"]["executable"], "echo");
        assert_eq!(d["history"][0]["size"], 321);
    }
    #[test]
    fn remote_sources_are_explicit() {
        for value in [
            "https://example.org/org/a.git#main:src",
            "https://example.org/context.tar.gz",
        ] {
            assert!(context_host(value, "ops/Dockerfile").is_ok());
            assert!(context_host(value, "../Dockerfile").is_err())
        }
        for value in [
            "file:///etc/hosts",
            "https://127.0.0.1/a.tar",
            "https://user@example.org/a.git",
            "https://host.local/a.git",
            "https://example.org/a.tar?token=bad",
            "https://example.org/a.git#main:../etc",
            "https://example.org/a.tar#temp",
        ] {
            assert!(context_host(value, "Dockerfile").is_err(), "{value}")
        }
        for ip in [
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "::ffff:127.0.0.1",
            "::1",
            "fc00::1",
        ] {
            assert!(!public(ip.parse().unwrap()))
        }
    }
}
