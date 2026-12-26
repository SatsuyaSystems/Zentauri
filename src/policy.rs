//! Optional admission checks for trusted administrators. Compose resolves
//! files before this code sees the model, so these checks cannot sandbox it.
use serde_json::Value;
use std::{env, net::Ipv6Addr};

type Result<T> = std::result::Result<T, String>;

const INVALID_IMAGE: &str =
    "Use an image name with a registry, repository and optional tag or digest.";
const INVALID_LIST: &str =
    "ZENTAURI_REGISTRIES requires comma-separated registry hosts with optional ports.";
const INVALID_MODEL: &str = "Compose policy could not verify the resolved project.";

fn canonical_host(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    let (host, rest) = if lower.starts_with('[') {
        let end = lower.find(']')?;
        lower[1..end].parse::<Ipv6Addr>().ok()?;
        lower.split_at(end + 1)
    } else {
        let (host, rest) = lower.split_at(lower.find(':').unwrap_or(lower.len()));
        if host.len() > 253
            || host.split('.').any(|label| {
                label.is_empty()
                    || label.len() > 63
                    || label.starts_with('-')
                    || label.ends_with('-')
                    || !label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
        {
            return None;
        }
        (host, rest)
    };
    if !rest.is_empty() {
        let port = rest.strip_prefix(':')?;
        if !port.bytes().all(|b| b.is_ascii_digit()) || port.parse::<u16>().ok()? == 0 {
            return None;
        }
    }
    if host == "index.docker.io" && rest.is_empty() {
        Some("docker.io".into())
    } else {
        Some(lower)
    }
}

// Docker treats the first path segment as a namespace unless it has an
// explicit registry indicator. In particular, "team/app" uses Docker Hub.
pub(crate) fn image_registry(image: &str) -> Result<String> {
    if image.is_empty()
        || !image
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-:/@[]".contains(&b))
    {
        return Err(INVALID_IMAGE.into());
    }
    let name = match image.split_once('@') {
        Some((name, digest)) => {
            let (algo, hash) = digest.split_once(':').ok_or(INVALID_IMAGE)?;
            if !matches!(
                (algo, hash.len()),
                ("sha256", 64) | ("sha384", 96) | ("sha512", 128)
            ) || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(INVALID_IMAGE.into());
            }
            name
        }
        None => image,
    };
    let (registry, repository) = match name.split_once('/') {
        Some((host, path))
            if host == "localhost"
                || host.contains(['.', ':'])
                || host.bytes().any(|b| b.is_ascii_uppercase()) =>
        {
            (canonical_host(host).ok_or(INVALID_IMAGE)?, path)
        }
        _ => ("docker.io".into(), name),
    };
    // A local ID has no verifiable registry. Reject ambiguous ID-like values.
    if !name.contains('/')
        && (name.starts_with("sha256:")
            || name.starts_with("sha512:")
            || name.starts_with("sha384:")
            || ((12..=64).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_hexdigit())))
    {
        return Err(INVALID_IMAGE.into());
    }
    let path = match repository.rsplit_once(':') {
        Some((path, tag)) => {
            if tag.is_empty()
                || tag.len() > 128
                || tag.starts_with(['-', '.'])
                || !tag
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            {
                return Err(INVALID_IMAGE.into());
            }
            path
        }
        None => repository,
    };
    if path.split('/').any(|p| {
        p.is_empty()
            || p.starts_with(['.', '-', '_'])
            || p.ends_with(['.', '-', '_'])
            || !p
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
    }) {
        return Err(INVALID_IMAGE.into());
    }
    Ok(registry)
}

#[derive(Default)]
pub struct Policy {
    restrict: bool,
    require_limits: bool,
    registries: Vec<String>,
}

impl Policy {
    pub fn from_env() -> Result<Self> {
        fn setting(key: &str) -> Result<String> {
            env::var_os(key)
                .unwrap_or_default()
                .into_string()
                .map_err(|_| format!("Invalid value for {key}."))
        }
        fn enabled(key: &str) -> Result<bool> {
            match setting(key)?.as_str() {
                "" | "0" => Ok(false),
                "1" => Ok(true),
                _ => Err(format!("{key} must be 0 or 1.")),
            }
        }
        Self::new(
            enabled("ZENTAURI_RESTRICT_COMPOSE")?,
            enabled("ZENTAURI_REQUIRE_LIMITS")?,
            &setting("ZENTAURI_REGISTRIES")?,
        )
    }

    pub(crate) fn new(restrict: bool, require_limits: bool, raw: &str) -> Result<Self> {
        let mut registries = vec![];
        if !raw.is_empty() {
            for entry in raw.split(',') {
                registries.push(canonical_host(entry.trim()).ok_or(INVALID_LIST)?);
            }
        }
        Ok(Self {
            restrict,
            require_limits,
            registries,
        })
    }

