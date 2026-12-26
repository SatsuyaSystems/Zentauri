//! Optional, validated changes to Linux host configuration. Preserve unedited
//! Docker values verbatim, including unknown options on externally started containers.
use super::*;
use std::net::IpAddr;

const MIB: u64 = 1_048_576;
const CAPS: [&str; 6] = [
    "compute", "utility", "video", "graphics", "display", "compat32",
];

fn memory(raw: &str, minimum: u64, field: &str) -> Result<u64> {
    if raw.is_empty() {
        return Ok(0);
    }
    raw.parse::<u64>()
        .ok()
        .filter(|v| (minimum..=16_777_216).contains(v))
        .map(|v| v * MIB)
        .ok_or_else(|| {
            format!("{field} must be a whole number between {minimum} and 16777216 MiB.")
        })
}

fn no_privilege(v: &Value) -> bool {
    matches!(
        v.as_str(),
        Some("no-new-privileges" | "no-new-privileges:true" | "no-new-privileges=true")
    )
}

fn extra_hosts(raw: &str) -> Result<Value> {
    let mut hosts = vec![];
    for row in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let (host, addr) = row
            .split_once(['=', ':'])
            .ok_or("Enter an extra host as name=address.")?;
        let addr = addr
            .strip_prefix('[')
            .and_then(|v| v.strip_suffix(']'))
            .unwrap_or(addr);
        if hosts.len() >= 256
            || !engine::valid_name(host)
            || (addr != "host-gateway" && addr.parse::<IpAddr>().is_err())
        {
            return Err(
                "Use up to 256 host names with an IPv4 address, IPv6 address or host-gateway."
                    .into(),
            );
        }
        let pair = format!("{host}:{addr}");
        if !hosts.contains(&pair) {
            hosts.push(pair)
        }
    }
    Ok(json!(hosts))
}

fn sysctls(raw: &str, host: &Value) -> Result<Value> {
    let mut result = BTreeMap::new();
    for row in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let (key, value) = row.split_once('=').ok_or("Enter a sysctl as key=value.")?;
        let net = key.starts_with("net.") && host["NetworkMode"] != "host";
        let ipc = host["IpcMode"] != "host"
            && (key.starts_with("fs.mqueue.")
                || matches!(
                    key,
                    "kernel.sem"
                        | "kernel.shmall"
                        | "kernel.shmmax"
                        | "kernel.shmmni"
                        | "kernel.msgmax"
                        | "kernel.msgmnb"
                        | "kernel.msgmni"
                        | "kernel.shm_rmid_forced"
                ));
        if !(net || ipc)
            || !key.split('.').all(engine::valid_name)
            || key.len() > 255
            || value.is_empty()
            || value.len() > 1024
            || value.chars().any(|b| b.is_control() && b != '\t')
            || result.len() >= 128
            || result.insert(key, value).is_some()
        {
            return Err("Use unique, namespaced network or IPC sysctls. Host namespaces cannot be changed here.".into());
        }
    }
    Ok(json!(result))
}

pub(super) fn simple_gpu(req: &Value) -> bool {
    matches!(text(req, "Driver"), "" | "nvidia")
        && !req["Options"].as_object().is_some_and(|o| !o.is_empty())
        && list(&req["Capabilities"]).len() == 1
        && list(&req["Capabilities"][0]).iter().any(|v| v == "gpu")
        && list(&req["Capabilities"][0])
            .iter()
            .all(|v| v == "gpu" || v.as_str().is_some_and(|s| CAPS.contains(&s)))
        && list(&req["DeviceIDs"])
            .iter()
            .all(|v| v.as_str().is_some_and(engine::valid_name))
}

fn gpu_caps(host: &Value) -> String {
    list(&host["DeviceRequests"])
        .iter()
        .find(|r| gpu_request(r))
        .map(|r| {
            list(&r["Capabilities"][0])
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| CAPS.contains(s))
                .collect::<Vec<_>>()
                .join(",")
        })
        .unwrap_or_default()
}

