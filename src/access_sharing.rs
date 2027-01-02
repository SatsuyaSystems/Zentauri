//! A share is a grant on an inventory identity, never an ambient permission to
//! operate on a future object with the same name.
use super::*;
use crate::{App, Request, engine, field, local, storage, workloads};

#[derive(Clone, Copy, PartialOrd, Ord, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Level {
    View,
    Operate,
    Owner,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Target {
    kind: String,
    name: String,
    #[serde(default)]
    ids: BTreeSet<String>,
    #[serde(default)]
    created: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Share {
    #[serde(default)]
    expires: i64,
    target: Target,
    users: BTreeMap<String, Level>,
    teams: BTreeMap<String, Level>,
    version: String,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Space {
    #[serde(default)]
    limited: BTreeSet<String>,
    #[serde(default)]
    shares: Vec<Share>,
}

const INVALID: &str =
    "Invalid resource grant. Review names, user and team membership, then refresh.";
const STALE: &str =
    "The resource or its permissions changed. Refresh and review the current identity.";
const DENIED: &str = "Resource access is unavailable.";

fn array<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}

impl Target {
    fn valid(&self) -> bool {
        engine::valid_name(&self.name)
            && self.ids.iter().all(|id| engine::full_id(id))
            && match self.kind.as_str() {
                "volume" => self.ids.is_empty() && self.created > 0,
                "network" | "container" => self.ids.len() == 1 && self.created == 0,
                "stack" => !self.ids.is_empty() && self.ids.len() <= 512 && self.created == 0,
                _ => false,
            }
    }

    fn live(data: &Value, kind: &str, name: &str) -> Option<Self> {
        let mut target = Self {
            kind: kind.into(),
            name: name.into(),
            ids: BTreeSet::new(),
            created: 0,
        };
        match kind {
            "container" | "stack" => {
                let key = if kind == "stack" { "stack" } else { "name" };
                for c in array(data, "containers").iter().filter(|c| c[key] == name) {
                    if c["protected"] == true
                        || c["oneOff"] == true
                        || !field(c, "swarmService").is_empty()
                    {
                        return None;
                    }
                    target.ids.insert(field(c, "id").into());
                }
            }
            "volume" => {
                let volume = array(data, "volumes").iter().find(|v| {
                    v["name"] == name && v["driver"] == "local" && v["protected"] != true
                })?;
                target.created = volume["created"].as_i64()?;
            }
            "network" => {
                let network = array(data, "networks").iter().find(|v| {
                    v["name"] == name
                        && v["driver"] == "bridge"
                        && !matches!(name, "bridge" | "host" | "none")
                })?;
                target.ids.insert(field(network, "id").to_owned());
            }
            _ => return None,
        }
        target.valid().then_some(target)
    }
    fn current(&self, data: &Value) -> bool {
        Self::live(data, &self.kind, &self.name).as_ref() == Some(self)
    }
    fn same(&self, other: &Self) -> bool {
        self.kind == other.kind && self.name == other.name
    }
}

impl Directory {
    pub(super) fn validate_spaces(
        &self,
        users: &BTreeSet<&String>,
        teams: &BTreeSet<&String>,
    ) -> Result<(), String> {
        if self.spaces.len() > 128 {
            return Err(INVALID.into());
        }
        for (ctx, s) in &self.spaces {
            let mut keys = BTreeSet::new();
            if !valid_context(ctx)
                || s.shares.len() > 2048
                || !s.limited.iter().all(|name| users.contains(name))
            {
                return Err(INVALID.into());
            }
            for r in &s.shares {
                if !r.target.valid()
                    || Uuid::parse_str(&r.version).is_err()
                    || !keys.insert((&r.target.kind, &r.target.name))
                    || !r.users.keys().all(|n| users.contains(n))
                    || !r.teams.keys().all(|n| teams.contains(n))
                    || r.users.len() + r.teams.len() > 1024
                {
                    return Err(INVALID.into());
                }
            }
        }
        Ok(())
    }
    pub(super) fn remove_shared_principal(&mut self, name: &str, team: bool) {
        for s in self.spaces.values_mut() {
            if !team {
                s.limited.remove(name);
            }
            for grant in &mut s.shares {
                let map = if team {
                    &mut grant.teams
                } else {
                    &mut grant.users
                };
                if map.remove(name).is_some() {
                    grant.version = Uuid::new_v4().to_string()
                }
            }
        }
    }
    pub(super) fn apply_shares(&self, user: &mut Value, username: &str) {
        if user["admin"] == true {
            return;
        }
        let team_names = self.memberships(username);
        for (context, space) in &self.spaces {
            // Legacy ID restrictions are always an independent hard cap.
            if self
                .restrictions
                .iter()
                .any(|r| r.user == username && r.context == *context)
            {
                continue;
            }
            let mut grants = Vec::new();
            let mut highest = Level::View;
            for r in &space.shares {
                if r.expires != 0 && r.expires <= Timestamp::now().as_second() {
                    continue;
                }
                let Some(level) = r
                    .users
                    .get(username)
                    .into_iter()
                    .chain(team_names.iter().filter_map(|t| r.teams.get(*t)))
                    .copied()
                    .max()
                else {
                    continue;
                };
                highest = highest.max(level);
                grants.push(json!({"target":r.target,"level":level,"version":r.version}));
            }
            let limited = space.limited.contains(username) || !user["grants"][context].is_string();
            if grants.is_empty() && !space.limited.contains(username) {
                continue;
            }
            if limited {
                user["grants"][context] = json!(if grants.is_empty() {
                    "viewer"
                } else if highest == Level::View {
                    "helpdesk"
                } else {
                    "operator"
                });
            }
            user["resources"][context] = json!({"limited":limited,"grants":grants});
        }
    }
}

impl Access {
    fn change_share(&mut self, context: &str, op: &str, args: &Value) -> Result<Value, String> {
        if !valid_context(context) {
            return Err(INVALID.into());
        }
        let mut next = self.directory.clone();
        let space = next.spaces.entry(context.into()).or_default();
        match op {
            "resource.list" => return Ok(json!(space)),
            "resource.limit" => {
                let name = field(args, "name");
                if !next
                    .users
                    .iter()
                    .any(|u| u.profile.name == name && !u.profile.admin)
                {
                    return Err(INVALID.into());
                }
                match args["limited"].as_bool().ok_or(INVALID)? {
                    true => {
                        space.limited.insert(name.into());
                    }
                    false => {
                        space.limited.remove(name);
                    }
                }
            }
            "resource.save" | "resource.remove" => {
                let target: Target =
                    serde_json::from_value(args["target"].clone()).map_err(|_| INVALID)?;
                if target.name != field(args, "name") || !target.valid() {
                    return Err(INVALID.into());
                }
                let old = space.shares.iter().find(|s| s.target.same(&target));
                if args["version"].as_str() != Some(old.map_or("", |s| &s.version)) {
                    return Err(STALE.into());
                }
                if op == "resource.remove" && !old.is_some_and(|s| s.target == target) {
                    return Err(STALE.into());
                }
                space.shares.retain(|s| !s.target.same(&target));
                if op == "resource.save" {
                    let users: BTreeMap<String, Level> =
                        serde_json::from_value(args["users"].clone()).map_err(|_| INVALID)?;
                    let teams: BTreeMap<String, Level> =
                        serde_json::from_value(args["teams"].clone()).map_err(|_| INVALID)?;
                    if users.is_empty() && teams.is_empty() {
                        return Err("Select users or teams.".into());
                    }
                    let expires = args
                        .get("expires")
                        .map_or(Some(0), |e| e.as_i64())
                        .ok_or(INVALID)?;
                    if expires != 0
                        && (expires <= Timestamp::now().as_second() || expires > 253402300799)
                    {
                        return Err("Use a future expiration.".into());
                    }
                    space.shares.push(Share {
                        expires,
                        target,
                        users,
                        teams,
                        version: Uuid::new_v4().to_string(),
                    })
                }
            }
            _ => return Err(INVALID.into()),
        }
        let result = json!(space);
        self.commit(next)?;
        Ok(result)
    }

    fn replace_grant_ids(
        &mut self,
        ctx: &str,
        version: &str,
        next_target: Target,
    ) -> Result<(), String> {
        let mut next = self.directory.clone();
        let record = next
            .spaces
            .get_mut(ctx)
            .and_then(|space| {
                space
                    .shares
                    .iter_mut()
                    .find(|s| s.target.same(&next_target) && s.version == version)
            })
            .ok_or(STALE)?;
        record.target = next_target;
        record.version = Uuid::new_v4().to_string();
        self.commit(next)
    }
}

fn grants<'a>(user: &'a Value, context: &str) -> &'a [Value] {
    array(&user["resources"][context], "grants")
}
fn is_owner(g: &Value) -> bool {
    g["level"] == "owner"
}
fn contains(g: &Value, id: &Value) -> bool {
    matches!(field(&g["target"], "kind"), "container" | "stack")
        && array(&g["target"], "ids").contains(id)
}

