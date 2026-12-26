//! Read-only checks for adopting an existing Compose project. Service labels
//! identify a candidate, but cannot establish whether its source is trusted.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const IDS: &str = "Select all containers of one Compose project using unique full Docker IDs.";
const STALE: &str =
    "The Compose container set changed. Refresh the environment and review it again.";
const CONFIG: &str =
    "Could not resolve the Compose project. Check the source, files and variables.";
const HASHES: &str = "Could not verify every service hash. Check the Docker Compose version.";
const MISMATCH: &str = "The services, images, configuration hashes or replica counts do not match the existing project.";
const UNSUPPORTED: &str = "Import requires image-based services with a positive replica count and no build or provider settings.";
const INVENTORY: &str = "Could not verify the current containers in this Docker environment.";
const FORMAT: &str = r#"{"id":{{json .ID}},"state":{{json .State}},"image":{{json .Image}},"project":{{json (.Label "com.docker.compose.project")}},"service":{{json (.Label "com.docker.compose.service")}},"hash":{{json (.Label "com.docker.compose.config-hash")}},"oneoff":{{json (.Label "com.docker.compose.oneoff")}},"protected":{{json (.Label "io.zentauri.protected")}}}"#;

fn full_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn selected(ids: &Value) -> Result<BTreeSet<&str>> {
    let list = ids.as_array().filter(|v| !v.is_empty()).ok_or(IDS)?;
    let mut expected = BTreeSet::new();
    for value in list {
        let id = value.as_str().filter(|s| full_hex(s)).ok_or(IDS)?;
        if !expected.insert(id) {
            return Err(IDS.into());
        }
    }
    Ok(expected)
}

struct Service<'a> {
    image: &'a str,
    hash: &'a str,
    remaining: u64,
}

fn replicas(service: &Value) -> Result<u64> {
    let deploy = &service["deploy"];
    if !(deploy.is_null() || deploy.is_object())
        || !(deploy["mode"].is_null() || deploy["mode"] == "replicated")
        || !service["build"].is_null()
        || !service["provider"].is_null()
    {
        return Err(UNSUPPORTED.into());
    }
    let mut count = None;
    for value in [service.get("scale"), deploy.get("replicas")]
        .into_iter()
        .flatten()
    {
        let n = value.as_u64().filter(|n| *n > 0).ok_or(UNSUPPORTED)?;
        if count.replace(n).is_some_and(|other| other != n) {
            return Err(UNSUPPORTED.into());
        }
    }
    Ok(count.unwrap_or(1))
}