pub(super) fn describe(host: &Value, spec: &mut Value) {
    for (key, source) in [
        ("memoryReservation", "MemoryReservation"),
        ("shmSize", "ShmSize"),
    ] {
        spec[key] = json!(
            host[source]
                .as_u64()
                .filter(|n| *n > 0)
                .map(|n| (n as f64 / MIB as f64).to_string())
                .unwrap_or_default()
        );
    }
    spec["noNewPrivileges"] = json!(list(&host["SecurityOpt"]).iter().any(no_privilege));
    spec["privileged"] = json!(host["Privileged"] == true);
    spec["runtime"] = json!(text(host, "Runtime"));
    spec["extraHosts"] = json!(
        list(&host["ExtraHosts"])
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n")
    );
    spec["sysctls"] = json!(
        host["Sysctls"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(k, v)| Some(format!("{k}={}", v.as_str()?)))
            .collect::<Vec<_>>()
            .join("\n")
    );
    spec["gpuCapabilities"] = json!(gpu_caps(host));
}

pub(super) fn compose(host: &Value, service: &mut Value) {
    for (name, key) in [
        ("shm_size", "ShmSize"),
        ("mem_reservation", "MemoryReservation"),
    ] {
        if let Some(size) = host[key].as_u64().filter(|n| *n > 0) {
            service[name] = json!(size.to_string());
        }
    }
    if host["Sysctls"].as_object().is_some_and(|m| !m.is_empty()) {
        service["sysctls"] = json!(
            host["Sysctls"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(k, v)| (k, literal(v.as_str().unwrap_or_default())))
                .collect::<BTreeMap<_, _>>()
        );
    }
    if !matches!(text(host, "Runtime"), "" | "runc") {
        service["runtime"] = json!(literal(text(host, "Runtime")))
    }
}

impl Settings {
    pub(super) fn apply_advanced(&self, host: &mut Value) -> Result<()> {
        if let Some(raw) = &self.memory_reservation {
            host["MemoryReservation"] = json!(memory(raw, 6, "Memory reservation")?);
        }
        if self.memory_reservation.is_some() || self.memory.is_some() {
            let limit = host["Memory"].as_u64().unwrap_or_default();
            if limit > 0
                && host["MemoryReservation"]
                    .as_u64()
                    .is_some_and(|v| v > limit)
            {
                return Err("The memory reservation cannot exceed the memory limit.".into());
            }
        }
        if let Some(raw) = &self.shm_size {
            host["ShmSize"] = json!(memory(raw, 1, "Shared memory")?);
        }
        if let Some(raw) = &self.runtime {
            if !raw.is_empty() && !engine::valid_name(raw) {
                return Err("Use a registered Docker runtime name.".into());
            }
            host["Runtime"] = json!(raw);
        }
        if let Some(raw) = &self.privileged {
            host["Privileged"] = json!(raw)
        }
        if let Some(raw) = &self.extra_hosts {
            host["ExtraHosts"] = extra_hosts(raw)?
        }
        if let Some(raw) = &self.sysctls {
            host["Sysctls"] = sysctls(raw, host)?
        }
        if let Some(enabled) = self.no_new_privileges {
            let mut opts = list(&host["SecurityOpt"])
                .iter()
                .filter(|v| !no_privilege(v))
                .cloned()
                .collect::<Vec<_>>();
            if enabled {
                opts.push(json!("no-new-privileges:true"))
            }
            host["SecurityOpt"] = json!(opts);
        }
        Ok(())
    }

    pub(super) fn apply_gpu(&self, host: &mut Value) -> Result<()> {
        if self.gpu.is_none() && self.gpu_capabilities.is_none() {
            return Ok(());
        }
        let mut requests = list(&host["DeviceRequests"]).to_vec();
        let current = requests
            .iter()
            .filter(|r| gpu_request(r))
            .collect::<Vec<_>>();
        if current.len() > 1 || current.first().is_some_and(|r| !simple_gpu(r)) {
            return Err("Custom GPU requests must be edited in the original deployment.".into());
        }
        let previous = gpu_setting(host);
        let choice = self.gpu.as_deref().unwrap_or(&previous);
        let inherited = gpu_caps(host);
        let caps = self.gpu_capabilities.as_deref().unwrap_or(&inherited);
        let mut entries = gpu(choice)?;
        if let Some(entry) = entries.get_mut(0) {
            if let Some(old) = current.first() {
                entry["Driver"] = old["Driver"].clone()
            }
            let mut values = vec![];
            for name in caps.split(',').map(str::trim).filter(|n| !n.is_empty()) {
                if !CAPS.contains(&name) || values.contains(&name) {
                    return Err("Choose each supported GPU capability once.".into());
                }
                values.push(name);
            }
            values.push("gpu");
            entry["Capabilities"] = json!([values]);
        } else if self
            .gpu_capabilities
            .as_deref()
            .is_some_and(|s| !s.is_empty())
        {
            return Err("Select a GPU before assigning capabilities.".into());
        }
        requests.retain(|r| !gpu_request(r));
        requests.extend(list(&entries).iter().cloned());
        host["DeviceRequests"] = json!(requests);
        Ok(())
    }
}

