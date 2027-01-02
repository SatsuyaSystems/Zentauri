//! Provision only reviewed, first-use App Store bind mounts on the local host.
use super::*;

const FOLDERS: &[&str] = &[
    "data", "config", "cache", "media", "database", "queue", "models",
];
const OCCUPIED: &str =
    "This app directory already exists. Choose a different stack name to preserve its data.";

pub(super) fn plan(root: &Path, name: &str, model: &Value) -> Result<Value> {
    project_name(name)?;
    let base = format!("/srv/zentauri/apps/{name}");
    let mut directories = Vec::new();
    for service in model["services"]
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
    {
        for mount in service["volumes"].as_array().into_iter().flatten() {
            if mount["type"] != "bind" {
                continue;
            }
            let Some(source) = mount["source"].as_str() else {
                continue;
            };
            let Some(folder) = Path::new(source)
                .strip_prefix(&base)
                .ok()
                .and_then(Path::to_str)
            else {
                continue;
            };
            if !FOLDERS.contains(&folder) {
                continue;
            }
            directories.push(json!({
                "folder":folder,
                "site":mount["target"] == "/usr/share/nginx/html" && mount["read_only"] == true,
                "dashboard":mount["target"] == "/var/lib/grafana",
            }));
        }
    }
    if directories.is_empty() {
        return Ok(Value::Null);
    }
    let apps = root.join("apps");
    match apps.symlink_metadata() {
        Ok(meta) if meta.is_dir() => {
            if !matches!(apps.join(name).symlink_metadata(), Err(e) if e.kind()==std::io::ErrorKind::NotFound)
            {
                return Err(OCCUPIED.into());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        _ => return Err(STORAGE.into()),
    }
    Ok(Value::Array(directories))
}

// The plan comes from the resolved Compose model, never from request options.
pub(super) fn create(root: &Path, name: &str, plan: &Value) -> Result<()> {
    let Some(entries) = plan.as_array() else {
        return Ok(());
    };
    project_name(name)?;
    let apps = root.join("apps");
    private_dir(&apps, true)?;
    let base = apps.join(name);
    private_dir(&base, false).map_err(|_| OCCUPIED)?;
    for &folder in FOLDERS {
        let Some(entry) = entries.iter().find(|item| item["folder"] == folder) else {
            continue;
        };
        let path = base.join(folder);
        fs::create_dir(&path).map_err(|_| STORAGE)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Grafana's unprivileged user can write through group zero.
            let mode = if entry["dashboard"] == true {
                0o770
            } else {
                0o755
            };
            fs::set_permissions(&path, fs::Permissions::from_mode(mode)).map_err(|_| STORAGE)?;
        }
        if entry["site"] == true {
            let index = path.join("index.html");
            fs::write(
                &index,
                "<!doctype html><title>Nginx</title><h1>Nginx is running</h1>\n",
            )
            .map_err(|_| STORAGE)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(index, fs::Permissions::from_mode(0o644))
                    .map_err(|_| STORAGE)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_fresh_reviewed_app_directories_are_created() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let model = json!({"services":{"web":{"volumes":[
            {"type":"bind","source":"/srv/zentauri/apps/site/data","target":"/usr/share/nginx/html","read_only":true},
            {"type":"bind","source":"/srv/zentauri/apps/site/config","target":"/data/configdb"}
        ]}}});
        assert!(plan(root, "other", &model).unwrap().is_null());
        let approved = plan(root, "site", &model).unwrap();
        assert!(!root.join("apps").exists());
        create(root, "site", &approved).unwrap();
        assert!(root.join("apps/site/data/index.html").is_file());
        assert!(root.join("apps/site/config").is_dir());
        assert!(create(root, "site", &approved).is_err());
        assert!(plan(root, "site", &model).is_err());
        assert!(plan(root, "..", &model).is_err());
        #[cfg(unix)]
        {
            let other = tempfile::tempdir().unwrap();
            std::os::unix::fs::symlink(root, other.path().join("apps")).unwrap();
            assert!(plan(other.path(), "site", &model).is_err());
        }
    }
    #[test]
    fn only_known_dependency_directories_are_created() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mounts = [
            "data", "queue", "media", "database", "cache", "models", "other",
        ]
        .map(|leaf| {
            json!({
                "type":"bind","source":format!("/srv/zentauri/apps/photos/{leaf}")
            })
        });
        let model = json!({"services":{"example":{"volumes":mounts}}});
        let approved = plan(root, "photos", &model).unwrap();
        create(root, "photos", &approved).unwrap();
        for leaf in ["data", "queue", "media", "database", "cache", "models"] {
            assert!(root.join("apps/photos").join(leaf).is_dir())
        }
        assert!(!root.join("apps/photos/other").exists());
    }
}