    pub fn active(&self) -> bool {
        self.restrict || self.require_limits || !self.registries.is_empty()
    }

    fn image(&self, image: &str) -> Result<()> {
        if !self.registries.is_empty() && !self.registries.contains(&image_registry(image)?) {
            return Err("This image registry is not allowed by server policy.".into());
        }
        Ok(())
    }

    pub fn check(&self, model: &Value) -> Result<()> {
        let services = model["services"]
            .as_object()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID_MODEL)?;
        let check_source = self.restrict || !self.registries.is_empty();
        reject_fields(model, &["jobs"])?;
        if check_source && !model["models"].is_null() {
            return Err("Compose policy does not allow model downloads.".into());
        }
        if self.restrict {
            reject_fields(model, &["configs", "secrets"])?;
            for (key, driver) in [("volumes", "local"), ("networks", "bridge")] {
                if model[key].is_null() {
                    continue;
                }
                for resource in model[key].as_object().ok_or(INVALID_MODEL)?.values() {
                    if !resource.is_object() && !resource.is_null() {
                        return Err(INVALID_MODEL.into());
                    }
                    if !resource["driver_opts"].is_null()
                        || !matches!(resource["external"], Value::Null | Value::Bool(false))
                        || (!resource["driver"].is_null() && resource["driver"] != driver)
                        || (key == "networks"
                            && (resource["name"] == "host"
                                || !resource["ipam"]["options"].is_null()
                                || (!resource["ipam"]["driver"].is_null()
                                    && resource["ipam"]["driver"] != "default")))
                    {
                        return Err(format!(
                            "Compose policy allows only project {key} with the {driver} driver and no driver options."
                        ));
                    }
                }
            }
        }
        for service in services.values() {
            if !service.is_object() {
                return Err(INVALID_MODEL.into());
            }
            reject_fields(service, &["pre_start"])?;
            if check_source {
                reject_fields(service, &["build", "provider", "models"])?;
                self.image(
                    service["image"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("Compose policy requires an image for every service.")?,
                )?;
                if !service["volumes"].is_null() {
                    for mount in service["volumes"].as_array().ok_or(INVALID_MODEL)? {
                        match mount["type"].as_str() {
                            Some("image") => {
                                self.image(mount["source"].as_str().ok_or(INVALID_IMAGE)?)?
                            }
                            Some("bind" | "npipe" | "cluster" | "volume" | "tmpfs") => (),
                            _ => return Err(INVALID_MODEL.into()),
                        }
                        if self.restrict
                            && (!matches!(mount["type"].as_str(), Some("volume" | "tmpfs"))
                                || !mount["bind"].is_null())
                        {
                            return Err(
                                "Compose policy permits only volume and tmpfs mounts.".into()
                            );
                        }
                        if self.restrict && mount["type"] == "volume" && !mount["source"].is_null()
                        {
                            let name = mount["source"].as_str().ok_or(INVALID_MODEL)?;
                            if name.contains(['/', '\\']) || model["volumes"].get(name).is_none() {
                                return Err("Compose policy requires named volumes to be declared in this project.".into());
                            }
                        }
                    }
                }
            }
            if self.restrict {
                check_service(service)?;
            }
            if self.require_limits {
                let limits = &service["deploy"]["resources"]["limits"];
                if !valid_limit(&service["cpus"], &limits["cpus"])
                    || !valid_limit(&service["mem_limit"], &limits["memory"])
                {
                    return Err(
                        "Compose policy requires positive CPU and memory limits on every service."
                            .into(),
                    );
                }
            }
        }
        Ok(())
    }
}

pub fn check_image(image: &str) -> Result<()> {
    Policy::from_env()?.image(image)
}

fn reject_fields(value: &Value, fields: &[&str]) -> Result<()> {
    for &field in fields {
        if !value[field].is_null() {
            return Err(format!("Compose policy disallows the {field} setting."));
        }
    }
    Ok(())
}

