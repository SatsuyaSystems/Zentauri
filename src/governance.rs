//! Fleet policies are explicit bindings to immutable Docker container IDs.
//! Never select by wildcard, mutate by name, or expand a saved group silently.
use crate::{access, engine};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tokio::task::JoinSet;
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
type Bindings = BTreeMap<String, String>;
type Policies = BTreeMap<String, Rule>;
type Audit = (String, String, Result<()>);
const FILE: &str = "governance.json";
const STALE: &str = "The policy or container changed. Review the current values before confirming.";
const GIT_ONLY: &str = "Git-only mode permits monitoring, but blocks repairs.";
const RESCOPE: &str =
    "Group membership changed or the group is unavailable. Edit and preview this policy again.";
const MAX_TARGETS: usize = 8;
const MAX_RULES: usize = 64;
const MAX_REPAIRS: usize = 4;
const MIB: u64 = 1024 * 1024;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Spec {
    name: String,
    container: String,
    environment: String,
    group: String,
    restart: String,
    cpus: String,
    memory: String,
    automatic: bool,
    interval: u32,
}

fn identifier(s: &str) -> bool {
    s.len() <= 255
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn full_id(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn proof(value: impl Serialize) -> String {
    format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&value).expect("serializable policy"))
    )
}

impl Spec {
    fn validate(&self) -> Result<()> {
        if !identifier(&self.name) || self.name.len() > 64 || !identifier(&self.container) {
            return Err("Use exact names with letters, digits, periods, underscores and hyphens. Policy names allow up to 64 characters.".into());
        }
        if self.environment.is_empty() == self.group.is_empty()
            || (!self.environment.is_empty() && !identifier(&self.environment))
            || self.group.len() > 255
            || self.group.chars().any(char::is_control)
        {
            return Err("Choose one environment or one environment group.".into());
        }
        if !(5..=1440).contains(&self.interval) {
            return Err("Use a check interval of 5–1440 minutes.".into());
        }
        if self.restart.is_empty() && self.cpus.is_empty() && self.memory.is_empty() {
            return Err("Choose at least one setting to monitor.".into());
        }
        if !matches!(
            self.restart.as_str(),
            "" | "no" | "always" | "on-failure" | "unless-stopped"
        ) {
            return Err("Invalid restart policy.".into());
        }
        if !self.cpus.is_empty()
            && (self.cpus.len() > 8
                || !self.cpus.bytes().all(|b| b == b'.' || b.is_ascii_digit())
                || self
                    .cpus
                    .split_once('.')
                    .is_some_and(|(_, f)| f.is_empty() || f.len() > 3)
                || !self
                    .cpus
                    .parse::<f64>()
                    .is_ok_and(|n| (0.01..=256.0).contains(&n)))
        {
            return Err("Use 0.01–256 CPU cores with at most three decimal places.".into());
        }
        if !self.memory.is_empty()
            && (!self.memory.bytes().all(|b| b.is_ascii_digit())
                || self.memory.len() > 7
                || !self
                    .memory
                    .parse::<u64>()
                    .is_ok_and(|n| (16..=1048576).contains(&n)))
        {
            return Err("Use a whole memory limit of 16–1048576 MiB.".into());
        }
        Ok(())
    }

