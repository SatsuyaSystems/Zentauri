//! Local adoption of existing Docker resources. Enrollment never changes Docker
//! labels, containers, Compose files or deployment ownership.
use crate::{access, engine};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, String>;
const FILE: &str = "enrollment.json";
const INVALID: &str = "Invalid enrollment.json. Check the records and private file permissions.";
const STALE: &str = "The selected containers changed. Refresh the environment and try again.";
const PROTECTED: &str = "Protected containers cannot be enrolled.";
const MAX_RECORDS: usize = 8192;
const MAX_IDS: usize = 65_536;
const MAX_BYTES: u64 = 16 * 1024 * 1024;

fn identifier(s: &str) -> bool {
    s.len() <= 255
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn full_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn valid_ids(ids: &[String]) -> bool {
    !ids.is_empty()
        && ids.len() <= MAX_IDS
        && ids.iter().all(|id| full_id(id))
        && ids.windows(2).all(|pair| pair[0] < pair[1])
}

// Sorted full IDs allow exact membership comparisons and duplicate detection
// both on disk and in requests. Individual and project scopes are independent.
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Scope {
    containers: Vec<String>,
    stacks: BTreeMap<String, Vec<String>>,
}

impl Scope {
    fn empty(&self) -> bool {
        self.containers.is_empty() && self.stacks.is_empty()
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Records {
    contexts: BTreeMap<String, Scope>,
}

impl Records {
    fn validate(&self) -> Result<()> {
        let mut records = 0;
        let mut ids = 0;
        for (context, scope) in &self.contexts {
            if !identifier(context)
                || scope.empty()
                || (!scope.containers.is_empty() && !valid_ids(&scope.containers))
            {
                return Err(INVALID.into());
            }
            records += scope.containers.len() + scope.stacks.len();
            ids += scope.containers.len();
            for (name, members) in &scope.stacks {
                if !identifier(name) || !valid_ids(members) {
                    return Err(INVALID.into());
                }
                ids += members.len();
            }
            if records > MAX_RECORDS || ids > MAX_IDS {
                return Err("Enrollment capacity reached. Remove unused enrollments first.".into());
            }
        }
        Ok(())
    }

    fn load(path: &Path) -> Result<Self> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) if meta.is_file() && meta.len() <= MAX_BYTES => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            _ => return Err(INVALID.into()),
        };
        let file = fs::File::open(path).map_err(|_| INVALID)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let opened = file.metadata().map_err(|_| INVALID)?;
            if opened.mode() & 0o077 != 0
                || opened.nlink() != 1
                || opened.dev() != meta.dev()
                || opened.ino() != meta.ino()
            {
                return Err(INVALID.into());
            }
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(INVALID.into());
        }
        let records: Self = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        records.validate()?;
        Ok(records)
    }
}

enum Target {
    Container(String),
    Stack(String, Vec<String>),
}

struct Request {
    add: bool,
    target: Target,
    previous: Option<Vec<String>>,
}

impl Request {
    fn parse(context: &str, op: &str, args: &Value) -> Result<Self> {
        if !identifier(context) {
            return Err("Invalid Docker context.".into());
        }
        let add = match op {
            "enrollment.addContainer" | "enrollment.addStack" => true,
            "enrollment.removeContainer" | "enrollment.removeStack" => false,
            _ => return Err("Unknown enrollment operation.".into()),
        };
        let keys = args.as_object().ok_or(STALE)?.len();
        let previous = if let Some(value) = args.get("previousIds") {
            if op != "enrollment.addStack" {
                return Err(STALE.into());
            }
            let ids: Vec<String> = serde_json::from_value(value.clone()).map_err(|_| STALE)?;
            if !valid_ids(&ids) {
                return Err(STALE.into());
            }
            Some(ids)
        } else {
            None
        };
        let target = if op.ends_with("Container") {
            let id = args["id"]
                .as_str()
                .filter(|id| keys == 1 && full_id(id))
                .ok_or(STALE)?;
            Target::Container(id.to_owned())
        } else {
            let name = engine::name(args, "name")?;
            let values = args["ids"]
                .as_array()
                .filter(|ids| keys == 2 + usize::from(previous.is_some()) && ids.len() <= MAX_IDS)
                .ok_or(STALE)?;
            let mut ids = values
                .iter()
                .map(|id| {
                    id.as_str()
                        .filter(|v| full_id(v))
                        .map(str::to_owned)
                        .ok_or(STALE)
                })
                .collect::<std::result::Result<Vec<_>, _>>()?;
            ids.sort_unstable();
            if !valid_ids(&ids) {
                return Err(STALE.into());
            }
            Target::Stack(name.to_owned(), ids)
        };
        Ok(Self {
            add,
            target,
            previous,
        })
    }

