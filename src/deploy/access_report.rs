//! Compact access review. No service arguments, interpolation results, labels,
//! arbitrary environment data or mount options are returned.
use super::*;
use std::collections::BTreeMap;

fn literal(value: &str, inputs: &BTreeMap<String, Vec<u8>>) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && !value.chars().any(char::is_control)
        && inputs.iter().any(|(file, bytes)| {
            !file.ends_with(".env") && std::str::from_utf8(bytes).is_ok_and(|s| s.contains(value))
        })
}
fn list(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}
fn port(value: &Value) -> String {
    match value {
        Value::Number(v) => v.to_string(),
        Value::String(v) if v.len() <= 12 && v.bytes().all(|c| c.is_ascii_digit() || c == b'-') => {
            v.clone()
        }
        _ => "dynamic".to_owned(),
    }
}
pub(super) fn report(model: &Value, inputs: &BTreeMap<String, Vec<u8>>, base: &Path) -> Value {
    let mut entries = Vec::new();
    for (name, spec) in model["services"].as_object().into_iter().flatten() {
        let mut permissions = Vec::new();
        if spec["privileged"] == true {
            permissions.push("Privileged".to_owned());
        }
        if spec["use_api_socket"] == true {
            permissions.push("Docker API socket".to_owned());
        }
        for field in ["network_mode", "pid", "ipc", "uts", "userns_mode"] {
            if spec[field] == "host" {
                permissions.push(format!("Host {field}"));
            }
        }
        for field in [
            "security_opt",
            "sysctls",
            "post_start",
            "pre_stop",
            "build",
            "provider",
            "runtime",
            "volumes_from",
            "device_cgroup_rules",
        ] {
            if !spec[field].is_null() {
                permissions.push(format!("Custom {field}"));
            }
        }
        for cap in list(&spec["cap_add"]) {
            let label = cap
                .as_str()
                .filter(|v| literal(v, inputs))
                .unwrap_or("additional capability");
            permissions.push(format!("+ {label}"));
        }
        let mut devices = vec![];
        if !spec["gpus"].is_null() {
            devices.push("GPU access".to_owned());
        }
        for device in list(&spec["devices"]).chain(list(
            &spec["deploy"]["resources"]["reservations"]["devices"],
        )) {
            let source = device["source"].as_str().filter(|v| literal(v, inputs));
            if let Some(path) = source {
                devices.push(path.to_owned())
            } else if device["driver"] == "nvidia" {
                devices.push("NVIDIA".to_owned())
            } else {
                devices.push("Device request".to_owned())
            }
        }
        let mut ports = vec![];
        for item in list(&spec["ports"]) {
            let host = item["host_ip"]
                .as_str()
                .and_then(|s| s.parse::<std::net::IpAddr>().ok())
                .map(|ip| ip.to_string())
                .unwrap_or("all interfaces".into());
            let protocol = match item["protocol"].as_str() {
                Some("udp") => "udp",
                Some("sctp") => "sctp",
                _ => "tcp",
            };
            ports.push(format!(
                "{host}:{} → {}/{protocol}",
                port(&item["published"]),
                port(&item["target"])
            ));
        }
        let mut mounts = vec![];
        for mount in list(&spec["volumes"]).filter(|v| v["type"] == "bind") {
            let path = mount["source"].as_str().unwrap_or_default();
            let source = if literal(path, inputs) {
                path.to_owned()
            } else if let Ok(relative) = Path::new(path).strip_prefix(base)
                && relative.to_str().is_some_and(|p| literal(p, inputs))
            {
                format!("[checkout]/{}", relative.display())
            } else {
                "Host path hidden".to_owned()
            };
            let mode = if mount["read_only"] == true {
                "read only"
            } else {
                "writable"
            };
            mounts.push(format!("{source} ({mode})"));
        }
        entries.push(json!({"service":name,"ports":ports,"mounts":mounts,"permissions":permissions,"devices":devices}));
    }
    json!(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn highlights_permissions_and_hides_substitutions() {
        let model = json!({"services":{"api":{"privileged":true,"ports":[{"published":"443","target":8443}],
            "environment":{"KEY":"private"},"volumes":[{"type":"bind","source":"/srv/demo"},{"type":"bind","source":"/private"}],
            "devices":[{"source":"/dev/test"}],"cap_add":["SYS_ADMIN"]}}});
        let files = BTreeMap::from([
            (
                "compose.yaml".into(),
                b"/srv/demo /dev/test SYS_ADMIN".to_vec(),
            ),
            (".env".into(), b"KEY=/private".to_vec()),
        ]);
        let result = report(&model, &files, Path::new("/data")).to_string();
        for field in [
            "Privileged",
            "/srv/demo",
            "/dev/test",
            "SYS_ADMIN",
            "443",
            "Host path hidden",
        ] {
            assert!(result.contains(field));
        }
        assert!(!result.contains("private"));
    }
}