    fn scope(&self, groups: &Value) -> Result<BTreeSet<String>> {
        if !self.environment.is_empty() {
            return Ok(BTreeSet::from([self.environment.clone()]));
        }
        let group = groups
            .as_array()
            .and_then(|list| list.iter().find(|g| g["name"] == self.group))
            .ok_or("Select an existing environment group.")?;
        let contexts: BTreeSet<String> =
            serde_json::from_value(group["contexts"].clone()).map_err(|_| RESCOPE)?;
        if contexts.is_empty()
            || contexts.len() > MAX_TARGETS
            || contexts.iter().any(|c| !identifier(c))
        {
            return Err("Select a group of one to eight Docker environments.".into());
        }
        Ok(contexts)
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Rule {
    spec: Spec,
    revision: String,
    bindings: Bindings,
}

impl Rule {
    fn same_scope(&self, groups: &Value) -> bool {
        self.spec
            .scope(groups)
            .is_ok_and(|scope| scope.iter().eq(self.bindings.keys()))
    }
}

// Read only policy-relevant fields. Never include full labels or environment
// variables in a scan result, persisted data, or command diagnostics.
const INSPECT: &str = concat!(
    r#"{"id":{{json .Id}},"name":{{json .Name}},"state":{{json .State.Status}},"platform":{{json .Platform}},"#,
    r#""restart":{{json .HostConfig.RestartPolicy.Name}},"retries":{{json .HostConfig.RestartPolicy.MaximumRetryCount}},"#,
    r#""cpus":{{json .HostConfig.NanoCpus}},"memory":{{json .HostConfig.Memory}},"auto_remove":{{json .HostConfig.AutoRemove}},"#,
    r#""protected":{{if .Config.Labels}}{{json (index .Config.Labels "io.zentauri.protected")}}{{else}}null{{end}},"#,
    r#""swarm":{{if .Config.Labels}}{{json (index .Config.Labels "com.docker.swarm.service.id")}}{{else}}null{{end}}}"#
);

#[derive(Serialize, Deserialize)]
struct Observed {
    id: String,
    name: String,
    state: String,
    platform: String,
    restart: String,
    retries: u32,
    cpus: u64,
    memory: u64,
    auto_remove: bool,
    protected: Option<String>,
    swarm: Option<String>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    context: String,
    id: String,
    state: String,
    status: String,
    changes: Vec<Value>,
    message: String,
    proof: String,
    manual_only: bool,
    #[serde(skip)]
    flags: Vec<String>,
}

impl Target {
    fn blocked(context: &str, id: &str, error: &str) -> Self {
        Self {
            context: context.into(),
            id: id.into(),
            status: "blocked".into(),
            message: error.into(),
            ..Self::default()
        }
    }

    fn change(&mut self, field: &str, from: String, to: String, option: &str, value: String) {
        self.changes
            .push(json!({"field":field, "from":from, "to":to}));
        self.flags.extend([option.to_owned(), value]);
        self.status = "drift".into();
    }

    fn plan(spec: &Spec, context: &str, pin: Option<&str>, observed: &Observed) -> Result<Self> {
        if !full_id(&observed.id)
            || observed.name != format!("/{}", spec.container)
            || pin.is_some_and(|id| id != observed.id)
        {
            return Err("Container renamed or replaced. Review a new binding.".into());
        }
        if observed
            .protected
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("true"))
        {
            return Err("Protected containers are excluded.".into());
        }
        if observed.platform != "linux"
            || observed.auto_remove
            || observed.swarm.as_deref().is_some_and(|s| !s.is_empty())
            || !matches!(observed.state.as_str(), "running" | "exited" | "created")
        {
            return Err("Select a running, created or stopped Linux container outside Swarm without auto-remove.".into());
        }
        let mut target = Self {
            context: context.into(),
            id: observed.id.clone(),
            state: observed.state.clone(),
            status: "compliant".into(),
            proof: proof((spec, context, observed)),
            ..Self::default()
        };
        let restart = match observed.restart.as_str() {
            "" => "no".into(),
            "on-failure" if observed.retries > 0 => format!("on-failure:{}", observed.retries),
            _ => observed.restart.clone(),
        };
        if !spec.restart.is_empty() && spec.restart != restart {
            target.change(
                "Restart",
                restart,
                spec.restart.clone(),
                "--restart",
                spec.restart.clone(),
            );
        }
        if let Ok(cores) = spec.cpus.parse::<f64>()
            && (cores * 1e9).round() as u64 != observed.cpus
        {
            let from = if observed.cpus == 0 {
                "Unlimited".into()
            } else {
                (observed.cpus as f64 / 1e9).to_string()
            };
            target.change(
                "CPU cores",
                from,
                spec.cpus.clone(),
                "--cpus",
                spec.cpus.clone(),
            );
        }
        if let Ok(mib) = spec.memory.parse::<u64>()
            && mib * MIB != observed.memory
        {
            let from = if observed.memory == 0 {
                "Unlimited".into()
            } else {
                format!("{} MiB", observed.memory as f64 / MIB as f64)
            };
            target.change(
                "Memory",
                from,
                format!("{mib} MiB"),
                "--memory",
                format!("{mib}m"),
            );
            // Never lower active memory limits automatically: Linux can kill
            // the workload if its resident set cannot be reclaimed.
            target.manual_only = observed.state == "running"
                && (observed.memory == 0 || mib * MIB < observed.memory);
        }
        Ok(target)
    }
}

#[cfg(test)]
type Simulator = std::sync::Arc<dyn Fn(&str, &[String]) -> Result<String> + Send + Sync>;

#[derive(Clone, Default)]
struct Docker {
    #[cfg(test)]
    simulator: Option<Simulator>,
}

impl Docker {
    async fn execute(&self, context: &str, args: &[String], seconds: u64) -> Result<String> {
        #[cfg(test)]
        if let Some(simulator) = &self.simulator {
            return simulator(context, args);
        }
        Ok(engine::run(Some(context), args, None, seconds).await?.0)
    }

