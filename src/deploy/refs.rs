//! Inspect only supported remote refs, without writing a checkout or returning Git diagnostics.
use super::*;
use std::collections::BTreeMap;

fn parse(data: &str, repo: &str) -> Result<Vec<Value>> {
    let mut refs = BTreeMap::new();
    for row in data.lines() {
        let (hash, path) = row.split_once('\t').ok_or(GIT)?;
        let (tag, name) = if let Some(name) = path.strip_prefix("refs/heads/") {
            (false, name)
        } else if let Some(name) = path.strip_prefix("refs/tags/") {
            (true, name)
        } else {
            continue;
        };
        if !valid_commit(hash) {
            return Err(GIT.into());
        }
        let (name, peeled) = name
            .strip_suffix("^{}")
            .map_or((name, false), |n| (n, true));
        if validate_git(repo, name, "compose.yaml").is_err() || !tag && peeled {
            continue;
        }
        let record = refs.entry((tag, name)).or_insert(hash);
        if peeled {
            *record = hash;
        }
        if refs.len() > 10000 {
            return Err("Too many references. Enter a branch or tag name manually.".into());
        }
    }
    Ok(refs.iter().map(|(&(tag,name),commit)|
        json!({"tag":tag,"name":name,"commit":commit,"ambiguous":tag && refs.contains_key(&(false,name))})
    ).collect())
}

pub(super) async fn list(repository: &str, records: &[GitCredential]) -> Result<Value> {
    validate_git(repository, "main", "compose.yaml")?;
    let (mut git, _guard) = remote_git(repository, records)?;
    let data = execute(
        git.args(["ls-remote", "--heads", "--tags", "--", repository]),
        Duration::from_secs(30),
        4 * 1024 * 1024,
        GIT,
    )
    .await?;
    let refs = parse(std::str::from_utf8(&data).map_err(|_| GIT)?, repository)?;
    Ok(json!({"refs":refs,"authenticated":records.iter().any(|r|r.repository==repository)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_annotated_tags_and_prevents_ambiguous_names() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let data = format!(
            "{a}\trefs/heads/main\n{a}\trefs/tags/v1\n{b}\trefs/tags/v1^{{}}\n{a}\trefs/tags/main\n{b}\trefs/pull/42\n{a}\trefs/heads/-unsupported"
        );
        let result = parse(&data, "https://example.test/stack.git").unwrap();
        assert_eq!(result.len(), 3);
        assert_eq!(result[0]["tag"], false);
        assert_eq!(result[1]["ambiguous"], true);
        assert_eq!(result[2]["commit"], b);
        assert!(parse("private", "https://example.test/repo").is_err());
    }
}
