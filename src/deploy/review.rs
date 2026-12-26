//! Compose safety checks. Only service names, mount destinations, IDs and
//! structural differences leave this module. Never return rendered Compose,
//! arbitrary labels, environment values, configuration hashes or file bodies.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const LIVE: &str = "Could not verify the current project. Refresh and review the deployment again.";
const STALE: &str = "The stack, files, Git revision or live services changed. Review the current differences before deploying.";
const PROTECTED: &str =
    "A protected container belongs to this project. Compose changes are blocked.";
const PS: &str = r#"{"id":{{json .ID}},"project":{{json (.Label "com.docker.compose.project")}},"service":{{json (.Label "com.docker.compose.service")}},"state":{{json .State}},"protected":{{json (.Label "io.zentauri.protected")}},"oneoff":{{json (.Label "com.docker.compose.oneoff")}},"name":{{json .Names}}}"#;
const INSPECT: &str = r#"{"id":{{json .Id}},"started":{{json .State.StartedAt}},"health":{{with index .State "Health"}}{{json .Status}}{{else}}""{{end}},"paths":[{{range $i, $v := .Mounts}}{{if $i}},{{end}}{{json $v.Destination}}{{end}}]}"#;

#[derive(Default, Debug, Deserialize, Serialize, PartialEq, Eq, Clone)]
pub(super) struct Member {
    pub(super) id: String,
    pub(super) project: String,
    pub(super) service: String,
    pub(super) name: String,
    pub(super) state: String,
    pub(super) oneoff: String,
    pub(super) protected: String,
    #[serde(default)]
    pub(super) paths: Vec<String>,
    #[serde(default)]
    pub(super) started: String,
    #[serde(default, skip_serializing)]
    pub(super) health: String,
}

impl Member {
    pub(super) fn job(&self) -> bool {
        self.oneoff.eq_ignore_ascii_case("true") || self.oneoff == "1"
    }
    pub(super) fn protected(&self) -> bool {
        !(self.protected.is_empty() || self.protected.eq_ignore_ascii_case("false"))
            || crate::workloads::reserved_container(&self.name)
    }
    fn readiness(&self, now: i64) -> &'static str {
        if self.state != "running" {
            return match self.state.as_str() {
                "created" | "restarting" => "Starting",
                "paused" => "Paused",
                _ => "Stopped",
            };
        }
        match self.health.as_str() {
            "healthy" => "Ready",
            "unhealthy" => "Unhealthy",
            "starting"
                if self
                    .started
                    .parse::<Timestamp>()
                    .is_ok_and(|at| now.saturating_sub(at.as_second()) >= 120) =>
            {
                "Timed out"
            }
            "starting" => "Starting",
            "" | "none" => "No healthcheck",
            _ => "Unknown",
        }
    }
}

fn parse(rows: &[u8], name: &str, writable: bool) -> Result<Vec<Member>> {
    let mut members = Vec::new();
    for row in std::str::from_utf8(rows).map_err(|_| LIVE)?.lines() {
        let c: Member = serde_json::from_str(row).map_err(|_| LIVE)?;
        if c.project != name
            || c.service.is_empty()
            || c.id.len() != 64
            || !c.id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(LIVE.into());
        }
        if writable && c.protected() {
            return Err(PROTECTED.into());
        }
        members.push(c);
    }
    members.sort_by(|a, b| a.id.cmp(&b.id));
    if members.windows(2).any(|p| p[0].id == p[1].id) {
        return Err(LIVE.into());
    }
    Ok(members)
}

