//! Import public, credential-free catalog snapshots. Never reuse a server
//! proxy, credential store or redirects. Pin the verified address for curl.
use super::*;
use std::net::{IpAddr, Ipv4Addr};

const URL: &str = "Use a public HTTPS catalog URL on port 443 without credentials, redirects, escapes or query parameters. For internal catalogs, import a local JSON file.";
const INVALID: &str =
    "Supply a JSON catalog with a templates array of 1–300 entries, at most 1 MiB.";
const FETCH: &str = "Catalog download failed. Check public IPv4 DNS, HTTPS, the 1 MiB limit and curl on the server.";

fn host(url: &str) -> Result<&str> {
    if !credential_url(url) {
        return Err(URL.into());
    }
    let host = url
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .ok_or(URL)?
        .0;
    let host = host.strip_suffix(":443").unwrap_or(host);
    if host.contains(':')
        || !host
            .rsplit_once('.')
            .is_some_and(|(_, tld)| tld.len() >= 2 && tld.bytes().all(|c| c.is_ascii_lowercase()))
        || [
            ".local",
            ".localhost",
            ".internal",
            ".arpa",
            ".test",
            ".invalid",
            ".example",
        ]
        .iter()
        .any(|suffix| host.ends_with(suffix))
    {
        return Err(URL.into());
    }
    Ok(host)
}

fn allowed(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_documentation()
        || a == 0
        || a >= 224
        || a == 100 && (64..=127).contains(&b)
        || a == 192 && b == 0 && c == 0
        || a == 192 && b == 88 && c == 99
        || a == 198 && (b == 18 || b == 19))
}

async fn fetch(url: &str) -> Result<Value> {
    let name = host(url)?;
    let answers = timeout(Duration::from_secs(5), tokio::net::lookup_host((name, 443)))
        .await
        .map_err(|_| FETCH)?
        .map_err(|_| FETCH)?;
    let mut address = None;
    for answer in answers {
        if let IpAddr::V4(ip) = answer.ip() {
            if !allowed(ip) {
                return Err(URL.into());
            }
            address = Some(ip);
        }
    }
    let ip = address.ok_or(FETCH)?;
    let mut cmd = command("curl");
    cmd.args([
        "--disable",
        "--silent",
        "--fail",
        "--globoff",
        "--proto",
        "=https",
        "--max-filesize",
        "1048576",
        "--connect-timeout",
        "5",
        "--max-time",
        "15",
        "--ipv4",
        "--resolve",
        &format!("{name}:443:{ip}"),
        "--write-out",
        "%{response_code}",
        "--url",
        url,
    ]);
    let body = execute(&mut cmd, Duration::from_secs(16), 1048579, FETCH).await?;
    serde_json::from_slice(body.strip_suffix(b"200").ok_or(FETCH)?).map_err(|_| INVALID.into())
}
fn entries(input: &Value) -> Result<&Vec<Value>> {
    let list = input
        .get("templates")
        .unwrap_or(input)
        .as_array()
        .ok_or(INVALID)?;
    if list.is_empty()
        || list.len() > 300
        || !list.iter().all(Value::is_object)
        || serde_json::to_vec(input).map_err(|_| INVALID)?.len() > 1024 * 1024
    {
        return Err(INVALID.into());
    }
    Ok(list)
}

pub(super) async fn action(root: &Path, args: &Value) -> Result<Value> {
    let dir = root.join("catalog");
    private_dir(&dir, true)?;
    let current = dir.join("snapshot");
    let existing = if current.try_exists().map_err(|_| STORAGE)? {
        protect(&current, false)?;
        serde_json::from_slice(&crate::vault::read_private(&current)?).map_err(|_| STORAGE)?
    } else {
        json!({"templates":[]})
    };
    let action = args["action"].as_str().unwrap_or("get");
    if action == "get" {
        return Ok(existing);
    }
    if args["revision"] != existing["revision"] {
        return Err("The shared catalog changed. Reload before replacing it.".into());
    }
    if action == "remove" {
        fs::remove_file(current).map_err(|_| STORAGE)?;
        return Ok(json!({"templates":[]}));
    }
    if action != "save" {
        return Err(INVALID.into());
    }
    let url = args["url"].as_str().unwrap_or_default();
    let raw = if url.is_empty() {
        args["catalog"].clone()
    } else {
        fetch(url).await?
    };
    let templates = entries(&raw)?;
    let revision = Uuid::new_v4().simple().to_string();
    let item = json!({"revision":revision,"updated":Timestamp::now().as_second(),"url":url,"templates":templates});
    let temp = dir.join(format!("{revision}.tmp"));
    if let Err(error) =
        crate::vault::save_private(&temp, &serde_json::to_vec(&item).map_err(|_| STORAGE)?)
            .and_then(|_| fs::rename(&temp, current).map_err(|_| STORAGE.into()))
    {
        let _ = fs::remove_file(temp);
        return Err(error);
    }
    Ok(item)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_public_catalog_origins_are_permitted() {
        for value in [
            "https://127.0.0.1/catalog",
            "http://example.org/a",
            "https://catalog.internal/a",
            "https://user:pw@example.org/a",
            "https://example.org/a?token=x",
            "https://example.org:9000/a",
            "https://example.org/a%2Fb",
        ] {
            assert!(host(value).is_err());
        }
        assert_eq!(
            host("https://example.org/catalog.json").unwrap(),
            "example.org"
        );
        for s in [
            "192.168.0.2",
            "127.0.0.1",
            "169.254.169.254",
            "198.18.0.2",
            "192.0.2.1",
            "100.65.0.2",
            "224.0.0.1",
            "0.0.0.0",
            "10.0.0.1",
        ] {
            assert!(!allowed(s.parse().unwrap()));
        }
    }
    #[tokio::test]
    async fn catalog_requires_reviewed_replacement() {
        let d = tempfile::tempdir().unwrap();
        let data = json!({"action":"save","catalog":{"templates":[{"title":"Test","image":"nginx:stable"}]}});
        let response = action(d.path(), &data).await.unwrap();
        assert!(action(d.path(), &data).await.is_err());
        assert_eq!(action(d.path(), &json!({})).await.unwrap(), response);
        action(
            d.path(),
            &json!({"action":"remove","revision":response["revision"]}),
        )
        .await
        .unwrap();
        assert!(entries(&json!({"templates":[1]})).is_err());
    }
}
