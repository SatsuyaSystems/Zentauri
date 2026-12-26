//! Minute-level snapshots scoped by context and the immutable Docker ID.
//! Deliberately omit command arguments, environment, logs and labels.
use rusqlite::{Connection, Result, params};
use serde_json::{Value, json};
use std::path::Path;
const MONTH: i64 = 30 * 86400;
fn connect(root: &Path) -> Result<Connection> {
    let db = Connection::open(root.join("timeline.sqlite3"))?;
    db.busy_timeout(std::time::Duration::from_secs(3))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS samples (
 ctx TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
 cpu REAL, ram INTEGER, rx INTEGER, tx INTEGER, restarts INTEGER, state TEXT, health TEXT,
 PRIMARY KEY (ctx,id,at)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS sample_expiry ON samples(at);
 CREATE TABLE IF NOT EXISTS events(ctx TEXT,id TEXT,at INTEGER,kind TEXT,
 PRIMARY KEY(ctx,id,at,kind)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS event_expiry ON events(at);
 CREATE TABLE IF NOT EXISTS clock(ctx TEXT PRIMARY KEY, at INTEGER NOT NULL);",
    )?;
    Ok(db)
}
pub fn record(root: &Path, ctx: &str, data: &Value, now: i64) -> Result<()> {
    let mut db = connect(root)?;
    let tx = db.transaction()?;
    if tx.execute("INSERT INTO clock(ctx,at) VALUES(?1,?2) ON CONFLICT(ctx) DO UPDATE SET at=excluded.at WHERE clock.at/60!=excluded.at/60", params![ctx,now])?==0 {return Ok(())}
    for table in ["samples", "events"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE at < ?1 OR at > ?2"),
            params![now - MONTH, now + 300],
        )?;
    }
    {
        let mut insert = tx.prepare("INSERT OR IGNORE INTO samples VALUES(?,?,?,?,?,?,?,?,?,?)")?;
        for c in data["containers"].as_array().into_iter().flatten() {
            let id = crate::field(c, "id");
            if !crate::engine::full_id(id) {
                continue;
            }
            let status = crate::field(c, "status");
            let health = if status.contains("(unhealthy)") {
                "unhealthy"
            } else if status.contains("(healthy)") {
                "healthy"
            } else if status.contains("starting)") {
                "starting"
            } else {
                ""
            };
            let available = c["metricsAvailable"] == true && c["state"] == "running";
            let metric = |name: &str| if available { c[name].as_i64() } else { None };
            insert.execute(params![
                ctx,
                id,
                now,
                if available { c["cpu"].as_f64() } else { None },
                metric("memory"),
                metric("rx"),
                metric("tx"),
                c["restartCount"].as_i64(),
                crate::field(c, "state"),
                health
            ])?;
        }
        let mut add = tx.prepare("INSERT OR IGNORE INTO events VALUES(?,?,?,?)")?;
        for event in data["dockerEvents"].as_array().into_iter().flatten() {
            let id = crate::field(event, "resourceId");
            let time = event["time"].as_i64().unwrap_or(0);
            let op = crate::field(event, "op");
            if crate::engine::full_id(id)
                && op.starts_with("container.")
                && op.len() < 80
                && time >= now - MONTH
                && time <= now + 120
            {
                add.execute(params![ctx, id, time, op])?;
            }
        }
    }
    tx.commit()
}
pub fn history(root: &Path, ctx: &str, id: &str, days: i64, now: i64) -> Result<Value> {
    let db = connect(root)?;
    let range = match days {
        0 => 3600,
        1 => 86400,
        7 => 604800,
        _ => MONTH,
    };
    let bucket = std::cmp::max(60, range / 480);
    let start = now - range;
    let mut q=db.prepare("SELECT min(at),max(cpu),max(ram),max(restarts),max(health='unhealthy'),min(state='running'),max(rx),max(tx) FROM samples WHERE ctx=?1 AND id=?2 AND at BETWEEN ?3 AND ?4 GROUP BY at/?5 ORDER BY min(at)")?;
    let points=q.query_map(params![ctx,id,start,now,bucket],|r|Ok(json!({
 "time":r.get::<_,i64>(0)?,"cpu":r.get::<_,Option<f64>>(1)?,"memory":r.get::<_,Option<i64>>(2)?,
 "restarts":r.get::<_,Option<i64>>(3)?,"unhealthy":r.get::<_,bool>(4)?,"running":r.get::<_,bool>(5)?,
 "rx":r.get::<_,Option<i64>>(6)?,"tx":r.get::<_,Option<i64>>(7)?
 })))?.collect::<Result<Vec<_>>>()?;
    let mut q = db.prepare(
        "SELECT at,kind FROM events WHERE ctx=?1 AND id=?2 AND at>=?3 ORDER BY at DESC LIMIT 200",
    )?;
    let events = q
        .query_map(params![ctx, id, start], |r| {
            Ok(json!({"time":r.get::<_,i64>(0)?,"op":r.get::<_,String>(1)?}))
        })?
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"points":points,"events":events,"start":start,"end":now,"bucket":bucket}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separates_replacements_and_expires_old_samples() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let first = "a".repeat(64);
        let second = "b".repeat(64);
        let sample = |id: &str| json!({"containers":[{"id":id,"name":"reused","state":"running","metricsAvailable":true,"memory":234,"cpu":1.2,"status":"Up (unhealthy)","restartCount":3}],"dockerEvents":[{"op":"container.die","time":100,"resourceId":id}]});
        record(dir, "default", &sample(&first), 100).unwrap();
        record(dir, "default", &sample(&second), 200).unwrap();
        let a = history(dir, "default", &first, 1, 200).unwrap();
        assert_eq!(a["points"].as_array().unwrap().len(), 1);
        assert_eq!(a["points"][0]["unhealthy"], true);
        assert_eq!(a["events"][0]["op"], "container.die");
        assert_eq!(
            history(dir, "other", &first, 1, 200).unwrap()["points"],
            json!([])
        );
        record(dir, "default", &sample(&second), MONTH + 300).unwrap();
        assert_eq!(
            history(dir, "default", &first, 30, MONTH + 300).unwrap()["points"],
            json!([])
        );
    }
}