    async fn inspect(&self, spec: &Spec, context: &str, pin: Option<&str>) -> Result<Target> {
        let args =
            ["container", "inspect", "--format", INSPECT, &spec.container].map(str::to_owned);
        let raw = self
            .execute(context, &args, 10)
            .await
            .map_err(|_| "Container unavailable. Check the exact name and Docker connection.")?;
        let observed =
            serde_json::from_str(&raw).map_err(|_| "Cannot verify the container configuration.")?;
        Target::plan(spec, context, pin, &observed)
    }

    async fn scan(&self, spec: &Spec, bindings: &Bindings) -> Result<Vec<Target>> {
        let mut jobs = JoinSet::new();
        for (context, id) in bindings {
            let (docker, spec, context, id) =
                (self.clone(), spec.clone(), context.clone(), id.clone());
            jobs.spawn(async move {
                let pin = if id.is_empty() {
                    None
                } else {
                    Some(id.as_str())
                };
                docker
                    .inspect(&spec, &context, pin)
                    .await
                    .unwrap_or_else(|e| Target::blocked(&context, &id, &e))
            });
        }
        let mut targets = Vec::new();
        while let Some(result) = jobs.join_next().await {
            targets.push(result.map_err(|_| "Policy scan interrupted.")?);
        }
        targets.sort_by(|a, b| a.context.cmp(&b.context));
        Ok(targets)
    }

    async fn repair(
        &self,
        rule: &Rule,
        context: &str,
        expected: &str,
        scheduled: bool,
    ) -> Result<Target> {
        let id = rule
            .bindings
            .get(context)
            .ok_or("Environment is outside the policy.")?;
        let current = self.inspect(&rule.spec, context, Some(id)).await?;
        if expected != current.proof || current.flags.is_empty() {
            return Err(STALE.into());
        }
        if scheduled && (!rule.spec.automatic || current.manual_only) {
            return Err("Manual confirmation is required for this repair.".into());
        }
        let mut args = vec!["container".into(), "update".into()];
        args.extend(current.flags);
        args.push(id.clone());
        self.execute(context, &args, 30).await.map_err(|_| {
            "Docker update failed. Scan again and check host limits, swap settings and Docker permissions."
        })?;
        let verified = self.inspect(&rule.spec, context, Some(id)).await?;
        if verified.status != "compliant" {
            return Err("Docker accepted the request but drift remains. Run a fresh scan.".into());
        }
        Ok(verified)
    }
}

#[derive(Default)]
struct Scan {
    checked: i64,
    targets: Vec<Target>,
}

pub struct Governance {
    dir: PathBuf,
    policies: Policies,
    scans: BTreeMap<String, Scan>,
    git_only: bool,
    docker: Docker,
}

fn validate_records(policies: &Policies) -> Result<()> {
    if policies.len() > MAX_RULES {
        return Err("At most 64 governance policies are supported.".into());
    }
    let mut ids = BTreeSet::new();
    for (name, rule) in policies {
        rule.spec.validate()?;
        if name != &rule.spec.name
            || Uuid::parse_str(&rule.revision).is_err()
            || rule.bindings.is_empty()
            || rule.bindings.len() > MAX_TARGETS
            || (!rule.spec.environment.is_empty()
                && (rule.bindings.len() != 1
                    || !rule.bindings.contains_key(&rule.spec.environment)))
        {
            return Err("Invalid governance policy record.".into());
        }
        for (context, id) in &rule.bindings {
            if !identifier(context) || !full_id(id) {
                return Err("Invalid governance policy target.".into());
            }
            if !ids.insert(id) {
                return Err("Each container can belong to just one policy, including aliases of the same host.".into());
            }
        }
    }
    Ok(())
}

impl Governance {
    pub fn open(dir: &Path) -> Result<Self> {
        let policies = access::read_json(dir, FILE)?.unwrap_or_default();
        validate_records(&policies)?;
        Ok(Self {
            dir: dir.to_owned(),
            policies,
            scans: BTreeMap::new(),
            git_only: std::env::var("ZENTAURI_GIT_ONLY").as_deref() == Ok("1"),
            docker: Docker::default(),
        })
    }