fn services<'a>(model: &'a Value, hashes: &'a [u8]) -> Result<BTreeMap<&'a str, Service<'a>>> {
    let specs = model["services"]
        .as_object()
        .filter(|s| !s.is_empty())
        .ok_or(CONFIG)?;
    let mut result = BTreeMap::new();
    for line in std::str::from_utf8(hashes).map_err(|_| HASHES)?.lines() {
        let mut fields = line.split_ascii_whitespace();
        let name = fields.next().ok_or(HASHES)?;
        let hash = fields.next().filter(|h| full_hex(h)).ok_or(HASHES)?;
        if fields.next().is_some() || result.contains_key(name) {
            return Err(HASHES.into());
        }
        let spec = specs.get(name).ok_or(HASHES)?;
        let image = spec["image"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(UNSUPPORTED)?;
        result.insert(
            name,
            Service {
                image,
                hash,
                remaining: replicas(spec)?,
            },
        );
    }
    if result.len() != specs.len() {
        return Err(HASHES.into());
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Container {
    id: String,
    project: String,
    service: String,
    hash: String,
    oneoff: String,
    protected: String,
    image: String,
    #[serde(default)]
    state: String,
}

fn compare(
    project: &str,
    mut ids: BTreeSet<&str>,
    mut expected: BTreeMap<&str, Service<'_>>,
    rows: &[u8],
) -> Result<()> {
    for line in std::str::from_utf8(rows).map_err(|_| INVENTORY)?.lines() {
        let row: Container = serde_json::from_str(line).map_err(|_| INVENTORY)?;
        if row.project != project || !ids.remove(row.id.as_str()) {
            return Err(STALE.into());
        }
        if !row.oneoff.eq_ignore_ascii_case("false")
            || !(row.protected.is_empty() || row.protected.eq_ignore_ascii_case("false"))
        {
            return Err("Cannot import protected or one-off containers, or containers without a clear Compose identity.".into());
        }
        let service = expected.get_mut(row.service.as_str()).ok_or(MISMATCH)?;
        if service.image != row.image {
            return Err(format!(
                "{} uses a different image. Check the image tag and .env.",
                row.service
            ));
        }
        if service.hash != row.hash {
            return Err(format!(
                "{} configuration differs. Check variables, override order, paths and the Compose version.",
                row.service
            ));
        }
        service.remaining = service.remaining.checked_sub(1).ok_or_else(|| {
            format!(
                "{} has more replicas in Docker than in the file.",
                row.service
            )
        })?;
    }
    if !ids.is_empty() {
        return Err(STALE.into());
    }
    if let Some((name, _)) = expected.iter().find(|(_, s)| s.remaining != 0) {
        return Err(format!(
            "{name} has fewer replicas in Docker than in the file."
        ));
    }
    Ok(())
}

// Only the explicitly selected stack reaches comparison. Do not expose hashes,
// environment values, host paths or the contents of the resolved definition.
fn report(
    project: &str,
    ids: BTreeSet<&str>,
    expected: BTreeMap<&str, Service<'_>>,
    rows: &[u8],
) -> Result<Value> {
    let mut groups: BTreeMap<String, Vec<Container>> = BTreeMap::new();
    let mut remaining = ids.clone();
    for line in std::str::from_utf8(rows).map_err(|_| INVENTORY)?.lines() {
        let row: Container = serde_json::from_str(line).map_err(|_| INVENTORY)?;
        if row.project != project || !remaining.remove(row.id.as_str()) {
            return Err(STALE.into());
        }
        groups.entry(row.service.clone()).or_default().push(row);
    }
    if !remaining.is_empty() {
        return Err(STALE.into());
    }
    let names = groups
        .keys()
        .map(String::as_str)
        .chain(expected.keys().copied())
        .collect::<BTreeSet<_>>();
    let mut list = Vec::new();
    for name in names {
        let desired = expected.get(name);
        let current = groups.get(name).map_or(&[][..], Vec::as_slice);
        let mut differences = vec![];
        let mut unknowns = vec![];
        if current.is_empty() {
            differences.push("Missing in Docker");
        }
        if let Some(d) = desired {
            if current.len() as u64 != d.remaining {
                differences.push("Replica count");
            }
            if current.iter().any(|r| r.image != d.image) {
                differences.push("Image reference");
            }
            if current.iter().any(|r| !full_hex(&r.hash)) {
                unknowns.push("Missing configuration label");
            }
            if current
                .iter()
                .any(|r| full_hex(&r.hash) && r.hash != d.hash)
            {
                differences.push("Compose configuration hash");
            }
        } else {
            differences.push("Missing in file");
        }
        if current
            .iter()
            .any(|r| !r.oneoff.eq_ignore_ascii_case("false"))
        {
            unknowns.push("One-off job or unknown identity");
        }
        if current
            .iter()
            .any(|r| !r.protected.is_empty() && !r.protected.eq_ignore_ascii_case("false"))
        {
            unknowns.push("Protected container");
        }
        list.push(json!({"service":name,"desired":desired.map(|s|s.remaining),"image":desired.map(|s|s.image),
        "differences":differences,"unknowns":unknowns,"current":current.iter().map(|r|json!({"state":r.state,"id":r.id,"image":r.image})).collect::<Vec<_>>()}));
    }
    Ok(json!({"services":list,"matches":compare(project,ids,expected,rows).is_ok()}))
}

pub(super) async fn verify(
    root: &Path,
    project: &Project,
    revision: &Revision,
    ids: &Value,
    policy: &Policy,
) -> Result<()> {
    check(root, project, revision, ids, policy, false)
        .await
        .map(|_| ())
}

pub(super) async fn check(
    root: &Path,
    project: &Project,
    revision: &Revision,
    ids: &Value,
    policy: &Policy,
    preview: bool,
) -> Result<Value> {
    project_name(&project.name)?;
    if !valid_context(&project.context) {
        return Err("Invalid Docker context.".into());
    }
    let ids = selected(ids)?;
    // The resolved model may contain credentials. Never include it in errors.
    let model: Value = serde_json::from_slice(
        &execute(
            project
                .compose(root, revision)?
                .args(["config", "--format", "json"]),
            Duration::from_secs(30),
            8 * 1024 * 1024,
            CONFIG,
        )
        .await?,
    )
    .map_err(|_| CONFIG)?;
    if model["name"] != project.name {
        return Err(CONFIG.into());
    }
    policy.check(&model)?;
    let hashes = execute(
        project
            .compose(root, revision)?
            .args(["config", "--hash", "*"]),
        Duration::from_secs(30),
        8 * 1024 * 1024,
        HASHES,
    )
    .await?;
    let expected = services(&model, &hashes)?;

    // Read all replicas, including stopped containers, as the final check.
    let mut inventory = command("docker");
    inventory.args([
        "--context",
        &project.context,
        "container",
        "ls",
        "--all",
        "--no-trunc",
        "--filter",
        &format!("label=com.docker.compose.project={}", project.name),
        "--format",
        FORMAT,
    ]);
    let rows = execute(
        &mut inventory,
        Duration::from_secs(30),
        16 * 1024 * 1024,
        INVENTORY,
    )
    .await?;
    if preview {
        return report(&project.name, ids, expected, &rows);
    }
    compare(&project.name, ids, expected, &rows)?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str) -> Value {
        json!({"id":id,"project":"sample","service":"web","image":"nginx:stable",
               "protected":"","oneoff":"False","hash":"a".repeat(64)})
    }

    #[test]
    fn report_shows_only_known_mismatches_and_hides_hashes_and_variables() {
        let id = "b".repeat(64);
        let ids = json!([id]);
        let model = json!({"services":{"web":{"image":"nginx:stable","environment":{"PASSWORD":"sensitive"}}}});
        let hashes = format!("web {}", "a".repeat(64));
        let check = |row: Value| {
            report(
                "sample",
                selected(&ids).unwrap(),
                services(&model, hashes.as_bytes()).unwrap(),
                row.to_string().as_bytes(),
            )
        };
        let mut item = row(&id);
        assert_eq!(check(item.clone()).unwrap()["matches"], true);
        item["hash"] = json!("");
        item["image"] = json!("nginx:other");
        let value = check(item).unwrap();
        assert_eq!(value["matches"], false);
        assert_eq!(
            value["services"][0]["differences"],
            json!(["Image reference"])
        );
        assert_eq!(
            value["services"][0]["unknowns"],
            json!(["Missing configuration label"])
        );
        assert!(!value.to_string().contains("sensitive"));
        assert!(!value.to_string().contains(&"a".repeat(64)));
    }

    #[test]
    fn only_a_complete_unambiguous_selection_is_accepted() {
        let id = "b".repeat(64);
        for ids in [
            Value::Null,
            json!([]),
            json!("abc"),
            json!([id, id]),
            json!([id, 1]),
            json!([id[..12].to_string()]),
            json!(["A".repeat(64)]),
            json!(["g".repeat(64)]),
        ] {
            assert!(selected(&ids).is_err());
        }
        let model = json!({"services":{"web":{"image":"nginx:stable"}}});
        let hashes = format!("web {}\n", "a".repeat(64));
        let ids = json!([id]);
        let check = |rows: &str| {
            compare(
                "sample",
                selected(&ids).unwrap(),
                services(&model, hashes.as_bytes()).unwrap(),
                rows.as_bytes(),
            )
        };
        let valid = row(&id);
        check(&valid.to_string()).unwrap();
        for data in ["", "sensitive", "{}", &format!("{valid}\n{valid}")] {
            assert!(check(data).is_err());
        }
        for (field, value) in [
            ("id", "c".repeat(64)),
            ("project", "other".into()),
            ("service", "old".into()),
            ("image", "nginx:latest".into()),
            ("protected", "true".into()),
            ("oneoff", "True".into()),
            ("oneoff", String::new()),
            ("hash", "d".repeat(64)),
        ] {
            let mut changed = valid.clone();
            changed[field] = json!(value);
            assert!(check(&changed.to_string()).is_err(), "{field}");
            changed.as_object_mut().unwrap().remove(field);
            assert!(check(&changed.to_string()).is_err(), "missing {field}");
        }
    }

    #[test]
    fn every_service_requires_exact_hash_image_and_replica_count() {
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let c = "c".repeat(64);
        let d = "d".repeat(64);
        let hashes = format!("worker {b}\nweb {a}\n");
        let mut model = json!({"services":{"web":{"image":"nginx:stable","deploy":{"replicas":2}},
                                           "worker":{"image":"busybox","scale":1}}});
        let mut worker = row(&d);
        worker["service"] = json!("worker");
        worker["image"] = json!("busybox");
        worker["hash"] = json!(b);
        let rows = format!("{}\n{worker}\n{}\n", row(&a), row(&c));
        let ids = json!([a, c, d]);
        let check = |model: &Value, hashes: &str, rows: &str, ids: &Value| {
            compare(
                "sample",
                selected(ids)?,
                services(model, hashes.as_bytes())?,
                rows.as_bytes(),
            )
        };
        check(&model, &hashes, &rows, &ids).unwrap();
        for invalid in [
            String::new(),
            format!("web {a}"),
            format!("web {a}\nweb {a}"),
            format!("web {a}\nextra {b}"),
            format!("worker SECRET\nweb {a}"),
            format!("worker {b}\nweb {a} unexpected"),
        ] {
            let error = check(&model, &invalid, &rows, &ids).unwrap_err();
            assert!(!error.contains("SECRET"));
        }
        let subset = format!("{}\n{worker}", row(&a));
        assert!(check(&model, &hashes, &subset, &json!([a, d])).is_err());
        assert!(check(&model, &hashes, &subset, &ids).is_err());
        let worker = &mut model["services"]["worker"];
        for setting in [
            json!({"scale":0}),
            json!({"scale":-1}),
            json!({"deploy":{"mode":"global"}}),
            json!({"scale":1,"deploy":{"replicas":2}}),
            json!({"build":{}}),
            json!({"provider":{}}),
        ] {
            assert!(replicas(&setting).is_err());
        }
        worker["scale"] = json!(2);
        assert!(check(&model, &hashes, &rows, &ids).is_err());
        model["services"]["worker"]["scale"] = json!(1);
        model["services"]["web"]["deploy"]["replicas"] = json!(1);
        assert!(check(&model, &hashes, &rows, &ids).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn read_only_cli_commands_and_resolved_policy_are_enforced() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let folder = "e".repeat(32);
        let dir = root.join(&folder);
        fs::create_dir(&dir).unwrap();
        let args = json!({"source":"editor","yaml":"services: {}"});
        let revision = Revision::stage(&dir, folder, Source::parse(&args).unwrap(), &args)
            .await
            .unwrap();
        let project = Project {
            context: "west".into(),
            name: "sample".into(),
            ..Project::default()
        };
        let cli = root.join("fixture");
        let id = "b".repeat(64);
        let model = json!({"name":"sample","services":{"web":{"image":"nginx:stable",
                          "environment":{"PASSWORD":"sensitive"}}}});
        fs::write(&cli,format!(r#"#!/bin/sh
case "$*" in
  "--context west compose --project-name sample --file "*/compose.yaml" config --format json") echo '{model}' ;;
  "--context west compose --project-name sample --file "*/compose.yaml" config --hash *") echo 'web {hash}' ;;
  "--context west container ls --all --no-trunc --filter label=com.docker.compose.project=sample --format "*) echo '{row}' ;;
  *) exit 1 ;;
esac
"#,hash="a".repeat(64),row=row(&id))).unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let ids = json!([id]);
        TEST_CLI
            .scope(cli.to_str().unwrap().to_owned().leak(), async {
                verify(&root, &project, &revision, &ids, &Policy::default())
                    .await
                    .unwrap();
                let denied = Policy::new(false, false, "private.example.org").unwrap();
                let error = verify(&root, &project, &revision, &ids, &denied)
                    .await
                    .unwrap_err();
                assert!(error.contains("registry"));
                assert!(!error.contains("sensitive"));
            })
            .await;
    }
}