pub(super) fn approve(args: &Value, source: Option<&Value>, spec: &Settings) -> Result<()> {
    let privileged = spec
        .privileged
        .unwrap_or_else(|| source.is_some_and(|v| v["HostConfig"]["Privileged"] == true));
    if privileged && args["grantPrivileged"] != "PRIVILEGED" {
        return Err(
            "Privileged mode gives host-level access. Type PRIVILEGED to approve it.".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn advanced_round_trip_and_gpu_preservation() {
        let mut v = json!({"HostConfig":{"SecurityOpt":["apparmor=my-profile"],"DeviceRequests":[{"Driver":"fpga"}]}});
        let spec=Settings::parse(&json!({"memory":"96","memoryReservation":"32","shmSize":"18",
            "extraHosts":"internal=host-gateway\nv6=[fd00::7]","runtime":"runc","sysctls":"net.ipv4.ip_forward=1",
            "gpu":"device=GPU-11111111,GPU-22222222","gpuCapabilities":"compute,utility","noNewPrivileges":true})).unwrap();
        spec.apply(&mut v).unwrap();
        let h = &v["HostConfig"];
        assert_eq!(h["MemoryReservation"], 32 * MIB);
        assert_eq!(h["ShmSize"], 18 * MIB);
        assert_eq!(h["SecurityOpt"][0], "apparmor=my-profile");
        assert_eq!(h["ExtraHosts"][1], "v6:fd00::7");
        let mut out = json!({});
        describe(h, &mut out);
        assert_eq!(out["gpuCapabilities"], "compute,utility");
        assert_eq!(out["sysctls"], "net.ipv4.ip_forward=1");
        let saved = h.clone();
        Settings::parse(&json!({"hostname":"example"}))
            .unwrap()
            .apply(&mut v)
            .unwrap();
        assert_eq!(v["HostConfig"], saved);
        Settings::parse(&json!({"gpu":"all"}))
            .unwrap()
            .apply(&mut v)
            .unwrap();
        assert_eq!(
            v["HostConfig"]["DeviceRequests"][1]["Capabilities"],
            json!([["compute", "utility", "gpu"]])
        );
        assert_eq!(
            v["HostConfig"]["DeviceRequests"][0],
            json!({"Driver":"fpga"})
        );
    }
    #[test]
    fn unsafe_or_inconsistent_settings_fail() {
        for value in [
            json!({"memory":"8","memoryReservation":"9"}),
            json!({"shmSize":"-1"}),
            json!({"extraHosts":"host=bad"}),
            json!({"sysctls":"kernel.hostname=no"}),
            json!({"sysctls":"net.ipv4.ip_forward=1","network":"host"}),
            json!({"gpu":"all","gpuCapabilities":"invalid"}),
            json!({"gpu":"nvidia-direct","privileged":true}),
        ] {
            assert!(
                Settings::parse(&value)
                    .unwrap()
                    .apply(&mut json!({"HostConfig":{}}))
                    .is_err(),
                "{value}"
            );
        }
        let spec = Settings::parse(&json!({"privileged":true})).unwrap();
        assert!(approve(&json!({}), None, &spec).is_err());
        assert!(approve(&json!({"grantPrivileged":"PRIVILEGED"}), None, &spec).is_ok());
        let original = json!({"HostConfig":{"Privileged":true}});
        assert!(approve(&json!({}), Some(&original), &Settings::default()).is_err());
    }
}
