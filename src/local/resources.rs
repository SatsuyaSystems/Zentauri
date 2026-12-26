//! Docker network and volume creation over stdin. Driver options may contain
//! sensitive data. Never copy them into command-line parameters or diagnostics.
use super::*;
use std::net::IpAddr;

fn pairs(raw: &str, label: bool) -> Result<BTreeMap<&str, &str>> {
    let mut result = BTreeMap::new();
    for row in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let (key, value) = row
            .split_once('=')
            .ok_or("Use one key=value pair per line.")?;
        if result.len() >= 128
            || !engine::valid_name(key)
            || value.len() > 2048
            || value.chars().any(char::is_control)
            || label
                && ["com.docker.", "io.zentauri.", "org.docker."]
                    .iter()
                    .any(|prefix| key.starts_with(prefix))
            || result.insert(key, value).is_some()
        {
            return Err("Use unique valid keys. Docker and Zentauri labels are reserved.".into());
        }
    }
    Ok(result)
}

struct Cidr {
    addr: IpAddr,
    bits: u8,
}
impl Cidr {
    fn parse(raw: &str, v6: bool) -> Result<Self> {
        let (addr, bits) = raw
            .split_once('/')
            .ok_or("Use CIDR notation for each subnet and allocation range.")?;
        let bits = bits
            .parse::<u8>()
            .map_err(|_| "Invalid CIDR prefix length.")?;
        let addr = addr
            .parse::<IpAddr>()
            .map_err(|_| "Invalid network address.")?;
        if addr.is_ipv6() != v6 || bits > if v6 { 128 } else { 32 } {
            return Err("Check address families and CIDR prefixes.".into());
        }
        let cidr = Self { addr, bits };
        if cidr.network(addr) != Self::number(addr) {
            return Err("Use the network address at the start of the CIDR block.".into());
        }
        Ok(cidr)
    }
    fn number(addr: IpAddr) -> u128 {
        match addr {
            IpAddr::V4(ip) => u32::from(ip) as u128,
            IpAddr::V6(ip) => u128::from(ip),
        }
    }
    fn network(&self, addr: IpAddr) -> u128 {
        let width = if addr.is_ipv6() { 128 } else { 32 };
        Self::number(addr)
            & u128::MAX
                .checked_shl(width - self.bits as u32)
                .unwrap_or_default()
    }
    fn contains(&self, ip: IpAddr) -> bool {
        ip.is_ipv6() == self.addr.is_ipv6() && self.network(ip) == Self::number(self.addr)
    }
}
fn pool(a: &Value, v6: bool) -> Result<Option<Value>> {
    let get = |key: &str| field(a, &format!("{key}{}", if v6 { "6" } else { "" }));
    let (subnet, range, gw, excluded) = (
        get("subnet"),
        get("ip-range"),
        get("gateway"),
        get("excludes"),
    );
    if subnet.is_empty() {
        if ![range, gw, excluded].iter().all(|v| v.trim().is_empty()) {
            return Err(
                "A gateway, range or exclusion requires a subnet of the same address family."
                    .into(),
            );
        }
        return Ok(None);
    }
    let cidr = Cidr::parse(subnet, v6)?;
    let mut item = json!({"Subnet":subnet});
    if !range.is_empty() {
        let smaller = Cidr::parse(range, v6)?;
        if smaller.bits < cidr.bits || !cidr.contains(smaller.addr) {
            return Err("The allocation range must fall inside its subnet.".into());
        }
        item["IPRange"] = json!(range);
    }
    let mut used = HashSet::new();
    let mut claim = |value: &str| -> Result<()> {
        let addr = value
            .parse::<IpAddr>()
            .map_err(|_| "Use a valid gateway or excluded address.")?;
        if !cidr.contains(addr) || !used.insert(addr) {
            return Err("Use unique gateway and excluded addresses inside the subnet.".into());
        }
        Ok(())
    };
    if !gw.is_empty() {
        claim(gw)?;
        item["Gateway"] = json!(gw);
    }
    let reserved = pairs(excluded, false)?;
    for v in reserved.values() {
        claim(v)?;
    }
    if !reserved.is_empty() {
        item["AuxiliaryAddresses"] = json!(reserved);
    }
    Ok(Some(item))
}
pub(super) fn network_args(a: &Value) -> Result<Value> {
    let driver = field(a, "driver");
    if !matches!(driver, "bridge" | "overlay" | "macvlan" | "ipvlan") {
        return Err("Unsupported network driver.".into());
    }
    let mut options = pairs(field(a, "options"), false)?;
    if matches!(driver, "macvlan" | "ipvlan") {
        let parent = field(a, "parent");
        let parent = parent.strip_prefix("parent=").unwrap_or(parent);
        if !engine::valid_name(parent) || options.insert("parent", parent).is_some() {
            return Err("Enter the parent interface once in its dedicated field.".into());
        }
    }
    let ipv6 = a["ipv6"] == true;
    let ipv4 = a["ipv4"] != false;
    let v4 = pool(a, false)?;
    let v6 = pool(a, true)?;
    if (!ipv4 && (!ipv6 || v4.is_some())) || (!ipv6 && v6.is_some()) {
        return Err("Enable at least one address family and clear disabled subnets.".into());
    }
    let cfg = v4.into_iter().chain(v6).collect::<Vec<_>>();
    let mut body = json!({"Name":name(a,"name")?,"Driver":driver,"Options":options,"Labels":pairs(field(a,"labels"),true)?,
        "EnableIPv6":ipv6,"Internal":a["internal"]==true,"Attachable":driver=="overlay"&&a["attachable"]==true,
        "IPAM":{"Driver":"default","Config":cfg}});
    if !ipv4 {
        body["EnableIPv4"] = json!(false)
    }
    Ok(body)
}
fn volume_args(a: &Value) -> Result<Value> {
    let name = name(a, "name")?;
    let labels = pairs(field(a, "labels"), true)?;
    let (driver, options) = match field(a, "mode") {
        "" | "local" => ("local", json!({})),
        "tmpfs" => {
            let size = field(a, "size")
                .parse::<u64>()
                .ok()
                .filter(|n| (1..=16_777_216).contains(n))
                .ok_or("Choose a tmpfs size between 1 and 16777216 MiB.")?;
            let permissions = field(a, "permissions");
            if permissions.len() != 3 || !permissions.bytes().all(|b| matches!(b, b'0'..=b'7')) {
                return Err("Use three octal digits, such as 700 or 750.".into());
            }
            (
                "local",
                json!({"type":"tmpfs","device":"tmpfs","o":format!("size={size}m,mode={permissions},nosuid,nodev")}),
            )
        }
        "driver" => {
            if a["confirm"] != name {
                return Err("Confirm the volume name to use custom driver settings.".into());
            }
            let driver = field(a, "driver");
            if driver.is_empty()
                || driver.len() > 256
                || !driver
                    .split('/')
                    .all(|segment| segment.split(':').all(engine::valid_name))
            {
                return Err("Specify a valid installed Docker driver.".into());
            }
            let opts = pairs(field(a, "options"), false)?;
            if driver == "local" && !opts.is_empty() {
                let kind = opts.get("type").copied().unwrap_or_default();
                let device = opts.get("device").copied().unwrap_or_default();
                if !matches!((kind, device), ("tmpfs", "tmpfs"))
                    && !(matches!(kind, "nfs" | "nfs4") && device.starts_with(":/"))
                    && !(kind == "cifs" && device.starts_with("//"))
                    || opts.get("o").is_some_and(|s| {
                        s.split(',')
                            .any(|v| matches!(v.trim(), "bind" | "rbind" | "move" | "remount"))
                    })
                {
                    return Err("Use local tmpfs, NFS or CIFS with a matching device. Host bind mounts are not allowed here.".into());
                }
            }
            (driver, json!(opts))
        }
        _ => return Err("Choose a volume type.".into()),
    };
    Ok(json!({"Name":name,"Driver":driver,"DriverOpts":options,"Labels":labels}))
}