pub(super) async fn members(p: &Project, writable: bool) -> Result<Vec<Member>> {
    let data = execute(
        command("docker").args([
            "--context",
            &p.context,
            "ps",
            "--all",
            "--no-trunc",
            "--filter",
            &format!("label=com.docker.compose.project={}", p.name),
            "--format",
            PS,
        ]),
        Duration::from_secs(30),
        16 * 1024 * 1024,
        LIVE,
    )
    .await?;
    let mut members = parse(&data, &p.name, writable)?;
    #[derive(Deserialize)]
    struct Extra {
        id: String,
        paths: Vec<String>,
        started: String,
        health: String,
    }
    for batch in members.chunks_mut(64) {
        let mut cmd = command("docker");
        cmd.args([
            "--context",
            &p.context,
            "container",
            "inspect",
            "--format",
            INSPECT,
        ]);
        cmd.args(batch.iter().map(|m| &m.id));
        let data = execute(&mut cmd, Duration::from_secs(30), 8 * 1024 * 1024, LIVE).await?;
        let mut lines = std::str::from_utf8(&data).map_err(|_| LIVE)?.lines();
        for entry in batch {
            let item: Extra = serde_json::from_str(lines.next().ok_or(LIVE)?).map_err(|_| LIVE)?;
            if item.id != entry.id {
                return Err(LIVE.into());
            }
            entry.paths = item.paths;
            entry.paths.sort();
            entry.started = item.started;
            entry.health = item.health;
        }
        if lines.next().is_some() {
            return Err(LIVE.into());
        }
    }
    Ok(members)
}

pub(super) async fn readiness(p: &Project) -> Result<Value> {
    let now = Timestamp::now().as_second();
    let items = members(p, false)
        .await?
        .into_iter()
        .filter(|m| !m.job())
        .map(|m| {
            json!({"service":m.service,"name":m.name,"id":m.id,"state":m.state,
            "readiness":m.readiness(now),"protected":m.protected()})
        })
        .collect::<Vec<_>>();
    let candidate = if p.imported.is_none() && env::var("ZENTAURI_GIT_ONLY").as_deref() != Ok("1") {
        p.history
            .iter()
            .find(|r| p.pending.is_some() || r.revision != p.latest().revision)
            .map(|r| &r.revision)
    } else {
        None
    };
    Ok(
        json!({"members":items,"time":now,"revision":p.latest().revision,
    "message":p.message,"pending":p.pending.is_some(),"imported":p.imported.is_some(),
    "applied":p.history.first().map(|r|r.time),"lastChecked":p.checked,"rollback":candidate}),
    )
}

fn inputs(root: &Path, r: &Revision) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut sum = 0;
    let mut values = BTreeMap::new();
    for file in r.settings.inputs() {
        use std::io::Read;
        let mut bytes = vec![];
        fs::File::open(r.input_path(root, file)?)
            .map_err(|_| STORAGE)?
            .take(8 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| STORAGE)?;
        if r.settings.source == "editor" || file.starts_with(git_inputs::PREFIX) {
            bytes = crate::vault::open(&bytes)?;
        }
        sum += bytes.len();
        if sum > 8 * 1024 * 1024 {
            return Err("Compose inputs exceed the 8 MiB review limit.".into());
        }
        values.insert(file.to_owned(), bytes);
    }
    Ok(values)
}

fn difference(old: Option<&Vec<u8>>, new: Option<&Vec<u8>>, file: &str) -> Value {
    // Changed ranges include no original or rendered values, even in comments.
    let a = old.map_or(&[][..], Vec::as_slice);
    let b = new.map_or(&[][..], Vec::as_slice);
    let lines = |s: &[u8]| s.split_inclusive(|c| *c == b'\n').count();
    let start = a
        .split_inclusive(|c| *c == b'\n')
        .zip(b.split_inclusive(|c| *c == b'\n'))
        .take_while(|(l, r)| l == r)
        .map(|(l, _)| l.len())
        .sum::<usize>();
    let first = lines(&a[..start]) + 1;
    let (a, b) = (&a[start..], &b[start..]);
    let suffix = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(l, r)| l == r)
        .count();
    let mut end = suffix;
    while end > 0
        && (a.len() == end
            || b.len() == end
            || a[a.len() - end - 1] != b'\n'
            || b[b.len() - end - 1] != b'\n')
    {
        end -= 1;
    }
    let change = if old.is_none() {
        "Added"
    } else if new.is_none() {
        "Removed"
    } else if old == new {
        "Unchanged"
    } else {
        "Changed"
    };
    json!({"file":file,"change":change,"first":first,"removed":lines(&a[..a.len()-end]),"added":lines(&b[..b.len()-end])})
}