fn check_service(service: &Value) -> Result<()> {
    for key in ["privileged", "use_api_socket"] {
        if !matches!(service[key], Value::Null | Value::Bool(false)) {
            return Err(format!("Compose policy disallows {key}."));
        }
    }
    reject_fields(
        service,
        &[
            "cap_add",
            "devices",
            "device_cgroup_rules",
            "gpus",
            "group_add",
            "runtime",
            "volumes_from",
            "volume_driver",
            "userns_mode",
            "cgroup",
            "cgroup_parent",
            "blkio_config",
            "credential_spec",
            "storage_opt",
            "ipc",
            "pid",
            "uts",
            "sysctls",
            "pre_stop",
            "post_start",
            "develop",
            "configs",
            "secrets",
        ],
    )?;
    reject_fields(
        &service["deploy"]["resources"]["reservations"],
        &["devices", "generic_resources"],
    )?;
    if !service["network_mode"].is_null()
        && !matches!(service["network_mode"].as_str(), Some("none" | "bridge"))
    {
        return Err("Compose policy disallows this network mode.".into());
    }
    if !service["networks"].is_null() {
        for network in service["networks"]
            .as_object()
            .ok_or(INVALID_MODEL)?
            .values()
        {
            reject_fields(network, &["driver_opts"])?;
        }
    }
    if !service["security_opt"].is_null() {
        for opt in service["security_opt"].as_array().ok_or(INVALID_MODEL)? {
            if !matches!(
                opt.as_str(),
                Some("no-new-privileges" | "no-new-privileges:true" | "no-new-privileges=true")
            ) {
                return Err(
                    "Compose policy permits only no-new-privileges security options.".into(),
                );
            }
        }
    }
    Ok(())
}