    fn commit(&mut self, policies: Policies) -> Result<()> {
        validate_records(&policies)?;
        access::save_json(&self.dir, FILE, &policies)?;
        self.policies = policies;
        Ok(())
    }

    fn view(&self, rule: &Rule, groups: &Value) -> Value {
        let scan = self.scans.get(&rule.spec.name);
        let targets = if !rule.same_scope(groups) {
            rule.bindings
                .iter()
                .map(|(ctx, id)| Target::blocked(ctx, id, RESCOPE))
                .collect()
        } else if let Some(scan) = scan {
            scan.targets.clone()
        } else {
            rule.bindings
                .iter()
                .map(|(ctx, id)| Target {
                    context: ctx.clone(),
                    id: id.clone(),
                    status: "unchecked".into(),
                    ..Target::default()
                })
                .collect()
        };
        json!({"spec":rule.spec,"revision":rule.revision,"checked":scan.map_or(0, |s| s.checked),"targets":targets})
    }

    pub async fn action(
        &mut self,
        _context: &str,
        op: &str,
        args: &Value,
        groups: &Value,
    ) -> Result<Value> {
        if op == "governance.list" {
            let scopes: Vec<_> = groups
                .as_array()
                .into_iter()
                .flatten()
                .map(|g| json!({"name":g["name"],"contexts":g["contexts"]}))
                .collect();
            return Ok(
                json!({"groups":scopes, "policies":self.policies.values().map(|r| self.view(r, groups)).collect::<Vec<_>>()}),
            );
        }
        let name = engine::name(args, "name")?;
        let prior = self.policies.get(name).cloned();
        if matches!(op, "governance.preview" | "governance.save") {
            let spec: Spec =
                serde_json::from_value(args.clone()).map_err(|_| "Invalid policy settings.")?;
            spec.validate()?;
            if self.git_only && spec.automatic {
                return Err(GIT_ONLY.into());
            }
            if prior.as_ref().map(|r| r.revision.as_str())
                != args["revision"].as_str().filter(|s| !s.is_empty())
            {
                return Err(
                    "Choose a unique policy name or reload the current policy before editing."
                        .into(),
                );
            }
            let scope = spec
                .scope(groups)?
                .into_iter()
                .map(|c| (c, String::new()))
                .collect();
            let mut targets = self.docker.scan(&spec, &scope).await?;
            let mut occupied: BTreeSet<String> = self
                .policies
                .values()
                .filter(|rule| rule.spec.name != spec.name)
                .flat_map(|rule| rule.bindings.values().cloned())
                .collect();
            for target in &mut targets {
                if !target.id.is_empty() && !occupied.insert(target.id.clone()) {
                    *target = Target::blocked(
                        &target.context,
                        &target.id,
                        "A policy already covers this container or another alias of this host.",
                    );
                }
            }
            let proof = proof((&spec, &targets, args["revision"].as_str()));
            if op == "governance.preview" {
                return Ok(json!({"spec":spec,"targets":targets,"proof":proof}));
            }
            if args["confirm"] != name || args["proof"] != proof {
                return Err(STALE.into());
            }
            if targets.iter().any(|t| t.status == "blocked") {
                return Err("Every target must be available and eligible before saving.".into());
            }
            let bindings = targets
                .iter()
                .map(|t| (t.context.clone(), t.id.clone()))
                .collect();
            let rule = Rule {
                spec,
                bindings,
                revision: Uuid::new_v4().to_string(),
            };
            let mut next = self.policies.clone();
            next.insert(name.into(), rule.clone());
            self.commit(next)?;
            self.scans.insert(
                name.into(),
                Scan {
                    checked: Timestamp::now().as_second(),
                    targets,
                },
            );
            return Ok(self.view(&rule, groups));
        }
        let mut rule = prior.ok_or("Policy not found.")?;
        if op == "governance.scan" {
            if !rule.same_scope(groups) {
                return Err(RESCOPE.into());
            }
            let targets = self.docker.scan(&rule.spec, &rule.bindings).await?;
            self.scans.insert(
                name.into(),
                Scan {
                    checked: Timestamp::now().as_second(),
                    targets,
                },
            );
            return Ok(self.view(&rule, groups));
        }
        if args["revision"] != rule.revision {
            return Err(STALE.into());
        }
        match op {
            "governance.pause" | "governance.remove" => {
                if args["confirm"] != name {
                    return Err("Confirm the policy name.".into());
                }
                let mut next = self.policies.clone();
                if op == "governance.remove" {
                    next.remove(name);
                } else {
                    rule.spec.automatic = false;
                    rule.revision = Uuid::new_v4().to_string();
                    next.insert(name.into(), rule);
                }
                self.commit(next)?;
                self.scans.remove(name);
                Ok(json!({}))
            }
            "governance.repair" => {
                if self.git_only {
                    return Err(GIT_ONLY.into());
                }
                if !rule.same_scope(groups) {
                    return Err(RESCOPE.into());
                }
                if args["confirm"] != rule.spec.container {
                    return Err("Confirm the container name.".into());
                }
                let context = engine::name(args, "context")?;
                let expected = args["proof"].as_str().ok_or(STALE)?;
                let verified = self.docker.repair(&rule, context, expected, false).await?;
                if let Some(scan) = self.scans.get_mut(name)
                    && let Some(target) = scan.targets.iter_mut().find(|t| t.context == context)
                {
                    *target = verified;
                }
                Ok(self.view(&rule, groups))
            }
            _ => Err("Unsupported governance action.".into()),
        }
    }

