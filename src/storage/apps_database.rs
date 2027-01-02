//! Provision isolated account/database pairs in a verified local App Store database.
//! Never accept SQL, account names or administrator credentials from the browser.
use super::*;
use uuid::Uuid;
const INVALID: &str = "Select a running, unprotected MariaDB or PostgreSQL stack installed from this App Store on the default environment.";
const FAILED: &str = "Database operation failed. Confirm the database is ready and inspect its grants before retrying. No existing database is replaced.";
fn account(app: &str, project: &str) -> Result<String> {
    if project.is_empty()
        || project.len() > 63
        || !project.as_bytes()[0].is_ascii_alphanumeric()
        || !project
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
    {
        return Err("Supply a valid lowercase application stack name.".into());
    }
    let kind = match app {
        "Gitea" => "git",
        "Grafana" => "graf",
        "Nextcloud" => "nc",
        "WordPress" => "wp",
        _ => return Err(INVALID.into()),
    };
    // No underscore or percent: database grants in MariaDB have wildcard semantics.
    Ok(format!(
        "zt{kind}{}",
        &format!("{:x}", Sha256::digest(project.as_bytes()))[..24]
    ))
}
async fn query(ctx: &str, id: &str, pg: bool, sql: &str) -> Result<String> {
    let cmd = if pg {
        r#"unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS; export PGPASSWORD="${POSTGRES_PASSWORD:?}"; exec psql -X -qAt -w -h 127.0.0.1 -p 5432 -v ON_ERROR_STOP=1 -U postgres -d postgres"#
    } else {
        r#"export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:?}"; exec mariadb --no-defaults --protocol=socket -u root --batch --skip-column-names"#
    };
    // Only the fixed command appears in Docker events. Never expose raw SQL errors.
    engine::run(
        Some(ctx),
        &["exec", "-i", id, "sh", "-ec", cmd],
        Some(sql),
        25,
    )
    .await
    .map(|pair| pair.0.trim().to_owned())
    .map_err(|_| FAILED.into())
}
pub(super) async fn action(app: &App, ctx: &str, args: &Value) -> Result<Value> {
    let kind = args["app"].as_str().ok_or(INVALID)?;
    let project = args["project"].as_str().ok_or(INVALID)?;
    let key = account(kind, project)?;
    let pg = matches!(kind, "Gitea" | "Grafana");
    let id = args["container"]
        .as_str()
        .filter(|v| engine::full_id(v))
        .ok_or(INVALID)?;
    let action = args["action"].as_str().ok_or(INVALID)?;
    if ctx != "default" || !matches!(action, "check" | "create" | "rotate") {
        return Err(INVALID.into());
    }
    let deploy = app.deploy.lock().await;
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let inventory = purge::inventory(ctx).await.map_err(|_| INVALID)?;
    let live = inventory.get(id).ok_or(INVALID)?;
    let stack = live["project"].as_str().ok_or(INVALID)?;
    let (_, model) = deploy
        .app_specs(ctx)
        .find(|(name, _)| *name == stack)
        .ok_or(INVALID)?;
    let expected = recipe(stack, &model).ok_or(INVALID)?;
    let net = format!("{stack}_default");
    let host = live["name"]
        .as_str()
        .ok_or(INVALID)?
        .trim_start_matches('/');
    if expected.app != (if pg { "PostgreSQL" } else { "MariaDB" })
        || expected.image != live["image"]
        || live["service"] != "db"
        || live["state"] != "running"
        || inventory.values().filter(|v| v["project"] == stack).count() != 1
        || !matches!(live["protected"].as_str(), None | Some("" | "false"))
        || workloads::reserved_container(host)
        || !engine::valid_name(host)
        || live["networks"].get(&net).is_none()
        || args["network"] != net
        || args["host"] != host
        || project == stack
    {
        return Err(INVALID.into());
    }
    deploy
        .single_stack(ctx, stack, id, live["work"].as_str().ok_or(INVALID)?, true)
        .await
        .map_err(|_| INVALID)?;
    let inspect = if pg {
        format!(
            "SELECT CASE WHEN EXISTS(SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname='{key}' AND r.rolname='{key}' AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)) THEN 'ready' WHEN EXISTS(SELECT 1 FROM pg_roles WHERE rolname='{key}') OR EXISTS(SELECT 1 FROM pg_database WHERE datname='{key}') THEN 'conflict' ELSE 'empty' END;"
        )
    } else {
        format!(
            "SELECT CASE WHEN EXISTS(SELECT 1 FROM mysql.user WHERE User='{key}' AND Host='%' AND Super_priv='N') AND EXISTS(SELECT 1 FROM mysql.db WHERE Db='{key}' AND User='{key}' AND Host='%' AND Select_priv='Y') AND EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name='{key}') THEN 'ready' WHEN EXISTS(SELECT 1 FROM mysql.user WHERE User='{key}') OR EXISTS(SELECT 1 FROM information_schema.schemata WHERE schema_name='{key}') THEN 'conflict' ELSE 'empty' END;"
        )
    };
    let state = query(ctx, id, pg, &inspect).await?;
    if !matches!(state.as_str(), "ready" | "empty") {
        return Err(
            "Incomplete or conflicting database access. Inspect the database manually.".into(),
        );
    }
    if action == "check" {
        return Ok(json!({"state":state,"user":key,"name":key}));
    }
    if args["confirm"] != project
        || args["expected"] != key
        || (action == "create") != (state == "empty")
    {
        return Err(
            "Review the current database account and confirm the exact application stack name."
                .into(),
        );
    }
    let password = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let sql = match (pg, action) {
        (true, "create") => format!(
            "CREATE ROLE {key} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '{password}';\nCREATE DATABASE {key} OWNER {key};\nREVOKE ALL ON DATABASE {key} FROM PUBLIC;\n"
        ),
        (true, "rotate") => format!("ALTER ROLE {key} WITH PASSWORD '{password}';\n"),
        (false, "create") => format!(
            "CREATE DATABASE `{key}` CHARACTER SET utf8mb4;\nCREATE USER '{key}'@'%' IDENTIFIED BY '{password}';\nGRANT ALL PRIVILEGES ON `{key}`.* TO '{key}'@'%';\n"
        ),
        (false, "rotate") => format!("ALTER USER '{key}'@'%' IDENTIFIED BY '{password}';\n"),
        _ => return Err(INVALID.into()),
    };
    query(ctx, id, pg, &sql).await?;
    Ok(json!({"state":"ready","user":key,"name":key,"password":password}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accounts_are_distinct_fixed_sql_identifiers() {
        let key = account("Gitea", "my-project_1").unwrap();
        assert!(key.len() <= 32 && key.bytes().all(|b| b.is_ascii_alphanumeric()));
        assert_ne!(key, account("Grafana", "my-project_1").unwrap());
        assert_ne!(key, account("Gitea", "my-project-1").unwrap());
        for v in ["", "a b", "a.b", "-a", "_a", "foo'", "a;b", "ABC"] {
            assert!(account("WordPress", v).is_err());
        }
        assert!(account("Unknown", "app").is_err());
    }
}
