//! Optional, read-only export from a change management system.
//! Only the server operator can publish approvals, never the API client.
use super::*;

const FILE: &str = "Invalid change approval file. Check its path, permissions and records.";
const DENIED: &str = "This stack and commit require a current change approval. Check the approved repository, branch, Compose path and UTC window.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    ticket: String,
    context: String,
    stack: String,
    repository: String,
    branch: String,
    file: String,
    #[serde(default)]
    files: Vec<String>,
    commit: String,
    start: String,
    end: String,
}

struct Approval {
    change: Change,
    start: Timestamp,
    end: Timestamp,
}

fn parse(path: &Path) -> Result<Vec<Approval>> {
    let list: Vec<Change> = read_private_json(path, FILE)?;
    list.into_iter()
        .map(|change| {
            let start = change.start.parse::<Timestamp>().map_err(|_| FILE)?;
            let end = change.end.parse::<Timestamp>().map_err(|_| FILE)?;
            if change.ticket.is_empty()
                || change.ticket.len() > 80
                || !change
                    .ticket
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                || !valid_context(&change.context)
                || project_name(&change.stack).is_err()
                || !valid_commit(&change.commit)
                || start >= end
                || !credential_url(&change.repository)
                || change.files.len() > 7
                || change
                    .files
                    .iter()
                    .any(|f| validate_git(&change.repository, &change.branch, f).is_err())
                || validate_git(&change.repository, &change.branch, &change.file).is_err()
            {
                return Err(FILE.into());
            }
            Ok(Approval { change, start, end })
        })
        .collect()
}

pub(super) fn path() -> Result<Option<PathBuf>> {
    let Some(path) = env::var_os("ZENTAURI_CHANGE_FILE").map(PathBuf::from) else {
        return Ok(None);
    };
    if env::var("ZENTAURI_GIT_ONLY").as_deref() != Ok("1") {
        return Err("Set ZENTAURI_GIT_ONLY=1 when enforcing deployment change approvals.".into());
    }
    parse(&path)?;
    Ok(Some(path))
}

pub(super) fn approved(
    path: &Path,
    project: &Project,
    revision: &Revision,
    now: Timestamp,
) -> Result<String> {
    let src = &revision.settings;
    let mut matched = parse(path)?.into_iter().filter(|a| {
        let change = &a.change;
        src.source == "git"
            && change.context == project.context
            && change.stack == project.name
            && change.repository == src.repository
            && !src.tag
            && change.branch == src.branch
            && change.file == src.file
            && change.files == src.files
            && change.commit == revision.commit
            && a.start <= now
            && now < a.end
    });
    let approval = matched.next().ok_or(DENIED)?;
    if matched.next().is_some() {
        return Err("More than one change approval matches this deployment.".into());
    }
    Ok(approval.change.ticket)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_target_and_commit_required_during_approved_window() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("changes.json");
        let project = Project {
            context: "west".into(),
            name: "app".into(),
            ..Default::default()
        };
        let settings = Source::parse(
            &json!({"source":"git","repository":"https://git.example.test/team/app.git"}),
        )
        .unwrap();
        let sha = "a".repeat(40);
        let rev = Revision {
            revision: "first".into(),
            time: 0,
            commit: sha.clone(),
            folder: "a".repeat(32),
            settings,
            change: None,
        };
        let spec = json!({"ticket":"CHG-12","stack":"app","context":"west","repository":rev.settings.repository,"branch":"main","file":"compose.yaml","commit":sha,"start":"2026-01-01T04:30:00Z","end":"2026-01-01T05:30:00Z"});
        let start = spec["start"].as_str().unwrap().parse().unwrap();
        let end = spec["end"].as_str().unwrap().parse().unwrap();
        write_private(&path, json!([spec]).to_string().as_bytes()).unwrap();
        let check = |at| approved(&path, &project, &rev, at);
        assert_eq!(check(start).unwrap(), "CHG-12");
        assert!(check(end).is_err());
        assert!(check("2026-01-01T04:29:59Z".parse().unwrap()).is_err());
        for (field, value) in [
            ("context", "east"),
            ("stack", "api"),
            ("branch", "develop"),
            ("file", "other.yaml"),
            ("repository", "https://git.example.test/team/different.git"),
            ("commit", &"b".repeat(40)),
            ("ticket", "invalid ticket"),
            ("unrecognized", "key"),
        ] {
            let mut item = spec.clone();
            item[field] = json!(value);
            fs::write(&path, json!([item]).to_string()).unwrap();
            assert!(check(start).is_err(), "{field}");
        }
        for list in [json!([]), json!([spec, spec]), json!({})] {
            fs::write(&path, list.to_string()).unwrap();
            assert!(check(start).is_err());
        }
        fs::remove_file(&path).unwrap();
        assert!(check(start).is_err());
    }
}