    // One bounded sweep per timer tick. Older scans come first so a slow
    // context cannot permanently starve other policies.
    pub async fn reconcile(&mut self, groups: &Value) -> Vec<Audit> {
        let mut due: Vec<_> = self
            .policies
            .values()
            .filter_map(|r| {
                let last = self.scans.get(&r.spec.name).map_or(0, |s| s.checked);
                let elapsed = Timestamp::now().as_second().saturating_sub(last);
                (elapsed < 0 || elapsed >= i64::from(r.spec.interval) * 60)
                    .then_some((last, r.clone()))
            })
            .collect();
        due.sort_by_key(|(last, _)| *last);
        let start = Instant::now();
        let mut audit = Vec::new();
        let mut budget = MAX_REPAIRS;
        for (_, rule) in due {
            if start.elapsed() >= Duration::from_secs(15) {
                break;
            }
            let name = &rule.spec.name;
            let scan = if rule.same_scope(groups) {
                self.docker.scan(&rule.spec, &rule.bindings).await
            } else {
                Err(RESCOPE.into())
            };
            let mut targets = scan.unwrap_or_else(|e| {
                rule.bindings
                    .iter()
                    .map(|(c, id)| Target::blocked(c, id, &e))
                    .collect()
            });
            for target in &mut targets {
                let context = &target.context;
                if target.status == "blocked" {
                    audit.push((context.clone(), name.clone(), Err(target.message.clone())));
                } else if target.status == "drift"
                    && rule.spec.automatic
                    && !self.git_only
                    && !target.manual_only
                    && budget > 0
                    && start.elapsed() < Duration::from_secs(15)
                {
                    budget -= 1;
                    let result = self
                        .docker
                        .repair(&rule, context, &target.proof, true)
                        .await;
                    audit.push((
                        context.clone(),
                        name.clone(),
                        result.as_ref().map(|_| ()).map_err(Clone::clone),
                    ));
                    *target = result.unwrap_or_else(|e| Target::blocked(context, &target.id, &e));
                }
            }
            self.scans.insert(
                name.clone(),
                Scan {
                    checked: Timestamp::now().as_second(),
                    targets,
                },
            );
        }
        audit
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tempfile::tempdir;

    fn sample() -> Value {
        json!({"name":"web-runtime","container":"web","environment":"east","interval":5,
            "restart":"unless-stopped","cpus":"0.5","memory":"128"})
    }

    fn observed(digit: char) -> Value {
        json!({"id":digit.to_string().repeat(64),"name":"/web","state":"running","platform":"linux",
            "restart":"no","retries":0,"cpus":0,"memory":0,"auto_remove":false,"protected":"","swarm":""})
    }

    #[derive(Default)]
    struct Fleet {
        containers: BTreeMap<String, Value>,
        updates: Vec<(String, Vec<String>)>,
        ignore_updates: bool,
    }

    // The test double handles the exact two CLI forms used by governance.
    // No test depends on a live daemon, a host context, or real containers.
    fn fleet(dir: &Path) -> (Governance, Arc<Mutex<Fleet>>) {
        let mut service = Governance::open(dir).unwrap();
        service.git_only = false;
        let mut fleet = Fleet::default();
        fleet.containers.insert("east".into(), observed('a'));
        fleet.containers.insert("west".into(), observed('b'));
        let state = Arc::new(Mutex::new(fleet));
        let data = state.clone();
        service.docker.simulator = Some(Arc::new(move |context, args| {
            let mut s = data.lock().unwrap();
            assert_eq!(args[0], "container");
            match args[1].as_str() {
                "inspect" => {
                    assert_eq!(&args[2..], ["--format", INSPECT, "web"]);
                    s.containers
                        .get(context)
                        .map(Value::to_string)
                        .ok_or("Hidden engine details.".into())
                }
                "update" => {
                    s.updates.push((context.into(), args.to_owned()));
                    if s.ignore_updates {
                        return Ok(String::new());
                    }
                    let row = s.containers.get_mut(context).unwrap();
                    assert_eq!(row["id"], args.last().unwrap().as_str());
                    let (flags, extra) = args[2..args.len() - 1].as_chunks::<2>();
                    assert!(extra.is_empty());
                    for flag in flags {
                        match flag[0].as_str() {
                            "--restart" => {
                                row["restart"] = json!(flag[1]);
                                row["retries"] = json!(0);
                            }
                            "--cpus" => {
                                row["cpus"] = json!((flag[1].parse::<f64>().unwrap() * 1e9) as u64)
                            }
                            "--memory" => {
                                row["memory"] = json!(
                                    flag[1].strip_suffix('m').unwrap().parse::<u64>().unwrap()
                                        * MIB
                                )
                            }
                            _ => panic!("Unexpected mutation"),
                        }
                    }
                    Ok(String::new())
                }
                _ => panic!("Unexpected Docker command"),
            }
        }));
        (service, state)
    }

    async fn save(service: &mut Governance, mut args: Value, groups: &Value) -> Result<Value> {
        let view = service
            .action("east", "governance.preview", &args, groups)
            .await?;
        args["proof"] = view["proof"].clone();
        args["confirm"] = args["name"].clone();
        service
            .action("east", "governance.save", &args, groups)
            .await
    }

    fn repair(policy: &Value) -> Value {
        json!({"name":"web-runtime","confirm":"web","context":"east","revision":policy["revision"],
               "proof":policy["targets"][0]["proof"]})
    }

    #[tokio::test]
    async fn confirmation_and_fresh_observations_are_required_before_any_update() {
        let tmp = tempdir().unwrap();
        let (mut g, state) = fleet(tmp.path());
        let groups = json!([]);
        let mut input = sample();
        assert!(
            g.action("east", "governance.save", &input, &groups)
                .await
                .is_err()
        );
        let view = g
            .action("east", "governance.preview", &input, &groups)
            .await
            .unwrap();
        input["proof"] = view["proof"].clone();
        input["confirm"] = input["name"].clone();
        input["automatic"] = json!(true);
        assert!(
            g.action("east", "governance.save", &input, &groups)
                .await
                .is_err()
        );
        let policy = save(&mut g, sample(), &groups).await.unwrap();
        assert_eq!(policy["targets"][0]["status"], "drift");
        assert_eq!(policy["targets"][0]["manualOnly"], true);
        let args = repair(&policy);
        for key in ["name", "context", "revision", "proof", "confirm"] {
            let mut changed = args.clone();
            changed[key] = json!("changed");
            assert!(
                g.action("east", "governance.repair", &changed, &groups)
                    .await
                    .is_err()
            );
        }
        state.lock().unwrap().containers.get_mut("east").unwrap()["cpus"] = json!(500_000_000);
        assert!(
            g.action("east", "governance.repair", &args, &groups)
                .await
                .is_err()
        );
        assert!(state.lock().unwrap().updates.is_empty());
        let scanned = g
            .action("east", "governance.scan", &sample(), &groups)
            .await
            .unwrap();
        let result = g
            .action("east", "governance.repair", &repair(&scanned), &groups)
            .await
            .unwrap();
        assert_eq!(result["targets"][0]["status"], "compliant");
        assert_eq!(
            state.lock().unwrap().updates[0].1,
            [
                "container",
                "update",
                "--restart",
                "unless-stopped",
                "--memory",
                "128m",
                &"a".repeat(64)
            ]
        );
        assert!(
            g.action("east", "governance.repair", &repair(&scanned), &groups)
                .await
                .is_err()
        );
        assert_eq!(state.lock().unwrap().updates.len(), 1);
    }

    #[tokio::test]
    async fn protected_missing_replaced_and_swarm_workloads_are_never_mutated() {
        let tmp = tempdir().unwrap();
        let (mut g, state) = fleet(tmp.path());
        let groups = json!([]);
        let mut spec = sample();
        spec["automatic"] = json!(true);
        spec["memory"] = json!("");
        let policy = save(&mut g, spec.clone(), &groups).await.unwrap();
        for change in [
            json!({"protected":"true"}),
            json!({"swarm":"service"}),
            json!({"name":"/renamed"}),
            json!({"platform":"windows"}),
            json!({"id":"c".repeat(64)}),
            json!({"auto_remove":true}),
            json!({"state":"restarting"}),
            json!({"id":"abcdef"}),
        ] {
            let mut row = observed('a');
            row.as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            state.lock().unwrap().containers.insert("east".into(), row);
            assert!(
                g.action("east", "governance.repair", &repair(&policy), &groups)
                    .await
                    .is_err()
            );
            g.scans.clear();
            assert!(g.reconcile(&groups).await[0].2.is_err());
        }
        state.lock().unwrap().containers.clear();
        let result = g
            .action("east", "governance.scan", &spec, &groups)
            .await
            .unwrap();
        assert_eq!(result["targets"][0]["status"], "blocked");
        assert!(!result.to_string().contains("Hidden engine details"));
        assert!(state.lock().unwrap().updates.is_empty());
    }

    #[tokio::test]
    async fn scheduled_repairs_are_opt_in_bounded_verified_and_reversible_to_monitoring() {
        let tmp = tempdir().unwrap();
        let (mut g, state) = fleet(tmp.path());
        let groups = json!([{"name":"App servers","contexts":["east","west"]}]);
        let mut spec = sample();
        spec["environment"] = json!("");
        spec["group"] = json!("App servers");
        let p = save(&mut g, spec.clone(), &groups).await.unwrap();
        g.scans.clear();
        assert!(g.reconcile(&groups).await.is_empty());
        spec["revision"] = p["revision"].clone();
        spec["automatic"] = json!(true);
        let p = save(&mut g, spec.clone(), &groups).await.unwrap();
        assert!(g.reconcile(&groups).await.is_empty()); // not due
        let (mut g, state2) = fleet(tmp.path()); // persisted after restart
        assert!(g.reconcile(&groups).await.is_empty()); // would lower live memory
        spec["revision"] = p["revision"].clone();
        spec["memory"] = json!("");
        let p = save(&mut g, spec.clone(), &groups).await.unwrap();
        g.scans.clear();
        g.git_only = true;
        assert!(
            g.action("east", "governance.repair", &repair(&p), &groups)
                .await
                .is_err()
        );
        assert!(g.reconcile(&groups).await.is_empty());
        g.git_only = false;
        g.scans.clear();
        let drifted = json!([{"name":"App servers","contexts":["east"]}]);
        assert!(
            g.reconcile(&drifted)
                .await
                .iter()
                .all(|(_, _, r)| r.is_err())
        );
        assert!(
            g.action("east", "governance.repair", &repair(&p), &drifted)
                .await
                .is_err()
        );
        assert!(state.lock().unwrap().updates.is_empty());
        assert!(state2.lock().unwrap().updates.is_empty());
        g.scans.clear();
        let events = g.reconcile(&groups).await;
        assert_eq!(events.len(), 2);
        assert!(
            events
                .iter()
                .all(|(_, name, r)| name == "web-runtime" && r.is_ok())
        );
        assert_eq!(state2.lock().unwrap().updates.len(), 2);
        let mut auth =
            json!({"name":"web-runtime","revision":p["revision"],"confirm":"web-runtime"});
        g.action("east", "governance.pause", &auth, &groups)
            .await
            .unwrap();
        assert!(
            g.action("east", "governance.remove", &auth, &groups)
                .await
                .is_err()
        );
        auth["revision"] = json!(g.policies["web-runtime"].revision);
        g.action("east", "governance.remove", &auth, &groups)
            .await
            .unwrap();
        assert!(Governance::open(tmp.path()).unwrap().policies.is_empty());
    }

    #[tokio::test]
    async fn duplicate_bindings_and_unverified_repairs_fail_closed() {
        let tmp = tempdir().unwrap();
        let (mut g, state) = fleet(tmp.path());
        let groups = json!([]);
        let p = save(&mut g, sample(), &groups).await.unwrap();
        let mut duplicate = sample();
        duplicate["name"] = json!("second");
        assert!(save(&mut g, duplicate, &groups).await.is_err());
        state.lock().unwrap().ignore_updates = true;
        assert!(
            g.action("east", "governance.repair", &repair(&p), &groups)
                .await
                .unwrap_err()
                .contains("drift remains")
        );
        assert_eq!(state.lock().unwrap().updates.len(), 1);
    }

    #[tokio::test]
    async fn sweep_limits_updates_and_never_adopts_an_extra_host() {
        let tmp = tempdir().unwrap();
        let (mut g, state) = fleet(tmp.path());
        let contexts: Vec<_> = ('0'..='5')
            .map(|digit| {
                let context = format!("node-{digit}");
                state
                    .lock()
                    .unwrap()
                    .containers
                    .insert(context.clone(), observed(digit));
                context
            })
            .collect();
        let groups = json!([{"name":"web servers","contexts":contexts}]);
        let mut spec = sample();
        spec["environment"] = json!("");
        spec["group"] = json!("web servers");
        spec["automatic"] = json!(true);
        spec["memory"] = json!("");
        save(&mut g, spec, &groups).await.unwrap();
        g.scans.clear();
        assert_eq!(g.reconcile(&groups).await.len(), MAX_REPAIRS);
        assert_eq!(state.lock().unwrap().updates.len(), MAX_REPAIRS);
        let mut expanded = groups.clone();
        expanded[0]["contexts"]
            .as_array_mut()
            .unwrap()
            .push(json!("east"));
        g.scans.clear();
        let results = g.reconcile(&expanded).await;
        assert_eq!(results.len(), contexts.len());
        assert!(
            results
                .iter()
                .all(|(ctx, _, r)| ctx != "east" && r.is_err())
        );
        assert_eq!(state.lock().unwrap().updates.len(), MAX_REPAIRS);
        g.scans.clear();
        assert_eq!(
            g.reconcile(&groups).await.len(),
            contexts.len() - MAX_REPAIRS
        );
        assert_eq!(state.lock().unwrap().updates.len(), contexts.len());
    }

    #[test]
    fn validates_exact_names_limits_and_groups() {
        for (field, invalid) in [
            ("name", json!("--all")),
            ("container", json!("*")),
            ("interval", json!(0)),
            ("cpus", json!("1e4")),
            ("memory", json!("-1")),
            ("restart", json!("--help")),
            ("group", json!("east")),
        ] {
            let mut spec = sample();
            spec[field] = invalid;
            assert!(
                serde_json::from_value::<Spec>(spec)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
        let mut spec = serde_json::from_value::<Spec>(sample()).unwrap();
        spec.environment.clear();
        spec.group = "all".into();
        let contexts: Vec<String> = (0..9).map(|i| format!("server-{i}")).collect();
        assert!(
            spec.scope(&json!([{"name":"all","contexts":contexts}]))
                .is_err()
        );
    }
}
