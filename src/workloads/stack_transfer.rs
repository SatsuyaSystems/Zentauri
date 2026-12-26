//! Reconstruct a private Compose service for a reviewed transfer. Unlike the
//! downloadable export this never returns commands, labels or environment data.
use super::*;

pub(crate) const MARKER: &str = "io.zentauri.transferred-from";
const COMPLEX: &str = "This container uses settings that cannot be transferred safely. Use the stack editor to migrate it manually.";
const DIFFERENT: &str =
    "The replacement differs from the original container. No cutover was performed.";
const MODE: &str = "Choose a standard bridge, the project's default network or isolated networking. Custom addresses and shared network namespaces require a manual migration.";

pub(crate) fn guard() -> Result<tokio::sync::SemaphorePermit<'static>> {
    permitted()?;
    CHANGES
        .try_acquire()
        .map_err(|_| "Another container change is running. Please retry.".into())
}

pub(crate) struct Transfer {
    pub id: String,
    pub name: String,
    pub source: String,
    pub service: String,
    pub running: bool,
    pub proof: String,
    pub preview: Value,
    pub definition: Value,
    original: Value,
    stopping: bool,
}

fn clean(v: &Value) -> Result<()> {
    let labels = &v["Config"]["Labels"];
    let host = &v["HostConfig"];
    if !clean_name(cname(v))
        || !matches!(text(labels, "io.zentauri.protected"), "" | "false")
        || labels.as_object().is_some_and(|m| {
            m.keys().any(|k| {
                k.starts_with("com.docker.swarm.")
                    || k.starts_with("com.docker.stack.")
                    || k.starts_with("io.kubernetes.")
                    || k.starts_with("io.zentauri.")
                        && !matches!(
                            k.as_str(),
                            MARKER | "io.zentauri.protected" | "io.zentauri.managed"
                        )
            })
        })
    {
        return Err(
            "Protected, orchestrated and recovery containers cannot be transferred.".into(),
        );
    }
    if v["Platform"] != "linux"
        || host["AutoRemove"] != false
        || !matches!(
            text(&v["State"], "Status"),
            "running" | "created" | "exited"
        )
    {
        return Err(
            "Choose a running or stopped Linux container without automatic removal.".into(),
        );
    }
    if host["PublishAllPorts"] == true
        || host["PortBindings"].as_object().is_some_and(|ports| {
            ports.values().any(|values| {
                list(values).is_empty()
                    || list(values)
                        .iter()
                        .any(|b| text(b, "HostPort").parse::<u16>().unwrap_or_default() == 0)
            })
        })
    {
        return Err("Set fixed published ports before transferring this container.".into());
    }
    if host["Privileged"] == true
        || host["VolumesFrom"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
        || [
            "Links",
            "DeviceRequests",
            "Devices",
            "DeviceCgroupRules",
            "GroupAdd",
        ]
        .iter()
        .any(|k| !list(&host[k]).is_empty())
        || !matches!(text(host, "IpcMode"), "" | "private")
        || !text(host, "PidMode").is_empty()
        || !text(host, "UTSMode").is_empty()
        || list(&host["SecurityOpt"]).iter().any(|s| {
            !matches!(
                s.as_str(),
                Some("no-new-privileges" | "no-new-privileges:true")
            )
        })
        || list(&host["Mounts"]).iter().any(|m| {
            !text(&m["VolumeOptions"], "Subpath").is_empty()
                || m["BindOptions"]["NonRecursive"] == true
        })
    {
        return Err(COMPLEX.into());
    }
    Ok(())
}

fn variables(config: &Value) -> Result<Value> {
    let mut vars = BTreeMap::new();
    for var in list(&config["Env"]) {
        let (key, value) = var
            .as_str()
            .and_then(|s| s.split_once('='))
            .ok_or(COMPLEX)?;
        if !valid_key(key) || vars.insert(key, literal(value)).is_some() {
            return Err("The container has duplicate or unsupported environment names.".into());
        }
    }
    Ok(json!(vars))
}

fn labels(config: &Value) -> Result<Value> {
    let mut labels = BTreeMap::new();
    for (key, value) in config["Labels"].as_object().into_iter().flatten() {
        if key.starts_with("com.docker.compose.") || key == MARKER {
            continue;
        }
        if key.contains(['$', '\n', '\r']) {
            return Err(COMPLEX.into());
        }
        labels.insert(key, literal(value.as_str().ok_or(COMPLEX)?));
    }
    Ok(json!(labels))
}

fn argv(args: &Value) -> Result<Value> {
    list(args)
        .iter()
        .map(|arg| {
            arg.as_str()
                .map(|s| json!(literal(s)))
                .ok_or_else(|| COMPLEX.to_owned())
        })
        .collect::<Result<Vec<_>>>()
        .map(Value::Array)
}

fn private_service(v: &Value, defaults: &Value, key: &str) -> Result<Value> {
    let mut export = Compose::default();
    export.item(v, defaults)?;
    let mut service = export.services.remove(cname(v)).ok_or(COMPLEX)?;
    let mut config = v["Config"].clone();
    inherited(&mut config, defaults);
    let env = variables(&config)?;
    if env.as_object().is_some_and(|m| !m.is_empty()) {
        service["environment"] = env;
    }
    service["labels"] = labels(&config)?;
    service["labels"][MARKER] = v["Id"].clone();
    for (name, field) in [("Cmd", "command"), ("Entrypoint", "entrypoint")] {
        if config[name].is_array() {
            service[field] = argv(&config[name])?;
        }
    }
    let health = &config["Healthcheck"];
    if health.is_object() && !list(&health["Test"]).first().is_some_and(|s| s == "NONE") {
        let mut check = json!({"test":argv(&health["Test"])?});
        for (src, dst) in [
            ("Interval", "interval"),
            ("Timeout", "timeout"),
            ("StartPeriod", "start_period"),
            ("StartInterval", "start_interval"),
        ] {
            if let Some(n) = health[src].as_u64().filter(|n| *n > 0) {
                check[dst] = json!(format!("{n}ns"));
            }
        }
        if let Some(n) = health["Retries"].as_u64().filter(|n| *n > 0) {
            check["retries"] = json!(n);
        }
        service["healthcheck"] = check;
    }
    if let Some(seconds) = config["StopTimeout"].as_u64() {
        service["stop_grace_period"] = json!(format!("{seconds}s"));
    }
    let exposed = config["ExposedPorts"]
        .as_object()
        .into_iter()
        .flat_map(|ports| ports.keys())
        .filter(|port| {
            defaults["ExposedPorts"].get(*port).is_none()
                && v["HostConfig"]["PortBindings"].get(*port).is_none()
        })
        .collect::<Vec<_>>();
    if !exposed.is_empty() {
        service["expose"] = json!(exposed);
    }
    let host = &v["HostConfig"];
    for (name, field) in [
        ("PidsLimit", "pids_limit"),
        ("MemorySwap", "memswap_limit"),
        ("CpuShares", "cpu_shares"),
        ("CpuPeriod", "cpu_period"),
        ("CpuQuota", "cpu_quota"),
    ] {
        if let Some(n) = host[name].as_i64().filter(|n| *n != 0) {
            service[field] = json!(n);
        }
    }
    if !text(host, "CpusetCpus").is_empty() {
        service["cpuset"] = host["CpusetCpus"].clone();
    }
    let log = &host["LogConfig"];
    if !text(log, "Type").is_empty() {
        let mut logging = json!({"driver":log["Type"]});
        for (k, v) in log["Config"].as_object().into_iter().flatten() {
            logging["options"][k] = json!(literal(v.as_str().ok_or(COMPLEX)?));
        }
        service["logging"] = logging;
    }
    // A project default network belongs to its project. Explicit network
    // isolation must stay isolated, including across future redeployments.
    let mode = text(host, "NetworkMode");
    let source = text(&v["Config"]["Labels"], "com.docker.compose.project");
    if mode != "none"
        && !matches!(mode, "bridge" | "default")
        && (source.is_empty() || mode != format!("{source}_default"))
    {
        return Err(MODE.into());
    }
    if v["NetworkSettings"]["Networks"]
        .as_object()
        .is_some_and(|n| {
            n.len() > 1
                || n.values().any(|item| {
                    item["IPAMConfig"]
                        .as_object()
                        .is_some_and(|o| !o.is_empty())
                })
        })
    {
        return Err(MODE.into());
    }
    let obj = service.as_object_mut().ok_or(COMPLEX)?;
    obj.remove("networks");
    if mode != "none" {
        obj.remove("network_mode");
    }
    let mut definition = json!({});
    if let Some(mounts) = service.get_mut("volumes").and_then(Value::as_array_mut) {
        for m in mounts.iter_mut() {
            match text(m, "type") {
                "bind" => {
                    let source = text(m, "source");
                    if !crate::storage::valid_game_folder(source) {
                        return Err("The bind mount is outside a dedicated application folder or points to a protected host path.".into());
                    }
                }
                "volume" => {
                    let name = text(m, "source").to_owned();
                    let alias = format!("zt_{}_{}", key, &hash(name.as_bytes())[..12]);
                    definition["volumes"][&alias] = json!({"external":true,"name":name});
                    m["source"] = json!(alias);
                    // Even a stopped candidate must never initialize an empty
                    // volume with files from the image during docker create.
                    m["volume"] = json!({"nocopy":true});
                }
                _ => return Err("Only bind mounts and Docker volumes can be transferred.".into()),
            }
        }
        mounts.sort_by(|a, b| text(a, "target").cmp(text(b, "target")));
    }
    definition["services"][key] = service;
    Ok(definition)
}

fn mounts(v: &Value) -> Vec<Value> {
    let mut mounts: Vec<_> = list(&v["Mounts"])
        .iter()
        .map(|m| {
            json!({
                "type":m["Type"],"source":if m["Type"]=="volume"{&m["Name"]}else{&m["Source"]},
                "target":m["Destination"],"readOnly":m["RW"]==false
            })
        })
        .collect();
    mounts.sort_by(|a, b| text(a, "target").cmp(text(b, "target")));
    mounts
}

fn equivalent(original: &Value, replacement: &Value) -> Result<()> {
    let a = &original["Config"];
    let b = &replacement["Config"];
    if original["Image"] != replacement["Image"]
        || mounts(original) != mounts(replacement)
        || variables(a)? != variables(b)?
        || labels(a)? != labels(b)?
        || a["ExposedPorts"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.keys())
            .ne(b["ExposedPorts"]
                .as_object()
                .into_iter()
                .flat_map(|m| m.keys()))
        || hostname(original) != hostname(replacement)
        || ["Cmd", "Entrypoint"]
            .iter()
            .any(|k| list(&a[k]) != list(&b[k]))
        || [
            "User",
            "WorkingDir",
            "Tty",
            "OpenStdin",
            "Domainname",
            "Healthcheck",
            "StopSignal",
        ]
        .iter()
        .any(|k| a[k] != b[k])
    {
        return Err(DIFFERENT.into());
    }
    let a = &original["HostConfig"];
    let b = &replacement["HostConfig"];
    if restart(original) != restart(replacement)
        || port_lines(a) != port_lines(b)
        || [
            "Privileged",
            "ReadonlyRootfs",
            "Memory",
            "MemoryReservation",
            "MemorySwap",
            "NanoCpus",
            "ShmSize",
            "CpuShares",
            "CpusetCpus",
            "CpuPeriod",
            "CpuQuota",
            "Runtime",
            "LogConfig",
            "OomScoreAdj",
            "CgroupParent",
            "UsernsMode",
        ]
        .iter()
        .any(|k| a[k] != b[k])
        || [
            "SecurityOpt",
            "CapAdd",
            "CapDrop",
            "Dns",
            "DnsOptions",
            "DnsSearch",
            "ExtraHosts",
            "Ulimits",
        ]
        .iter()
        .any(|k| list(&a[k]) != list(&b[k]))
        || (a["Init"] == true) != (b["Init"] == true)
        || a["PidsLimit"].as_i64().unwrap_or_default()
            != b["PidsLimit"].as_i64().unwrap_or_default()
    {
        return Err(DIFFERENT.into());
    }
    Ok(())
}

impl Transfer {
    pub(crate) async fn inspect(
        ctx: &str,
        id: &str,
        dest: &str,
        key: &str,
        root: &Path,
    ) -> Result<Self> {
        let store = Store::load(root)?;
        store.ensure_independent(ctx, id)?;
        if store.find(ctx, id).is_some() {
            return Err("Retire the container's recovery points and disable its update webhook before transferring it.".into());
        }
        let mut v = inspect(ctx, id).await?;
        clean(&v)?;
        if let Some(items) = v["Mounts"].as_array_mut() {
            items.sort_by(|a, b| text(a, "Destination").cmp(text(b, "Destination")));
        }
        let labels = &v["Config"]["Labels"];
        let source = text(labels, "com.docker.compose.project");
        let service = text(labels, "com.docker.compose.service");
        if source.is_empty() {
            standalone(&v)?;
            if labels
                .as_object()
                .is_some_and(|l| l.keys().any(|k| k.starts_with("com.docker.compose.")))
            {
                return Err("This container has incomplete Compose ownership labels.".into());
            }
        } else if !engine::valid_name(source)
            || !engine::valid_name(service)
            || !text(labels, "com.docker.compose.oneoff").eq_ignore_ascii_case("false")
        {
            return Err("Choose a regular Compose service from a managed editor stack.".into());
        }
        let image = text(&v["Config"], "Image");
        let defaults = image_info(ctx, image).await?;
        let local = engine::read(ctx, &["image", "inspect", "--format", "{{.Id}}", image])
            .await
            .map_err(|_| STALE)?;
        if local.trim() != text(&v, "Image") {
            return Err(
                "The local image tag changed. Reconcile this container before moving it.".into(),
            );
        }
        for volume in volume_names(&v) {
            engine::check_volume(ctx, volume).await?;
        }
        let definition = private_service(&v, &defaults, key)?;
        let network = if v["HostConfig"]["NetworkMode"] == "none" {
            "none".into()
        } else {
            format!("{dest}_default")
        };
        let preview = json!({"id":id,"container":cname(&v),"image":image,"running":running(&v),"name":dest,
            "source":source,"oldService":service,"service":key,"mounts":mounts(&v),
            "ports":port_lines(&v["HostConfig"]).lines().collect::<Vec<_>>(),"networks":[network]});
        Ok(Self {
            id: id.into(),
            name: cname(&v).into(),
            source: source.into(),
            service: service.into(),
            running: running(&v),
            proof: proof(&v),
            preview,
            definition,
            original: v,
            stopping: false,
        })
    }

    pub(crate) async fn unchanged(&self, ctx: &str) -> Result<()> {
        if proof(&inspect(ctx, &self.id).await?) != self.proof {
            return Err(STALE.into());
        }
        Ok(())
    }

    pub(crate) async fn verify(
        &self,
        ctx: &str,
        new: &str,
        project: &str,
        key: &str,
    ) -> Result<()> {
        let v = inspect(ctx, new).await?;
        let labels = &v["Config"]["Labels"];
        if labels[MARKER] != self.id
            || labels["com.docker.compose.project"] != project
            || labels["com.docker.compose.service"] != key
            || v["State"]["Status"] != "created"
        {
            return Err(DIFFERENT.into());
        }
        equivalent(&self.original, &v)
    }
    pub(crate) async fn switch(&mut self, ctx: &str, new: &str) -> Result<()> {
        self.unchanged(ctx).await?;
        if self.running {
            crate::progress::phase("Stopping the source container");
            self.stopping = true;
            command(ctx, &["container", "stop", &self.id]).await?;
            crate::progress::phase("Starting the replacement container");
            command(ctx, &["container", "start", new]).await?;
            crate::progress::phase("Checking replacement health");
            ready(ctx, new).await?;
        }
        Ok(())
    }
    pub(crate) async fn remove_candidate(&self, ctx: &str, new: &str) -> Result<()> {
        let v = inspect(ctx, new).await?;
        if v["Config"]["Labels"][MARKER] != self.id {
            return Err(STALE.into());
        }
        if running(&v) || v["State"]["Status"] == "restarting" {
            command(ctx, &["container", "stop", new]).await?;
        }
        command(ctx, &["container", "rm", new]).await
    }
    pub(crate) async fn recover(&self, ctx: &str) -> Result<()> {
        if self.stopping && !running(&inspect(ctx, &self.id).await?) {
            command(ctx, &["container", "start", &self.id]).await?;
        }
        Ok(())
    }
    pub(crate) async fn retire(&self, ctx: &str) -> Result<()> {
        command(ctx, &["container", "rm", &self.id]).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        json!({
            "Id":"a".repeat(64),"Image":"sha256:example","Name":"/api","Platform":"linux",
            "State":{"Status":"running"},
            "Config":{"Image":"example:test","Env":["KEY=secret$value","PATH=/bin"],
                "Labels":{"io.zentauri.managed":"true","custom":"abc"},
                "Cmd":["echo","$FOO"],"Entrypoint":["/bin/sh"]},
            "HostConfig":{"NetworkMode":"bridge","AutoRemove":false,
                "RestartPolicy":{"Name":"unless-stopped"},"Memory":134217728,"NanoCpus":500000000,
                "PortBindings":{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8080"}]}},
            "Mounts":[{"Type":"volume","Name":"original-data","Destination":"/data","RW":true},
                {"Type":"bind","Source":"/srv/app/config","Destination":"/etc/test","RW":false}]
        })
    }

    #[test]
    fn reconstructed_service_preserves_private_values_ports_and_real_mount_names() {
        let mut old = fixture();
        clean(&old).unwrap();
        let data = private_service(&old, &json!({"Env":["PATH=/bin"]}), "worker").unwrap();
        let job = &data["services"]["worker"];
        assert_eq!(job["environment"], json!({"KEY":"secret$$value"}));
        assert_eq!(job["command"], json!(["echo", "$$FOO"]));
        assert_eq!(job["entrypoint"], json!(["/bin/sh"]));
        assert_eq!(
            job["ports"][0],
            json!({"target":80,"protocol":"tcp","published":"8080","host_ip":"127.0.0.1"})
        );
        assert_eq!(job["labels"][MARKER], old["Id"]);
        assert!(job["network_mode"].is_null());
        let name = job["volumes"][0]["source"].as_str().unwrap();
        assert_eq!(job["volumes"][0]["volume"]["nocopy"], true);
        assert_eq!(
            data["volumes"][name],
            json!({"external":true,"name":"original-data"})
        );
        assert_eq!(job["volumes"][1]["bind"]["create_host_path"], false);
        assert_eq!(job["volumes"][1]["read_only"], true);
        old["HostConfig"]["NetworkMode"] = json!("none");
        assert_eq!(
            private_service(&old, &json!({}), "worker").unwrap()["services"]["worker"]["network_mode"],
            "none"
        );
    }

    #[test]
    fn candidate_differences_are_rejected_without_disclosing_secrets() {
        let old = fixture();
        let mut candidate = old.clone();
        candidate["Config"]["Labels"]["com.docker.compose.project"] = json!("target");
        candidate["Config"]["Labels"][MARKER] = old["Id"].clone();
        candidate["Mounts"].as_array_mut().unwrap().reverse();
        equivalent(&old, &candidate).unwrap();
        candidate["Mounts"][0]["RW"] = json!(true);
        assert_eq!(equivalent(&old, &candidate).unwrap_err(), DIFFERENT);
        candidate = old.clone();
        candidate["Config"]["Env"] = json!(["KEY=wrong"]);
        assert_eq!(equivalent(&old, &candidate).unwrap_err(), DIFFERENT);
        candidate = old.clone();
        candidate["HostConfig"]["PortBindings"]["80/tcp"][0]["HostIp"] = json!("0.0.0.0");
        assert_eq!(equivalent(&old, &candidate).unwrap_err(), DIFFERENT);
    }

    #[test]
    fn protected_ephemeral_and_unsafe_containers_are_refused() {
        for name in ["AutoRemove", "Privileged", "PublishAllPorts"] {
            let mut item = fixture();
            item["HostConfig"][name] = json!(true);
            assert!(clean(&item).is_err());
        }
        for label in [
            "io.zentauri.protected",
            "com.docker.swarm.service.id",
            "io.kubernetes.pod.name",
        ] {
            let mut item = fixture();
            item["Config"]["Labels"][label] = json!("true");
            assert!(clean(&item).is_err());
        }
        let mut item = fixture();
        item["Mounts"][1]["Source"] = json!("/srv/zentauri");
        assert!(private_service(&item, &json!({}), "worker").is_err());
    }
}
