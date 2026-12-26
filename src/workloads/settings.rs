use super::*;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

// Keep credentials from remote logging drivers out of inspect responses.
fn log_option(driver: &str, key: &str, value: &str) -> bool {
    match (driver, key) {
        ("json-file" | "local", "max-size") => {
            value.trim_end_matches(['k', 'm', 'g']).len() + 1 >= value.len()
                && value
                    .trim_end_matches(['k', 'm', 'g'])
                    .parse::<u32>()
                    .is_ok_and(|v| v > 0)
        }
        ("json-file" | "local", "max-file") => value.parse::<u16>().is_ok_and(|v| v > 0),
        ("json-file" | "local", "compress") => matches!(value, "true" | "false"),
        _ => false,
    }
}

pub(super) fn logging(host: &Value) -> String {
    let log = &host["LogConfig"];
    log["Config"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(k, v)| {
            let v = v.as_str()?;
            log_option(text(log, "Type"), k, v).then(|| format!("{k}={v}"))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn seconds(config: &Value, key: &str) -> String {
    config["Healthcheck"][key]
        .as_u64()
        .filter(|v| *v > 0)
        .map(|v| (v as f64 / 1e9).to_string())
        .unwrap_or_default()
}

pub(super) fn network_name(v: &Value) -> &str {
    let mode = text(&v["HostConfig"], "NetworkMode");
    if mode == "default" {
        return "bridge";
    }
    v["NetworkSettings"]["Networks"]
        .as_object()
        .into_iter()
        .flatten()
        .find(|(_, net)| net["NetworkID"] == mode)
        .map(|(name, _)| name.as_str())
        .unwrap_or(mode)
}

impl Settings {
    pub(super) fn apply_health(&self, model: &mut Value) -> Result<()> {
        if let Some(raw) = &self.health {
            if raw.trim().is_empty() {
                model["Healthcheck"] = json!({"Test":["NONE"]});
                return Ok(());
            }
            if !model["Healthcheck"].is_object() || model["Healthcheck"]["Test"][0] == "NONE" {
                model["Healthcheck"] =
                    json!({"Interval":5_000_000_000u64, "Timeout":3_000_000_000u64, "Retries":3});
            }
            model["Healthcheck"]["Test"] = json!(["CMD-SHELL", raw]);
        }
        for (field, raw) in [
            ("Interval", &self.health_interval),
            ("Timeout", &self.health_timeout),
            ("StartPeriod", &self.health_start),
        ] {
            if let Some(value) = raw {
                let seconds = if value.is_empty() {
                    0.0
                } else {
                    value.parse::<f64>().map_err(|_| INVALID)?
                };
                if seconds != 0.0 && !(0.001..=86400.0).contains(&seconds) {
                    return Err("Use health timings between 0.001 and 86400 seconds, or zero for the default.".into());
                }
                model["Healthcheck"][field] = json!((seconds * 1e9).round() as u64);
            }
        }
        if let Some(value) = &self.health_retries {
            model["Healthcheck"]["Retries"] = json!(if value.is_empty() {
                0
            } else {
                value
                    .parse::<u16>()
                    .map_err(|_| "Use a whole number for health retries.")?
            });
        }
        Ok(())
    }

    pub(super) fn apply_network(&self, model: &mut Value) -> Result<()> {
        if let Some(raw) = &self.dns {
            let servers = raw
                .split([',', '\n'])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>();
            if servers.len() > 3 || servers.iter().any(|s| s.parse::<IpAddr>().is_err()) {
                return Err("Enter up to three valid DNS server IP addresses.".into());
            }
            model["HostConfig"]["Dns"] = json!(servers);
        }
        if self.network.is_none() && self.ipv4.is_none() && self.ipv6.is_none() {
            return Ok(());
        }
        let old = text(&model["HostConfig"], "NetworkMode").to_owned();
        let old = if old == "default" {
            "bridge"
        } else {
            old.as_str()
        };
        let net = self.network.as_deref().unwrap_or(old);
        if !engine::valid_name(net) {
            return Err("Choose an existing Docker network.".into());
        }
        let endpoints = &mut model["NetworkingConfig"]["EndpointsConfig"];
        if net != old
            && let Some(map) = endpoints.as_object_mut()
        {
            map.remove(old);
            if !map.is_empty() && matches!(net, "host" | "none") {
                return Err("Disconnect additional networks before choosing host or none.".into());
            }
            if !map.is_empty() {
                map.entry(net).or_insert_with(|| json!({}));
            }
        }
        if (self.ipv4.is_some() || self.ipv6.is_some())
            && !matches!(net, "bridge" | "host" | "none" | "default")
        {
            for (field, address) in [("IPv4Address", &self.ipv4), ("IPv6Address", &self.ipv6)] {
                let Some(ip) = address else { continue };
                if !ip.is_empty()
                    && (if field == "IPv4Address" {
                        ip.parse::<Ipv4Addr>().is_err()
                    } else {
                        ip.parse::<Ipv6Addr>().is_err()
                    })
                {
                    return Err("Check the fixed address and its IP version.".into());
                }
                endpoints[net]["IPAMConfig"][field] = json!(ip);
            }
        } else if [&self.ipv4, &self.ipv6]
            .into_iter()
            .flatten()
            .any(|ip| !ip.is_empty())
        {
            return Err(
                "Fixed addresses require a user-defined network with a compatible subnet.".into(),
            );
        }
        model["HostConfig"]["NetworkMode"] = json!(net);
        Ok(())
    }

    pub(super) fn apply_logging(&self, host: &mut Value) -> Result<()> {
        if self.log_driver.is_none() && self.log_options.is_none() {
            return Ok(());
        }
        let prior = &host["LogConfig"];
        let driver = self
            .log_driver
            .as_deref()
            .unwrap_or_else(|| text(prior, "Type"));
        if !matches!(driver, "" | "local" | "json-file" | "none" | "journald") {
            return Err("Choose a supported log driver.".into());
        }
        let mut options = json!({});
        if self.log_driver.is_none() && prior["Config"].is_object() {
            options = prior["Config"].clone();
            for key in ["max-size", "max-file", "compress"] {
                options.as_object_mut().unwrap().remove(key);
            }
        }
        for line in self
            .log_options
            .as_deref()
            .unwrap_or_default()
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let (key, value) = line
                .split_once('=')
                .ok_or("Use one logging option per line.")?;
            if !log_option(driver, key, value) || !options[key].is_null() {
                return Err("Use max-size=10m, max-file=3 or compress=true once each with json-file or local.".into());
            }
            options[key] = json!(value);
        }
        host["LogConfig"] = json!({"Type":driver,"Config":options});
        Ok(())
    }
}

pub(super) fn live_args(spec: &Value, id: &str) -> Result<Vec<String>> {
    let map = spec.as_object().ok_or(INVALID)?;
    if map.is_empty()
        || map
            .keys()
            .any(|k| !matches!(k.as_str(), "cpus" | "memory" | "restart"))
    {
        return Err("Only CPU, memory and restart policy support in-place changes.".into());
    }
    let mut model = json!({"HostConfig":{}});
    Settings::parse(spec)?.apply(&mut model)?;
    let mut args = vec!["container".to_string(), "update".to_string()];
    for (field, flag, suffix) in [
        ("cpus", "--cpus", ""),
        ("memory", "--memory", "m"),
        ("restart", "--restart", ""),
    ] {
        if let Some(v) = map.get(field) {
            let value = v
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("Recreate the container to clear a resource limit.")?;
            args.extend([flag.to_owned(), format!("{value}{suffix}")]);
        }
    }
    args.push(id.to_owned());
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn editor_preserves_untouched_networks_and_hidden_options() {
        let mut model = json!({"HostConfig":{"NetworkMode":"alpha","LogConfig":{"Type":"json-file","Config":{"labels":"private","max-file":"2"}}},
        "NetworkingConfig":{"EndpointsConfig":{"alpha":{"Aliases":["a"]},"beta":{"Aliases":["b"]}}},
        "Healthcheck":{"Test":["CMD-SHELL","private"],"Retries":2}});
        let spec=Settings::parse(&json!({"dns":"1.1.1.1, ::1","network":"gamma","ipv4":"10.12.0.4",
            "ipv6":"2001:db8::1","ports":"[::1]:8080:80/tcp\n:53/udp","healthInterval":"2.5","healthStart":"1",
            "logOptions":"max-size=20m\nmax-file=4"})).unwrap();
        spec.apply(&mut model).unwrap();
        let endpoints = &model["NetworkingConfig"]["EndpointsConfig"];
        assert!(endpoints["alpha"].is_null());
        assert_eq!(endpoints["beta"]["Aliases"], json!(["b"]));
        assert_eq!(endpoints["gamma"]["IPAMConfig"]["IPv4Address"], "10.12.0.4");
        assert_eq!(
            endpoints["gamma"]["IPAMConfig"]["IPv6Address"],
            "2001:db8::1"
        );
        assert_eq!(model["Healthcheck"]["Interval"], 2_500_000_000u64);
        assert_eq!(model["Healthcheck"]["StartPeriod"], 1_000_000_000u64);
        assert_eq!(model["Healthcheck"]["Test"][1], "private");
        let host = &model["HostConfig"];
        assert_eq!(host["Dns"], json!(["1.1.1.1", "::1"]));
        assert_eq!(host["LogConfig"]["Config"]["labels"], "private");
        assert!(!logging(host).contains("private"));
        assert_eq!(host["PortBindings"]["80/tcp"][0]["HostIp"], "::1");
        assert_eq!(host["PortBindings"]["53/udp"][0]["HostPort"], "");
    }
    #[test]
    fn editor_rejects_bad_options_and_unsupported_live_changes() {
        for values in [
            json!({"healthTimeout":"-1"}),
            json!({"healthStart":"NaN"}),
            json!({"healthRetries":"1.5"}),
            json!({"logDriver":"remote"}),
            json!({"logDriver":"local","logOptions":"env=password"}),
            json!({"network":"host","ipv4":"10.0.0.4"}),
            json!({"network":"test","ipv4":"::1"}),
            json!({"dns":"bad.example"}),
            json!({"ports":"[not-an-ip]:8080:80"}),
        ] {
            assert!(
                Settings::parse(&values)
                    .unwrap()
                    .apply(&mut json!({"HostConfig":{}}))
                    .is_err(),
                "{values}"
            );
        }
        let id = "d".repeat(64);
        assert!(live_args(&json!({"cpus":"1","image":"other"}), &id).is_err());
        assert!(live_args(&json!({"restart":"always --privileged"}), &id).is_err());
        assert!(live_args(&json!({"memory":""}), &id).is_err());
        assert_eq!(
            live_args(&json!({"memory":"32","cpus":"0.5"}), &id).unwrap(),
            [
                "container",
                "update",
                "--cpus",
                "0.5",
                "--memory",
                "32m",
                &id
            ]
        );
    }
}