pub(super) async fn create(ctx: &str, a: &Value, volume: bool) -> Result<Value> {
    let mut body = if volume {
        volume_args(a)?
    } else {
        network_args(a)?
    };
    let resource = if volume { "volume" } else { "network" };
    let name = name(a, "name")?;
    let names = read(ctx, &[resource, "ls", "--format", "{{.Name}}"]).await?;
    if names.lines().any(|v| v == name) {
        return Err(format!("This {resource} name is already in use."));
    }
    let marker = uuid::Uuid::new_v4().to_string();
    body["Labels"]["io.zentauri.creation"] = json!(marker);
    let version = if volume { "v1.44" } else { "v1.47" };
    let body = body.to_string();
    let request = format!(
        "POST /{version}/{resource}s/create HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let error = if volume {
        "Docker did not create this volume. Check the installed driver, device and options."
    } else {
        "Docker did not create this network. Check Docker API v1.47 support, driver options, overlapping subnets and gateway addresses."
    };
    let result = run(Some(ctx), &["system", "dial-stdio"], Some(&request), 60)
        .await
        .map_err(|_| error)?
        .0;
    if !result.starts_with("HTTP/1.1 201 ") {
        return Err(error.into());
    }
    let format = r#"{{index .Labels "io.zentauri.creation"}}"#;
    let verified = read(ctx, &[resource, "inspect", "--format", format, name])
        .await
        .unwrap_or_default();
    if verified.trim() != marker {
        return Err(format!(
            "Unable to verify the new {resource}. Refresh before retrying."
        ));
    }
    Ok(json!({"name":name}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dual_stack_ranges_and_exclusions() {
        let mut a = json!({"name":"test","driver":"bridge","ipv6":true,"subnet":"10.12.0.0/16","gateway":"10.12.0.1","excludes":"server=10.12.0.5",
             "subnet6":"fd00:ab::/64","ip-range6":"fd00:ab::/80","excludes6":"test=fd00:ab::3","labels":"team=test","options":"com.docker.network.driver.mtu=1450"});
        let body = network_args(&a).unwrap();
        assert_eq!(
            body["IPAM"]["Config"][1]["AuxiliaryAddresses"]["test"],
            "fd00:ab::3"
        );
        assert_eq!(body["Labels"]["team"], "test");
        assert_eq!(body["Options"]["com.docker.network.driver.mtu"], "1450");
        for (key, bad) in [
            ("excludes", "bad=10.12.0.1"),
            ("excludes", "bad=10.13.0.5"),
            ("subnet6", "10.12.0.0/24"),
            ("ip-range6", "fd00:bb::/64"),
            ("labels", "io.zentauri.protected=true"),
        ] {
            let previous = a[key].clone();
            a[key] = json!(bad);
            assert!(network_args(&a).is_err());
            a[key] = previous;
        }
    }
    #[test]
    fn temporary_storage_is_bounded() {
        let mut a = json!({"name":"cache","mode":"tmpfs","permissions":"700","size":"256"});
        assert_eq!(
            volume_args(&a).unwrap()["DriverOpts"]["o"],
            "size=256m,mode=700,nosuid,nodev"
        );
        a["size"] = json!("0");
        assert!(volume_args(&a).is_err());
        let mut a = json!({"name":"cache","mode":"driver","driver":"local","options":"type=none\ndevice=/\no=bind","confirm":"cache"});
        assert!(volume_args(&a).is_err());
        a["driver"] = json!("plugin:latest");
        a["options"] = json!("size=256");
        assert!(volume_args(&a).is_ok());
        a["confirm"] = json!("");
        assert!(volume_args(&a).is_err());
    }
}
