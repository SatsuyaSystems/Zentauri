//! Declarative local workflows. Plans and simulations cannot carry arbitrary
//! commands, network destinations, credentials or mutable target selectors.
use super::*;
use serde::Serialize;

const STUDIO: &str = "automation-studio.json";
static STUDIO_LOCK: AsyncMutex<()> = AsyncMutex::const_new(());
const BAD: &str = "Review the trigger, condition groups, target and action order.";
const CHANGED: &str = "Target unavailable, protected or changed.";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
struct Condition {
    kind: String,
    #[serde(default)]
    children: Vec<Condition>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
struct Step {
    action: String,
    timeout: u64,
    retries: u8,
    when: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
struct Plan {
    trigger: String,
    minutes: i64,
    hour: i64,
    weekday: i64,
    condition: Condition,
    steps: Vec<Step>,
}
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Memory {
    last: i64,
    empty: Option<i64>,
    latched: bool,
    started: String,
    state: String,
    restarts: u64,
    day: Option<i64>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Flow {
    key: String,
    id: String,
    name: String,
    plan: Plan,
    memory: Memory,
    state: String,
    enabled: bool,
    history: Vec<Value>,
}

fn read(app: &App) -> Result<Vec<Flow>, String> {
    Ok(access::read_json(app.root(), STUDIO)?.unwrap_or_default())
}

impl Condition {
    fn valid(&self, depth: u8, total: &mut usize) -> bool {
        *total += 1;
        if depth > 4 || *total > 24 {
            return false;
        }
        match self.kind.as_str() {
            "all" | "any" => {
                !self.children.is_empty() && self.children.iter().all(|c| c.valid(depth + 1, total))
            }
            "always" | "running" | "stopped" | "healthy" | "unhealthy" | "empty" | "occupied" => {
                self.children.is_empty()
            }
            _ => false,
        }
    }
    fn players(&self) -> bool {
        matches!(self.kind.as_str(), "empty" | "occupied")
            || self.children.iter().any(Self::players)
    }
    fn test(&self, data: &Value, path: &str, skip: bool, trace: &mut Vec<Value>) -> Option<bool> {
        let kind = self.kind.as_str();
        let result = if matches!(kind, "any" | "all") {
            // Three-valued logic keeps an unknown observation distinct from false.
            let any = kind == "any";
            let mut answer = Some(!any);
            for (i, c) in self.children.iter().enumerate() {
                let skip_child = skip || answer == Some(any);
                let child = c.test(data, &format!("{path}.{}", i + 1), skip_child, trace);
                if !skip_child && (child.is_none() || child == Some(any)) {
                    answer = child;
                }
            }
            answer
        } else if skip {
            None
        } else {
            match kind {
                "always" => Some(true),
                "running" => Some(data["state"] == "running"),
                "stopped" => Some(matches!(field(data, "state"), "exited" | "created")),
                "healthy" | "unhealthy" => data["health"].as_str().map(|h| h == kind),
                "empty" | "occupied" => data["count"]
                    .as_u64()
                    .map(|n| (n == 0) == (kind == "empty")),
                _ => None,
            }
        };
        trace.push(json!({"path":path,"kind":kind,"result":if skip{"Skipped"}else{match result{Some(true)=>"Matched",Some(false)=>"No match",None=>"Unknown"}}}));
        result
    }
}

impl Plan {
    fn valid(&self) -> bool {
        if !matches!(
            self.trigger.as_str(),
            "weekly" | "daily" | "idle" | "unhealthy" | "restart" | "started" | "exited"
        ) || !(1..=1440).contains(&self.minutes)
            || !(0..=23).contains(&self.hour)
            || !(0..=6).contains(&self.weekday)
            || !self.condition.valid(0, &mut 0)
            || !(1..=8).contains(&self.steps.len())
        {
            return false;
        }
        let mut verified = false;
        let mut terminal = false;
        for s in &self.steps {
            if !(5..=1800).contains(&s.timeout)
                || s.retries > 2
                || s.when != "success"
                    && (!matches!(s.when.as_str(), "failure" | "always") || s.action != "discord")
            {
                return false;
            }
            match s.action.as_str() {
                "checkpoint" if !terminal => verified = true,
                "stopEmpty"
                    if !terminal && self.trigger == "idle" && verified && s.retries == 0 =>
                {
                    terminal = true
                }
                "restart"
                    if !terminal
                        && matches!(self.trigger.as_str(), "daily" | "weekly" | "unhealthy")
                        && s.retries == 0 =>
                {
                    terminal = true
                }
                "health" | "discord" => (),
                _ => return false,
            }
        }
        true
    }
    fn game(&self) -> bool {
        self.trigger == "idle"
            || self.condition.players()
            || self.steps.iter().any(|s| s.action == "checkpoint")
    }
}

impl Flow {
    async fn target(&self) -> Result<Value, String> {
        if !engine::full_id(&self.id)
            || !engine::valid_name(&self.name)
            || workloads::reserved_container(&self.name)
        {
            return Err(CHANGED.into());
        }
        workloads::ensure_mutable(CTX, std::slice::from_ref(&self.id))?;
        let data = helper("player.runtime", &json!({"id":self.id})).await?;
        if data["name"] != self.name || !data["state"].is_string() {
            return Err(CHANGED.into());
        }
        Ok(data)
    }
    async fn sample(&self, app: &App) -> Result<Value, String> {
        let mut data = self.target().await?;
        if self.plan.game() {
            storage::game::player_target(CTX, &self.id).await?;
            if self.plan.trigger == "idle" || self.plan.condition.players() {
                data["count"] = json!(players::count(app, &self.id).await.ok());
            }
        }
        Ok(data)
    }
    fn evaluate(&mut self, data: &Value, t: i64) -> Value {
        let plan = &self.plan;
        let trigger = plan.trigger.as_str();
        let m = &mut self.memory;
        let day = t / 86400;
        let state = field(data, "state");
        let started = field(data, "started");
        let restarts = data["restarts"].as_u64().unwrap_or_default();
        let event = match trigger {
            "weekly" | "daily" => {
                (trigger == "daily" || (day + 4) % 7 == plan.weekday)
                    && t / 3600 % 24 == plan.hour
                    && m.day != Some(day)
            }
            "idle" => {
                let zero = data["count"] == 0 && state == "running" && !started.is_empty();
                if !zero || t - m.last > 180 || t < m.last || started != m.started {
                    m.empty = None;
                }
                if zero && m.empty.is_none() {
                    m.empty = Some(t)
                }
                m.empty.is_some_and(|s| t - s >= plan.minutes * 60)
            }
            "unhealthy" => data["health"] == "unhealthy",
            "restart" => m.last > 0 && restarts > m.restarts,
            "started" => m.last > 0 && state == "running" && started != m.started,
            "exited" => m.last > 0 && state == "exited" && m.state != "exited",
            _ => false,
        };
        let mut trace = vec![];
        let matches = plan.condition.test(data, "1", false, &mut trace) == Some(true);
        let edge = matches!(trigger, "idle" | "unhealthy");
        let fire = event && matches && (!edge || !m.latched);
        let reason = if fire {
            "Trigger matched"
        } else if trigger == "idle" && data["count"].is_null() {
            "Unknown player count"
        } else if !event {
            "Waiting for trigger"
        } else if !matches {
            "Conditions not met"
        } else {
            "Already handled"
        };
        if fire && matches!(trigger, "weekly" | "daily") {
            m.day = Some(day)
        }
        m.latched = edge && event && (m.latched || fire);
        m.last = t;
        m.state = state.into();
        m.started = started.into();
        m.restarts = restarts;
        self.state = reason.into();
        let steps:Vec<_>=plan.steps.iter().map(|s|json!({"action":s.action,"when":s.when,"result":if !fire{"Skipped"}else if s.when=="failure"{"On failure only"}else{"Would run"}})).collect();
        json!({"target":self.name,"id":self.id,"state":state,"count":data["count"],"fire":fire,"reason":reason,
            "idle":m.empty.map(|s|(t-s)/60),"trace":trace,"steps":steps})
    }
}

pub(super) async fn action(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if op == "tools.flowList" {
        return Ok(json!({"flows":read(app)?,"paused":crate::control::maintenance(app.root())}));
    }
    let _guard = STUDIO_LOCK
        .try_lock()
        .map_err(|_| "A workflow is running. Please retry shortly.")?;
    let mut flows = read(app)?;
    let key = field(a, "key");
    if op == "tools.flowRemove" {
        let i = flows
            .iter()
            .position(|f| f.key == key && a["confirm"] == f.name)
            .ok_or(BAD)?;
        flows.remove(i);
    } else {
        let plan: Plan = serde_json::from_value(a["plan"].clone()).map_err(|_| BAD)?;
        if !plan.valid() {
            return Err(BAD.into());
        }
        let mut f = Flow {
            key: Uuid::new_v4().simple().to_string(),
            id: field(a, "id").into(),
            name: field(a, "name").into(),
            plan,
            memory: Memory::default(),
            state: "Waiting for first sample".into(),
            enabled: a["enabled"] == true,
            history: vec![],
        };
        let index = flows
            .iter()
            .position(|old| old.key == key && old.id == f.id && old.name == f.name);
        if !key.is_empty() && index.is_none() {
            return Err(CHANGED.into());
        }
        let sample = f.sample(app).await?;
        if op == "tools.flowSimulate" {
            if let Some(i) = index {
                f.memory = flows[i].memory.clone()
            }
            return Ok(f.evaluate(&sample, now()));
        }
        if op != "tools.flowSave" || a["confirm"] != f.name {
            return Err("Type the current container name to save this workflow.".into());
        }
        if let Some(i) = index {
            f.key = flows[i].key.clone();
            f.history = std::mem::take(&mut flows[i].history);
            flows[i] = f;
        } else {
            if flows.len() >= 32 {
                return Err("Remove a workflow before adding another.".into());
            }
            flows.push(f);
        }
    }
    access::save_json(app.root(), STUDIO, &flows)?;
    Ok(json!({"flows":flows,"paused":crate::control::maintenance(app.root())}))
}

async fn step(app: &App, f: &Flow, s: &Step, failed: bool, verified: bool) -> Result<(), String> {
    if crate::control::maintenance(app.root()) || !allowed(app) {
        return Err("Paused by maintenance or policy.".into());
    }
    if s.action == "discord" {
        let outcome = if failed {
            "failed or skipped"
        } else {
            "completed so far"
        };
        return integrations::discord_only(
            app.root(),
            &format!(
                "Zentauri · {} · {} workflow · {outcome}",
                f.name, f.plan.trigger
            ),
        )
        .await
        .map_err(|_| "Check Discord notification settings.".into());
    }
    let current = f.target().await.map_err(|_| CHANGED)?;
    let id = &f.id;
    if s.action == "health" {
        return if current["state"] == "running" && current["health"] == "healthy" {
            Ok(())
        } else {
            Err("Health check is missing or not healthy.".into())
        };
    }
    if current["started"] != f.memory.started || current["state"] != "running" {
        return Err("The running process changed.".into());
    }
    crate::resilience::verify(CTX, &json!({"ids":[id]}))
        .await
        .map_err(|_| "Check required storage.")?;
    match s.action.as_str() {
        "checkpoint" => {
            if f.plan.trigger == "idle" && players::count(app, id).await.ok() != Some(0) {
                return Err("Player count is no longer zero or is unknown.".into());
            }
            game(app, id, "storage.gameCheckpoint")
                .await
                .map_err(|_| "Checkpoint or verification failed. Check backups and game access.")?;
        }
        "stopEmpty" if f.plan.trigger == "idle" && verified => {
            if players::count(app, id).await.ok() != Some(0)
                || f.target().await?["started"] != f.memory.started
            {
                return Err(
                    "Process changed, players joined or player count is unknown. Left running."
                        .into(),
                );
            }
            if crate::control::maintenance(app.root()) {
                return Err("Paused by maintenance.".into());
            }
            engine::action(CTX, "container.stop", &json!({"id":id}))
                .await
                .map_err(|_| "Stop was blocked or failed.")?;
        }
        "restart" if f.plan.trigger != "idle" => {
            engine::action(CTX, "container.restart", &json!({"id":id}))
                .await
                .map_err(|_| "Restart was blocked or failed.")?;
        }
        _ => return Err(BAD.into()),
    }
    Ok(())
}

fn should_run(s: &Step, failed: bool) -> bool {
    s.when == "always" || (s.when == "failure") == failed
}

async fn execute(app: &App, flows: &mut Vec<Flow>, i: usize) -> Result<(), String> {
    let f = &mut flows[i];
    f.state = "Interrupted · review target before retrying".into();
    f.history.insert(
        0,
        json!({"at":now(),"status":"In progress or interrupted","steps":[]}),
    );
    f.history.truncate(20);
    access::save_json(app.root(), STUDIO, flows)?;
    let mut failed = false;
    let mut verified = false;
    for s in flows[i].plan.steps.clone() {
        let skip = !should_run(&s, failed);
        let mut attempt = 0;
        loop {
            let at = now();
            let mut timed_out = false;
            let result = if skip {
                Ok(())
            } else {
                attempt += 1;
                match tokio::time::timeout(
                    Duration::from_secs(s.timeout),
                    step(app, &flows[i], &s, failed, verified),
                )
                .await
                {
                    Ok(r) => r,
                    Err(_) => {
                        timed_out = true;
                        Err("Timed out. Review Docker state before retrying.".into())
                    }
                }
            };
            let retry = result.is_err() && !timed_out && attempt <= s.retries;
            if !skip && s.action == "checkpoint" && result.is_ok() {
                verified = true
            }
            let status = if skip {
                "Skipped"
            } else if retry {
                "Retrying"
            } else if result.is_err() {
                "Failed"
            } else {
                "Complete"
            };
            let item = json!({"at":at,"elapsed":now()-at,"action":s.action,"attempt":attempt,"timeout":s.timeout,"status":status,"reason":result.as_ref().err()});
            flows[i].history[0]["steps"]
                .as_array_mut()
                .ok_or(BAD)?
                .push(item);
            access::save_json(app.root(), STUDIO, flows)?;
            if !retry {
                failed |= result.is_err();
                break;
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
    let f = &mut flows[i];
    f.state = if failed {
        "Failed · review execution history"
    } else {
        "Completed"
    }
    .into();
    f.history[0]["status"] = json!(f.state);
    app.log(
        "Automation Studio",
        "tools.workflow",
        CTX,
        &f.name,
        !failed,
        "scheduler",
    )
    .await;
    access::save_json(app.root(), STUDIO, flows)
}

pub(super) async fn tick(app: &App) {
    let Ok(_lock) = STUDIO_LOCK.try_lock() else {
        return;
    };
    let Ok(mut flows) = read(app) else { return };
    for i in 0..flows.len() {
        if crate::control::maintenance(app.root()) {
            break;
        }
        let f = &mut flows[i];
        if !f.enabled || !f.plan.valid() || now() - f.memory.last < 50 {
            continue;
        }
        let fire = if let Ok(sample) = f.sample(app).await {
            f.evaluate(&sample, now())["fire"] == true
        } else {
            f.state = CHANGED.into();
            f.memory.empty = None;
            false
        };
        let res = if fire {
            execute(app, &mut flows, i).await
        } else {
            access::save_json(app.root(), STUDIO, &flows)
        };
        if res.is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Flow {
        let plan=serde_json::from_value(json!({"trigger":"idle","minutes":30,"hour":1,"weekday":0,
            "condition":{"kind":"all","children":[{"kind":"running"},{"kind":"any","children":[{"kind":"empty"},{"kind":"healthy"}]}]},
            "steps":[{"action":"checkpoint","when":"success","timeout":120,"retries":1},
                {"action":"stopEmpty","when":"success","timeout":30,"retries":0},{"action":"discord","when":"always","timeout":15,"retries":0}]})).unwrap();
        Flow {
            key: String::new(),
            plan,
            id: "a".repeat(64),
            name: "game".into(),
            history: vec![],
            memory: Memory::default(),
            enabled: true,
            state: String::new(),
        }
    }
    #[test]
    fn idle_requires_continuous_zero_and_same_process() {
        let mut f = fixture();
        assert!(f.plan.valid());
        let mut d = json!({"started":"a","state":"running","count":0});
        for t in (0..1800).step_by(60) {
            assert_eq!(f.evaluate(&d, t)["fire"], false)
        }
        d["count"] = Value::Null;
        assert_eq!(f.evaluate(&d, 1800)["fire"], false);
        d["count"] = json!(0);
        for t in (1860..3660).step_by(60) {
            assert_eq!(f.evaluate(&d, t)["fire"], false)
        }
        let report = f.evaluate(&d, 3660);
        assert_eq!(report["fire"], true);
        assert_eq!(report["trace"][2]["result"], "Skipped");
        assert_eq!(f.evaluate(&d, 3720)["fire"], false);
        d["started"] = json!("b");
        assert_eq!(f.evaluate(&d, 3780)["idle"], 0);
        assert_eq!(f.evaluate(&d, 4200)["idle"], 0);
    }
    #[test]
    fn failures_can_only_notify_and_templates_are_closed() {
        let mut p = fixture().plan;
        assert!(!should_run(&p.steps[1], true));
        assert!(should_run(&p.steps[2], true));
        p.steps[1].when = "always".into();
        assert!(!p.valid());
        p.steps[1].when = "success".into();
        p.steps.swap(0, 1);
        assert!(!p.valid());
        p.steps[0].action = "shell".into();
        assert!(!p.valid());
        p.steps.truncate(1);
        p.steps[0].action = "restart".into();
        p.trigger = "started".into();
        assert!(!p.valid());
        let mut v = json!(p);
        v["webhook"] = json!("rejected");
        assert!(serde_json::from_value::<Plan>(v).is_err());
    }
    #[test]
    fn weekly_and_observed_events() {
        let mut f = fixture();
        f.plan.trigger = "weekly".into();
        f.plan.weekday = 4;
        let mut data = json!({"state":"running","count":0,"started":"p"});
        assert_eq!(f.evaluate(&data, 3600)["fire"], true);
        assert_eq!(f.evaluate(&data, 3660)["fire"], false);
        f.plan.trigger = "started".into();
        assert_eq!(f.evaluate(&data, 3720)["fire"], false);
        data["started"] = json!("next");
        assert_eq!(f.evaluate(&data, 3780)["fire"], true);
    }
}