    // Removing an explicit container record never depends on the container
    // still existing. A project name, however, can refer to a replacement.
    fn needs_inventory(&self) -> bool {
        self.add || matches!(self.target, Target::Stack(..))
    }

    fn verify(&self, inventory: &Value) -> Result<()> {
        if !self.needs_inventory() {
            return Ok(());
        }
        let containers = inventory["containers"].as_array().ok_or(STALE)?;
        let mut live = vec![];
        for item in containers {
            let selected = match &self.target {
                Target::Container(id) => item["id"] == *id,
                Target::Stack(name, _) => item["stack"] == *name,
            };
            if selected {
                if self.add && item["protected"] != false {
                    return Err(PROTECTED.into());
                }
                live.push(item["id"].as_str().ok_or(STALE)?);
            }
        }
        // Include stopped containers and Compose one-off jobs in the proof.
        live.sort_unstable();
        match &self.target {
            Target::Container(id) if live == [id.as_str()] => Ok(()),
            Target::Stack(_, ids) if &live == ids => Ok(()),
            _ => Err(STALE.into()),
        }
    }
}

pub struct Enrollment {
    dir: PathBuf,
    records: Records,
}

impl Enrollment {
    pub fn open(dir: &Path) -> Result<Self> {
        Ok(Self {
            dir: dir.to_owned(),
            records: Records::load(&dir.join(FILE))?,
        })
    }

    pub(crate) fn forget_service(&mut self, context: &str, id: &str, stack: &str) -> Result<()> {
        let mut next = self.records.clone();
        let Some(scope) = next.contexts.get_mut(context) else {
            return Ok(());
        };
        scope.containers.retain(|v| v != id);
        if scope
            .stacks
            .get(stack)
            .is_some_and(|ids| ids.iter().any(|v| v == id))
        {
            scope.stacks.remove(stack);
        }
        if scope.empty() {
            next.contexts.remove(context);
        }
        next.validate()?;
        access::save_json(&self.dir, FILE, &next)?;
        self.records = next;
        Ok(())
    }

    pub fn annotate(&self, context: &str, data: &mut Value, show_previous: bool) {
        let Some(rows) = data.get_mut("containers").and_then(Value::as_array_mut) else {
            return;
        };
        let scope = self.records.contexts.get(context);
        let mut active = HashSet::new();
        if let Some(scope) = scope {
            for row in rows.iter() {
                if let Some(name) = row["stack"].as_str()
                    && let Some((project, original)) = scope.stacks.get_key_value(name)
                    && let Some(id) = row["id"].as_str()
                    && original.binary_search_by(|s| s.as_str().cmp(id)).is_ok()
                {
                    active.insert(project.as_str());
                }
            }
        }
        let mut shown = HashSet::new();
        for row in rows.iter_mut().filter(|row| row.is_object()) {
            let id = row["id"].as_str().unwrap_or_default();
            let explicit = scope.is_some_and(|s| {
                s.containers
                    .binary_search_by(|x| x.as_str().cmp(id))
                    .is_ok()
            });
            let project = row["stack"]
                .as_str()
                .is_some_and(|name| active.contains(name));
            row["enrolled"] = json!(explicit);
            row["stackEnrolled"] = json!(project);
            if show_previous
                && !project
                && let Some(name) = row["stack"].as_str()
                && let Some((key, old)) = scope.and_then(|s| s.stacks.get_key_value(name))
                && shown.insert(key.as_str())
            {
                row["previousStackIds"] = json!(old);
            }
        }
    }

    pub async fn action(&mut self, context: &str, op: &str, args: &Value) -> Result<Value> {
        let request = Request::parse(context, op, args)?;
        let inventory = if request.needs_inventory() {
            engine::snapshot(context).await?
        } else {
            Value::Null
        };
        self.commit(context, request, &inventory)?;
        Ok(json!({}))
    }