fn summarize(model: &Value, live: &[Member], remove: bool) -> Result<Value> {
    let services = model["services"].as_object().ok_or(LIVE)?;
    let names = services
        .keys()
        .map(String::as_str)
        .chain(live.iter().filter(|m| !m.job()).map(|m| m.service.as_str()))
        .collect::<BTreeSet<_>>();
    let mut rows = vec![];
    let mut orphans = 0;
    for name in names {
        let spec = &model["services"][name];
        let current: Vec<_> = live
            .iter()
            .filter(|m| !m.job() && m.service == name)
            .collect();
        let count = current.len();
        let desired = if remove || spec.is_null() {
            0
        } else {
            spec["scale"]
                .as_u64()
                .or_else(|| spec["deploy"]["replicas"].as_u64())
                .unwrap_or(1)
        };
        let current_paths = current
            .iter()
            .flat_map(|m| &m.paths)
            .collect::<BTreeSet<_>>();
        let desired_paths = spec["volumes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["target"].as_str())
            .collect::<BTreeSet<_>>();
        let start = current
            .iter()
            .filter(|m| matches!(m.state.as_str(), "exited" | "created"))
            .count();
        let action = if spec.is_null() {
            orphans += count;
            "Orphan"
        } else if remove || desired == 0 {
            "Remove"
        } else if count == 0 {
            "Create"
        } else if desired < count as u64 {
            "Scale down / may replace"
        } else if desired > count as u64 {
            "Scale up / may replace"
        } else if start > 0 {
            "Start / may replace"
        } else {
            "May replace"
        };
        rows.push(
            json!({"service":name,"action":action,"current":count,"desired":desired,
            "before":current_paths,"after":if remove {BTreeSet::new()} else {desired_paths}}),
        );
    }
    Ok(json!({"services":rows,"orphans":orphans,"jobs":live.iter().filter(|m|m.job()).count()}))
}

impl Deploy {
    pub(super) async fn review(
        &self,
        p: &Project,
        r: &Revision,
        action: &str,
        live: &[Member],
    ) -> Result<Value> {
        if action != "remove" {
            r.settings.check_policy()?;
            p.check_binds(&self.root, r).await?;
        }
        let mut cmd = p.compose(&self.root, r)?;
        let raw = execute(
            cmd.args(["config", "--format", "json"]),
            Duration::from_secs(30),
            8 * 1024 * 1024,
            "Compose validation failed. Check your YAML, files and variables.",
        )
        .await?;
        #[cfg(test)]
        let raw = if raw.is_empty() && TEST_CLI.try_with(|v| *v == "/bin/true").unwrap_or(false) {
            br#"{"services":{}}"#.to_vec()
        } else {
            raw
        };
        let model: Value = serde_json::from_slice(&raw).map_err(|_| LIVE)?;
        if action != "remove" && self.policy.active() {
            self.policy.check(&model)?;
        }
        let mut summary = summarize(&model, live, action == "remove")?;
        let current = if p.pending.is_some() || !p.history.is_empty() {
            Some(p.latest())
        } else {
            None
        };
        if current.is_none()
            && action == "save"
            && r.settings.source == "editor"
            && p.context == "default"
        {
            summary["appStorage"] =
                app_storage::plan(self.root.parent().ok_or(STORAGE)?, &p.name, &model)?;
        }
        // Re-fetching a missing Git checkout must remain possible. Report the
        // missing baseline explicitly rather than claiming the files match.
        let missing = current.is_some_and(|old| {
            old.settings.source == "git"
                && old.folder != r.folder
                && !self.root.join(&old.folder).exists()
        });
        summary["previousUnavailable"] = json!(missing);
        let old = current
            .filter(|_| !missing)
            .map(|r| inputs(&self.root, r))
            .transpose()?
            .unwrap_or_default();
        let new = inputs(&self.root, r)?;
        if action != "remove" {
            summary["access"] = access_report::report(&model, &new, &self.root.join(&r.folder));
        }
        let names = old.keys().chain(new.keys()).collect::<BTreeSet<_>>();
        summary["files"] = json!(
            names
                .into_iter()
                .map(|f| difference(old.get(f), new.get(f), f))
                .collect::<Vec<_>>()
        );
        summary["commit"] = json!(r.commit);
        let normalized = model.to_string().replace(
            &self.root.join(&r.folder).to_string_lossy()[..],
            "[checkout]",
        );
        let mut digest = Sha256::new();
        digest.update(self.review_key);
        digest.update(
            serde_json::to_vec(&(
                &p.context,
                &p.name,
                current.map(|v| &v.revision),
                missing,
                &r.settings,
                action,
                &r.commit,
                live,
                normalized,
            ))
            .map_err(|_| LIVE)?,
        );
        for bytes in old.values().chain(new.values()) {
            digest.update(Sha256::digest(bytes));
        }
        summary["review"] = json!(format!("{:x}", digest.finalize()));
        Ok(summary)
    }

    pub(super) async fn preview(&self, p: &Project, action: &str, args: &Value) -> Result<Value> {
        let mut draft;
        let mut candidate = match action {
            "save" | "sync" if action == "save" || p.latest().settings.source == "git" => {
                let folder = Uuid::new_v4().simple().to_string();
                let dir = self.root.join(format!(".draft-{folder}"));
                private_dir(&dir, false)?;
                draft = Draft(Some(dir.clone()));
                let settings = if action == "save" {
                    Source::parse(args)?
                } else {
                    p.latest().settings.clone()
                };
                let mut inputs = json!({});
                let submitted = if action == "sync" {
                    p.latest().read_git_inputs(&self.root, &mut inputs)?;
                    &inputs
                } else {
                    args
                };
                let mut r = Revision::stage(&dir, folder, settings, submitted).await?;
                // Only expose the checkout after clone has succeeded.
                let dest = self.root.join(&r.folder);
                fs::rename(&dir, &dest).map_err(|_| STORAGE)?;
                draft.0 = Some(dest);
                if let Some(path) = &self.approvals {
                    r.change = Some(changes::approved(path, p, &r, Timestamp::now())?);
                }
                let result = self.review(p, &r, action, &members(p, true).await?).await;
                draft.discard()?;
                return result;
            }
            "rollback" => p
                .history
                .iter()
                .find(|r| r.revision == args["revision"])
                .cloned()
                .ok_or("Revision not found.")?,
            "sync" | "remove" => p.latest().clone(),
            _ => return Err("Unknown deployment review.".into()),
        };
        if action == "rollback" {
            candidate.settings.interval = 0;
            candidate.settings.image_updates = false;
            candidate.settings.force = false;
        }
        self.review(p, &candidate, action, &members(p, true).await?)
            .await
    }
}

pub(super) fn check_revision(p: Option<&Project>, args: &Value) -> Result<()> {
    match p {
        Some(p) if args["expectedRevision"] == p.latest().revision => Ok(()),
        None if args["expectedRevision"].as_str().unwrap_or("").is_empty() => Ok(()),
        _ => Err(STALE.into()),
    }
}
pub(super) fn check_review(review: &Value, args: &Value) -> Result<bool> {
    if !review["review"].is_string() || review["review"] != args["review"] {
        return Err(STALE.into());
    }
    Ok(args["removeOrphans"] == true && review["orphans"].as_u64().unwrap_or_default() > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_structural_diffs_leave_the_review() {
        let old = b"base\nSECRET-OLD\nend\n".to_vec();
        let new = b"base\nSECRET-NEW\nnext\nend\n".to_vec();
        let row = difference(Some(&old), Some(&new), ".env");
        assert_eq!(
            row,
            json!({"file":".env","first":2,"added":2,"removed":1,"change":"Changed"})
        );
        assert_eq!(difference(Some(&old), None, "file")["removed"], 3);
        let lives = [
            Member {
                service: "legacy".into(),
                paths: vec!["/data".into()],
                ..Default::default()
            },
            Member {
                service: "job".into(),
                oneoff: "true".into(),
                ..Default::default()
            },
        ];
        let model = json!({"services":{"web":{"environment":{"PASSWORD":"SECRET"},"volumes":[{"source":"/SECRET","target":"/var/lib"}]}}});
        let summary = summarize(&model, &lives, false).unwrap();
        assert_eq!(summary["orphans"], 1);
        assert_eq!(summary["jobs"], 1);
        assert_eq!(summary["services"][0]["before"], json!(["/data"]));
        assert_eq!(summary["services"][1]["after"], json!(["/var/lib"]));
        assert!(!summary.to_string().contains("SECRET"));
        let approval = json!({"review":"ok","orphans":1});
        assert!(!check_review(&approval, &approval).unwrap());
        assert!(check_review(&approval, &json!({"review":"ok","removeOrphans":true})).unwrap());
        assert!(check_review(&approval, &json!({"review":"bad"})).is_err());
    }
    #[test]
    fn live_guards_and_health_are_fail_closed() {
        let mut m = Member {
            service: "app".into(),
            project: "stack".into(),
            id: "a".repeat(64),
            state: "running".into(),
            started: "1970-01-01T00:00:00Z".into(),
            ..Default::default()
        };
        assert_eq!(m.readiness(0), "No healthcheck");
        m.health = "starting".into();
        assert_eq!(m.readiness(119), "Starting");
        assert_eq!(m.readiness(120), "Timed out");
        m.health = "healthy".into();
        assert_eq!(m.readiness(120), "Ready");
        m.health = "unhealthy".into();
        assert_eq!(m.readiness(120), "Unhealthy");
        let text = serde_json::to_string(&m).unwrap();
        assert!(parse(text.as_bytes(), "stack", true).is_ok());
        assert!(parse(text.as_bytes(), "other", true).is_err());
        assert!(parse(format!("{text}\n{text}").as_bytes(), "stack", true).is_err());
        m.protected = "true".into();
        assert!(parse(&serde_json::to_vec(&m).unwrap(), "stack", true).is_err());
    }

    #[tokio::test]
    async fn stale_editors_and_members_cannot_reuse_reviews() {
        TEST_CLI
            .scope("/bin/true", async {
                let tmp = tempfile::tempdir().unwrap();
                let mut store = Deploy::open(tmp.path()).unwrap();
                store.policy = Policy::default();
                let mut args =
                    json!({"name":"stack","source":"editor","yaml":"first","action":"save"});
                store.action("local", "deploy.save", &args).await.unwrap();
                let p = &store.projects[0];
                args["expectedRevision"] = json!(p.latest().revision);
                args["yaml"] = json!("second");
                let shape = store
                    .action("local", "deploy.preview", &args)
                    .await
                    .unwrap();
                args["review"] = shape["review"].clone();
                let p = &store.projects[0];
                let mut member = Member {
                    id: "a".repeat(64),
                    ..Default::default()
                };
                let first = store
                    .review(p, p.latest(), "remove", &[member.clone()])
                    .await
                    .unwrap();
                member.id = "b".repeat(64);
                let second = store
                    .review(p, p.latest(), "remove", &[member])
                    .await
                    .unwrap();
                assert!(check_review(&second, &first).is_err());
                args["yaml"] = json!("third");
                assert!(store.action("local", "deploy.save", &args).await.is_err());
                args["yaml"] = json!("second");
                store.action("local", "deploy.save", &args).await.unwrap();
                assert!(store.action("local", "deploy.save", &args).await.is_err());
                let conflict = store
                    .action("local", "deploy.preview", &args)
                    .await
                    .unwrap();
                assert_eq!(conflict["conflict"], true);
                assert!(conflict["review"].is_null());
            })
            .await;
    }
}