fn valid_limit(direct: &Value, deployed: &Value) -> bool {
    let number = |v: &Value| {
        v.as_f64()
            .or_else(|| v.as_str()?.parse::<f64>().ok())
            .filter(|n| n.is_finite() && *n > 0.0)
    };
    match (direct.is_null(), deployed.is_null()) {
        (true, _) => number(deployed).is_some(),
        (_, true) => number(direct).is_some(),
        // Never allow an unlimited or contradictory override to be hidden
        // by a positive value in the other syntax.
        _ => number(direct).is_some_and(|n| number(deployed) == Some(n)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_the_rendered_compose_v2_model_and_rejects_resource_overrides() {
        // Minimized from an offline 'docker compose config --format json'
        // run. Memory is decimal bytes in strings, CPUs are JSON numbers.
        let policy = Policy::new(true, true, "docker.io").unwrap();
        let mut model = json!({
            "name":"validation",
            "networks":{"default":{"name":"validation_default","ipam":{}}},
            "services":{
                "web":{
                    "image":"nginx:stable-alpine", "cpus":0.5, "mem_limit":"134217728",
                    "networks":{"default":null}, "security_opt":["no-new-privileges:true"],"cap_drop":["ALL"]
                },
                "cache":{
                    "image":"redis:7-alpine", "networks":{"default":null},
                    "deploy":{"resources":{"limits":{"cpus":0.25,"memory":"134217728"}},"placement":{}},
                    "volumes":[{"type":"volume","source":"cache","target":"/data","volume":{}}]
                }
            },
            "volumes":{"cache":{"name":"validation_cache"}}
        });
        policy.check(&model).unwrap();
        model["services"]["cache"]["cpus"] = json!(0.25);
        policy.check(&model).unwrap();
        for value in [json!("0"), json!(-1), json!(10)] {
            model["services"]["cache"]["cpus"] = value;
            assert!(policy.check(&model).is_err());
        }
        model["services"]["cache"]["cpus"] = Value::Null;
        model["services"]["cache"]["volumes"][0]["source"] = json!("undeclared");
        assert!(policy.check(&model).is_err());
        model["services"]["cache"]["volumes"][0]["source"] = json!("cache");
        model["networks"]["default"]["ipam"]["driver"] = json!("custom");
        assert!(policy.check(&model).is_err());
    }

    #[test]
    fn registry_comparison_handles_defaults_ports_aliases_digests_and_namespaces() {
        let trusted =
            Policy::new(false, false, " docker.io,ghcr.io, registry:5000,[::1]:3000").unwrap();
        let private = Policy::new(false, false, "GHCR.IO").unwrap();
        for image in [
            "nginx:stable-alpine",
            "team/app:V1",
            "index.docker.io/redis",
            "docker.io/hello-world",
            "registry:5000/org/name",
            "[::1]:3000/image:v3",
        ] {
            assert!(trusted.image(image).is_ok(), "{image}");
            assert!(private.image(image).is_err(), "{image}");
        }
        let pinned = format!("GHCR.IO/acme/api:v2@sha256:{}", "a".repeat(64));
        assert!(private.image(&pinned).is_ok());
        assert_eq!(image_registry("UPPER/image").unwrap(), "upper");
        assert_eq!(image_registry("localhost/web").unwrap(), "localhost");
        for image in [
            "https://ghcr.io/foo",
            "ghcr.io@other.org/team/image",
            "ghcr.io.example.net/web",
            "ghcr.io:5000/team/image",
            "ghcr.io/a/../escape",
            "ghcr.io/",
            "ghcr.io//repo",
            "org/image:latest@other",
            "sha256:local",
            "0123456789ab",
            "registry:5001/org/image",
        ] {
            assert!(trusted.image(image).is_err(), "{image}");
        }
        for list in [
            "*.example.org",
            "ghcr.io,",
            "https://ghcr.io",
            "ghcr.io/org",
            "user@ghcr.io",
            "bad:port",
            "host:65536",
        ] {
            assert!(Policy::new(false, false, list).is_err(), "{list}");
        }
        let defaults = Policy::new(false, false, "").unwrap();
        assert!(!defaults.active());
        assert!(defaults.image("other.example.org/image").is_ok());
    }

    #[test]
    fn every_service_and_mounted_image_must_use_an_approved_registry() {
        let p = Policy::new(false, false, "docker.io").unwrap();
        let mut project = json!({"services":{"api":{"image":"my-org/api"},"cache":{"image":"ghcr.io/vendor/cache"}}});
        assert!(p.check(&project).is_err());
        let cache = &mut project["services"]["cache"];
        *cache = json!({"image":"redis","volumes":[{"type":"image","source":"ghcr.io/library/content"}]});
        assert!(p.check(&project).is_err());
        project["services"]["cache"]["volumes"][0]["source"] = json!("org/content");
        assert!(p.check(&project).is_ok());
        project["services"]["cache"]["build"] = json!({"context":"."});
        assert!(p.check(&project).is_err());
    }

    #[test]
    fn restricted_projects_keep_named_volumes_and_deny_host_access() {
        let p = Policy::new(true, false, "").unwrap();
        let safe = json!({
            "services":{"web":{
                "image":"nginx:stable-alpine", "privileged":false,
                "cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],
                "networks":{"default":null},
                "volumes":[{"type":"volume","source":"data","target":"/data"},{"type":"tmpfs","target":"/tmp"}]
            }},
            "volumes":{"data":{"name":"api_data"}},
            "networks":{"default":{"name":"api_default","driver":"bridge"}}
        });
        p.check(&safe).unwrap();
        for option in [
            json!({"privileged":true}),
            json!({"use_api_socket":true}),
            json!({"devices":["/dev/foo"]}),
            json!({"build":{"context":"."}}),
            json!({"network_mode":"host"}),
            json!({"pid":"host"}),
            json!({"volumes_from":["container:db"]}),
            json!({"cap_add":["NET_ADMIN"]}),
            json!({"volumes":[{"type":"bind","source":"/mount","target":"/data","read_only":true}]}),
            json!({"deploy":{"resources":{"reservations":{"devices":[{"capabilities":["gpu"]}]}}}}),
            json!({"post_start":[{"command":"id","privileged":true}]}),
            json!({"security_opt":["seccomp=unconfined"]}),
            json!({"pre_start":[{"image":"redis"}]}),
        ] {
            let mut project = safe.clone();
            project["services"]["web"]
                .as_object_mut()
                .unwrap()
                .extend(option.as_object().unwrap().clone());
            assert!(p.check(&project).is_err(), "{option}");
        }
        for option in [
            json!({"volumes":{"data":{"driver_opts":{"device":"/opt/data","o":"bind"}}}}),
            json!({"volumes":{"data":{"external":true}}}),
            json!({"networks":{"default":{"driver":"host"}}}),
            json!({"configs":{"foo":{"file":"/etc/test"}}}),
            json!({"jobs":{"run":{"image":"app"}}}),
            json!({"services":{}}),
            json!({"services":[]}),
        ] {
            let mut project = safe.clone();
            project
                .as_object_mut()
                .unwrap()
                .extend(option.as_object().unwrap().clone());
            assert!(p.check(&project).is_err(), "{option}");
        }
    }

    #[test]
    fn requires_positive_limits_in_service_or_deploy_syntax() {
        let p = Policy::new(false, true, "").unwrap();
        let mut project = json!({"services":{
            "api":{"image":"example.org/api", "cpus":0.5, "mem_limit":"134217728"},
            "cache":{"image":"redis","deploy":{"resources":{"limits":{"cpus":"0.25","memory":134217728}}}}
        }});
        p.check(&project).unwrap();
        for value in [json!("NaN"), json!(0), json!(-10), Value::Null] {
            project["services"]["api"]["cpus"] = value;
            assert!(p.check(&project).is_err());
        }
        project["services"]["api"]["cpus"] = json!("0.5");
        project["services"]["cache"]["deploy"]["resources"]["limits"]["memory"] = json!("-1");
        assert!(p.check(&project).is_err());
    }
}