    fn commit(&mut self, context: &str, request: Request, inventory: &Value) -> Result<()> {
        request.verify(inventory)?;
        let mut next = self.records.clone();
        let scope = next.contexts.entry(context.to_owned()).or_default();
        match request.target {
            Target::Container(id) => match (request.add, scope.containers.binary_search(&id)) {
                (true, Ok(_)) => return Ok(()),
                (true, Err(i)) => scope.containers.insert(i, id),
                (false, Ok(i)) => {
                    scope.containers.remove(i);
                }
                (false, Err(_)) => {
                    return Err("This container is not individually enrolled.".into());
                }
            },
            Target::Stack(name, members) => {
                let active = scope.stacks.get(&name).is_some_and(|original| {
                    members.iter().any(|id| original.binary_search(id).is_ok())
                });
                match (request.add, active) {
                    // A replay must not silently expand the original anchor set.
                    (true, true) => return Ok(()),
                    (true, false) => {
                        if scope.stacks.get(&name) != request.previous.as_ref() {
                            return Err("The tracked project was replaced. Review the old and new Docker IDs before tracking the replacement.".into());
                        }
                        scope.stacks.insert(name, members);
                    }
                    (false, true) => {
                        scope.stacks.remove(&name);
                    }
                    (false, false) => return Err("This project is not enrolled.".into()),
                }
            }
        }
        if scope.empty() {
            next.contexts.remove(context);
        }
        next.validate()?;
        access::save_json(&self.dir, FILE, &next)?;
        self.records = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn snapshot(ids: &[&str]) -> Value {
        let containers: Vec<_> = ids.iter().enumerate().map(|(i,id)| {
            json!({"id": id, "name":"same-name", "stack":"web", "oneOff":i == 1, "protected":false,
                   "image":"private-data", "state":"exited"})
        }).collect();
        json!({"containers":containers})
    }

    fn perform(store: &mut Enrollment, op: &str, args: Value, data: &Value) -> Result<()> {
        store.commit("local", Request::parse("local", op, &args)?, data)
    }

    fn flags(store: &Enrollment, context: &str, data: &Value) -> Vec<(bool, bool)> {
        let mut annotated = data.clone();
        store.annotate(context, &mut annotated, false);
        annotated["containers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                (
                    row["enrolled"].as_bool().unwrap(),
                    row["stackEnrolled"].as_bool().unwrap(),
                )
            })
            .collect()
    }

    #[test]
    fn exact_individual_and_project_memberships_are_independent_and_private() {
        let dir = tempdir().unwrap();
        let mut store = Enrollment::open(dir.path()).unwrap();
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        let data = snapshot(&[&a, &b]);
        let single = json!({"id":a});
        let stack = json!({"name":"web","ids":[b,a]});
        assert!(!dir.path().join(FILE).exists());
        perform(&mut store, "enrollment.addContainer", single.clone(), &data).unwrap();
        perform(&mut store, "enrollment.addStack", stack.clone(), &data).unwrap();
        let raw = fs::read_to_string(dir.path().join(FILE)).unwrap();
        assert!(!raw.contains("private-data") && !raw.contains("same-name"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(
                fs::metadata(dir.path().join(FILE)).unwrap().mode() & 0o077,
                0
            );
        }
        let mut store = Enrollment::open(dir.path()).unwrap();
        assert_eq!(flags(&store, "local", &data), [(true, true), (false, true)]);
        assert_eq!(
            flags(&store, "remote", &data),
            [(false, false), (false, false)]
        );
        perform(&mut store, "enrollment.removeStack", stack, &data).unwrap();
        assert_eq!(
            flags(&store, "local", &data),
            [(true, false), (false, false)]
        );
        perform(
            &mut store,
            "enrollment.removeContainer",
            single,
            &Value::Null,
        )
        .unwrap();
        assert!(
            Enrollment::open(dir.path())
                .unwrap()
                .records
                .contexts
                .is_empty()
        );
    }

    #[test]
    fn original_members_anchor_new_replicas_until_complete_replacement() {
        let dir = tempdir().unwrap();
        let mut store = Enrollment::open(dir.path()).unwrap();
        let (a, b, c) = ("a".repeat(64), "b".repeat(64), "c".repeat(64));
        let mut initial = snapshot(&[&a]);
        initial["containers"][0]["stack"] = json!("web");
        perform(
            &mut store,
            "enrollment.addStack",
            json!({"name":"web","ids":[a]}),
            &initial,
        )
        .unwrap();
        let expanded = snapshot(&[&b, &a]);
        assert_eq!(
            flags(&store, "local", &expanded),
            [(false, true), (false, true)]
        );
        perform(
            &mut store,
            "enrollment.addStack",
            json!({"name":"web","ids":[a,b]}),
            &expanded,
        )
        .unwrap();
        let replaced = snapshot(&[&b, &c]);
        assert_eq!(
            flags(&store, "local", &replaced),
            [(false, false), (false, false)]
        );
        let mut other_project = expanded.clone();
        other_project["containers"][1]["stack"] = json!("web-old");
        assert_eq!(
            flags(&store, "local", &other_project),
            [(false, false), (false, false)]
        );
        let update = json!({"name":"web","ids":[b,c]});
        assert!(
            perform(
                &mut store,
                "enrollment.removeStack",
                update.clone(),
                &replaced
            )
            .is_err()
        );
        assert!(perform(&mut store, "enrollment.addStack", update.clone(), &replaced).is_err());
        let mut annotated = replaced.clone();
        store.annotate("local", &mut annotated, false);
        assert!(annotated["containers"][0].get("previousStackIds").is_none());
        store.annotate("local", &mut annotated, true);
        assert_eq!(annotated["containers"][0]["previousStackIds"], json!([a]));
        assert!(annotated["containers"][1].get("previousStackIds").is_none());
        let mut update = update;
        update["previousIds"] = json!([a]);
        perform(&mut store, "enrollment.addStack", update, &replaced).unwrap();
        let store = Enrollment::open(dir.path()).unwrap();
        assert_eq!(
            flags(&store, "local", &replaced),
            [(false, true), (false, true)]
        );
        assert_eq!(flags(&store, "local", &initial), [(false, false)]);
    }

    #[test]
    fn stale_missing_protected_or_duplicate_targets_cannot_be_added() {
        let dir = tempdir().unwrap();
        let mut store = Enrollment::open(dir.path()).unwrap();
        let (a, b, c) = ("1".repeat(64), "2".repeat(64), "3".repeat(64));
        let mut data = snapshot(&[&a, &b]);
        for args in [
            json!({"name":"web","ids":[]}),
            json!({"name":"web","ids":[a]}),
            json!({"name":"web","ids":[a,a]}),
            json!({"name":"web","ids":[a,c]}),
            json!({"name":"web-old","ids":[a,b]}),
            json!({"name":"web","ids":[a,b],"yaml":"unexpected"}),
            json!({"name":"../web","ids":[a,b]}),
        ] {
            assert!(perform(&mut store, "enrollment.addStack", args, &data).is_err());
        }
        for args in [
            json!({"id":"same-name"}),
            json!({"id":"abc123"}),
            json!({"id":c}),
        ] {
            assert!(perform(&mut store, "enrollment.addContainer", args, &data).is_err());
        }
        data["containers"][1]["protected"] = json!(true);
        assert_eq!(
            perform(
                &mut store,
                "enrollment.addContainer",
                json!({"id":b}),
                &data
            )
            .unwrap_err(),
            PROTECTED
        );
        assert_eq!(
            perform(
                &mut store,
                "enrollment.addStack",
                json!({"name":"web","ids":[b,a]}),
                &data
            )
            .unwrap_err(),
            PROTECTED
        );
        assert!(!dir.path().join(FILE).exists());
    }

    #[test]
    fn invalid_or_unwritable_state_fails_closed() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(FILE);
        let mut store = Enrollment::open(dir.path()).unwrap();
        for malformed in [
            json!({}),
            json!({"contexts":{"local":{"containers":["partial"],"stacks":{}}}}),
            json!({"contexts":{"local":{"containers":[],"stacks":{"web":[]}}}}),
            json!({"contexts":{"local":{"containers":["1".repeat(64),"1".repeat(64)],"stacks":{}}}}),
            json!({"contexts":{"../":{"containers":["1".repeat(64)],"stacks":{}}}}),
        ] {
            access::save_json(dir.path(), FILE, &malformed).unwrap();
            assert!(Enrollment::open(dir.path()).is_err());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            access::save_json(dir.path(), FILE, &Records::default()).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(Enrollment::open(dir.path()).is_err());
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
            let original = dir.path().join("original");
            fs::rename(&path, &original).unwrap();
            symlink(&original, &path).unwrap();
            assert!(Enrollment::open(dir.path()).is_err());
        }
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        let id = "1".repeat(64);
        let data = snapshot(&[&id]);
        assert!(
            perform(
                &mut store,
                "enrollment.addContainer",
                json!({"id":id}),
                &data
            )
            .is_err()
        );
        assert_eq!(flags(&store, "local", &data), [(false, false)]);
    }

    #[test]
    fn aggregate_record_capacity_is_enforced() {
        let mut records = Records::default();
        let scope = records.contexts.entry("local".into()).or_default();
        scope.containers = (0..=MAX_RECORDS).map(|id| format!("{id:064x}")).collect();
        assert!(records.validate().is_err());
    }
}