pub(crate) fn authorization(user: &Value, r: &Request, git_only: bool) -> Option<bool> {
    let context = &r.context;
    let op = r.op.as_str();
    if matches!(
        op,
        "resource.list" | "resource.limit" | "resource.save" | "resource.remove"
    ) {
        return Some(user["admin"] == true);
    }
    if op.starts_with("shared.") {
        return Some(
            !git_only
                && matches!(
                    op,
                    "shared.sync"
                        | "shared.backup"
                        | "shared.update"
                        | "shared.connect"
                        | "shared.disconnect"
                )
                && grants(user, context).iter().any(is_owner),
        );
    }
    let limited = user["resources"][context]["limited"] == true;
    let id = &r.args["id"];
    let role = grants(user, context);
    let permitted = match op {
        "token.issue" | "token.list" | "token.revoke" => user["provider"].is_null(),
        "snapshot" | "fleet.summary" => true,
        "container.logs" | "container.inspect" | "container.stats" => {
            role.iter().any(|g| contains(g, id))
        }
        "container.start" | "container.stop" | "container.pause" | "container.unpause"
        | "container.restart" => role.iter().any(|g| contains(g, id) && g["level"] != "view"),
        "stack.start" | "stack.stop" | "stack.restart" => role.iter().any(|g| {
            g["level"] != "view"
                && g["target"]["kind"] == "stack"
                && g["target"]["name"] == r.args["name"]
                && !array(&r.args, "ids").is_empty()
                && array(&r.args, "ids").iter().all(|id| contains(g, id))
        }),
        _ => false,
    };
    if limited || permitted && (op.starts_with("container.") || op.starts_with("stack.")) {
        Some(permitted)
    } else {
        None
    }
}

pub(crate) fn filter(user: &Value, ctx: &str, data: &mut Value) {
    let role = grants(user, ctx);
    if user["resources"][ctx]["limited"] != true {
        return;
    }
    data["deploymentBusy"] = json!(false);
    data["imageChecks"] = json!({});
    data["hiddenIds"] = json!([]);
    for key in [
        "images",
        "registries",
        "deployments",
        "events",
        "dockerEvents",
        "history",
        "warnings",
    ] {
        data[key] = json!([]);
    }
    if let Some(items) = data["containers"].as_array_mut() {
        items.retain(|c| role.iter().any(|g| contains(g, &c["id"])));
    }
    if let Some(items) = data["networks"].as_array_mut() {
        items.retain(|n| {
            role.iter().any(|g| {
                g["target"]["kind"] == "network" && array(&g["target"], "ids").contains(&n["id"])
            })
        });
    }
    if let Some(items) = data["volumes"].as_array_mut() {
        items.retain(|v| {
            role.iter().any(|g| {
                g["target"]["kind"] == "volume"
                    && g["target"]["name"] == v["name"]
                    && g["target"]["created"] == v["created"]
            })
        });
        for v in items {
            v["mountpoint"] = Value::Null;
        }
    }
}

impl App {
    pub(crate) async fn shared_action(
        &self,
        user: &Value,
        request: &Request,
    ) -> Result<Value, String> {
        let Request { context, op, args } = request;
        if op.starts_with("resource.") {
            if op == "resource.save" {
                let target: Target =
                    serde_json::from_value(args["target"].clone()).map_err(|_| INVALID)?;
                if !target.current(&engine::snapshot(context).await?) {
                    return Err(STALE.into());
                }
            }
            let (context, op, args) = (context.clone(), op.clone(), args.clone());
            return self
                .access(move |a| a.change_share(&context, &op, &args))
                .await;
        }
        let role = grants(user, context);
        let version = field(args, "version");
        let g = role
            .iter()
            .find(|g| is_owner(g) && g["version"] == version)
            .ok_or(DENIED)?;
        let target: Target = serde_json::from_value(g["target"].clone()).map_err(|_| DENIED)?;
        if args["name"] != target.name || args["confirm"] != target.name {
            return Err("Confirm the resource name.".into());
        }
        let data = engine::snapshot(context).await?;
        if !target.current(&data) {
            return Err(STALE.into());
        }
        match (op.as_str(), target.kind.as_str()) {
            ("shared.sync", "stack") => {
                let mut deploy = self.deploy.lock().await;
                let result = deploy
                    .delegated_sync(
                        context,
                        &target.name,
                        &json!(target.ids),
                        &args["overrides"],
                    )
                    .await?;
                let data = engine::snapshot(context)
                    .await
                    .map_err(|_| "Deployment applied. Ask an administrator to verify access.")?;
                let next = Target::live(&data, "stack", &target.name)
                    .ok_or("Deployment applied. Ask an administrator to verify access.")?;
                let (context, version) = (context.clone(), version.to_owned());
                self.access(move |a| a.replace_grant_ids(&context, &version, next))
                    .await
                    .map_err(|_| "Deployment applied. Ask an administrator to verify access.")?;
                Ok(result)
            }
            ("shared.backup", "volume") if !crate::flag("ZENTAURI_RESTRICT_COMPOSE")? => {
                storage::action(
                    context,
                    "storage.backup",
                    &json!({"name":target.name}),
                    self.root(),
                )
                .await?;
                Ok(json!({}))
            }
            ("shared.update", "container") if self.unrestricted() => {
                let id = target.ids.first().ok_or(STALE)?;
                if engine::mutable_ids(context, &[id]).await? != [id.as_str()] {
                    return Err(STALE.into());
                }
                let current =
                    workloads::action(context, "workload.inspect", &json!({"id":id}), self.root())
                        .await?;
                let spec = &args["overrides"];
                let fields = spec.as_object().ok_or(INVALID)?;
                if fields.is_empty()
                    || fields
                        .keys()
                        .any(|k| !matches!(k.as_str(), "cpus" | "memory" | "restart"))
                {
                    return Err(INVALID.into());
                }
                workloads::action(context,"workload.live",&json!({"id":id,"name":target.name,"confirm":target.name,"proof":current["proof"],"spec":spec}),self.root()).await
            }
            ("shared.connect" | "shared.disconnect", "network") if self.unrestricted() => {
                let own = role
                    .iter()
                    .find(|g| {
                        is_owner(g)
                            && g["target"]["kind"] == "container"
                            && contains(g, &args["id"])
                    })
                    .ok_or(DENIED)?;
                let c: Target = serde_json::from_value(own["target"].clone()).map_err(|_| STALE)?;
                if !c.current(&data)
                    || !array(&data, "containers").iter().any(|v| {
                        v["id"] == args["id"] && v["stack"] == "" && v["state"] == "running"
                    })
                {
                    return Err(STALE.into());
                }
                local::action(
                    context,
                    if op == "shared.connect" {
                        "local.connect"
                    } else {
                        "local.disconnect"
                    },
                    &json!({"name":target.name,"network":target.ids.first(),"id":args["id"]}),
                    self.root(),
                )
                .await
            }
            _ => Err(DENIED.into()),
        }
    }
}

#[cfg(test)]
mod expiry_tests {
    use super::*;
    #[test]
    fn expired_resource_grant_stops_authorizing_on_the_next_request() {
        let mut directory = Directory::default();
        let now = Timestamp::now().as_second();
        let mut grant:Share=serde_json::from_value(json!({"target":{"kind":"container","name":"specimen","ids":["a".repeat(64)]},"version":"one","teams":{},"users":{"guest":"operate"}})).unwrap();
        assert_eq!(grant.expires, 0);
        for (expiry, active) in [(0, true), (now + 120, true), (now - 1, false)] {
            grant.expires = expiry;
            directory.spaces.insert(
                "default".into(),
                Space {
                    shares: vec![grant.clone()],
                    ..Default::default()
                },
            );
            let mut profile = json!({"name":"guest","admin":false,"grants":{}});
            directory.apply_shares(&mut profile, "guest");
            assert_eq!(profile["grants"]["default"] == "operator", active);
            assert_eq!(grants(&profile, "default").len(), usize::from(active));
        }
    }
}
