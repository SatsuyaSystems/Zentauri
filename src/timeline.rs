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

fn disk_db(root: &Path) -> Result<Connection> {
    let db = connect(root)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS disk_samples(id TEXT NOT NULL,at INTEGER NOT NULL,writable INTEGER NOT NULL,PRIMARY KEY(id,at)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS disk_expiry ON disk_samples(at);
        CREATE TABLE IF NOT EXISTS disk_schedule(single INTEGER PRIMARY KEY CHECK(single=1),enabled INTEGER NOT NULL,last INTEGER NOT NULL);
        INSERT OR IGNORE INTO disk_schedule VALUES(1,0,0);")?;
    Ok(db)
}
pub fn sampling(root: &Path, enabled: Option<bool>) -> Result<(bool, i64)> {
    let db = disk_db(root)?;
    if let Some(value) = enabled {
        db.execute("UPDATE disk_schedule SET enabled=?1", [value])?;
    }
    db.query_row("SELECT enabled,last FROM disk_schedule", [], |r| {
        Ok((r.get(0)?, r.get(1)?))
    })
}
pub fn disk_sample(root: &Path, data: &Value, now: i64) -> Result<bool> {
    let mut db = disk_db(root)?;
    let tx = db.transaction()?;
    tx.execute(
        "DELETE FROM disk_samples WHERE at<?1 OR at>?2",
        [now - MONTH, now + 300],
    )?;
    for row in data["rows"].as_array().into_iter().flatten() {
        let id = crate::field(row, "id");
        if crate::engine::full_id(id)
            && let Some(n) = row["writable"].as_i64().filter(|&n| n >= 0)
        {
            tx.execute(
                "INSERT OR REPLACE INTO disk_samples VALUES(?1,?2,?3)",
                params![id, now / 60 * 60, n],
            )?;
        }
    }
    tx.execute("UPDATE disk_schedule SET last=?1", [now])?;
    let enabled = tx.query_row("SELECT enabled FROM disk_schedule", [], |r| r.get(0))?;
    tx.commit()?;
    Ok(enabled)
}

pub fn comparison(root: &Path, id: &str, days: i64, now: i64) -> Result<Value> {
    let db = disk_db(root)?;
    let span = match days {
        0 => 3600,
        1 => 86400,
        7 => 604800,
        _ => 14 * 86400,
    };
    let start = now - span * 2;
    let mut q = db.prepare(
        "SELECT at,writable FROM disk_samples WHERE id=?1 AND at>?2 AND at<=?3 ORDER BY at",
    )?;
    let disk = q
        .query_map(params![id, start, now], |r| {
            Ok(json!({"time":r.get::<_,i64>(0)?,"bytes":r.get::<_,i64>(1)?}))
        })?
        .collect::<Result<Vec<_>>>()?;
    let summary = |end: i64| -> Result<Value> {
        db.query_row("WITH windowed AS (SELECT cpu,ram,rx,tx,lag(rx) OVER (ORDER BY at) prev_rx,lag(tx) OVER (ORDER BY at) prev_tx FROM samples WHERE ctx='default' AND id=?1 AND at>?2 AND at<=?3)
        SELECT count(cpu),avg(cpu),max(ram),sum(max(0,rx-prev_rx)),sum(max(0,tx-prev_tx)) FROM windowed",params![id,end-span,end],|r|Ok(json!({
            "samples":r.get::<_,i64>(0)?, "cpu":r.get::<_,Option<f64>>(1)?, "memory":r.get::<_,Option<i64>>(2)?,
            "rx":r.get::<_,Option<i64>>(3)?, "tx":r.get::<_,Option<i64>>(4)?
        })))
    };
    let points = history(root, "default", id, days, now)?;
    Ok(
        json!({"disk":disk,"span":span,"end":now,"previous":summary(now-span)?,"current":summary(now)?,"points":points["points"]}),
    )
}

#[cfg(test)]
#[test]
fn compares_equal_windows_without_reset_spikes() {
    let dir = tempfile::tempdir().unwrap();
    let id = "c".repeat(64);
    for (time, rx) in [(120, 50), (240, 80), (4000, 90), (4200, 3), (4300, 15)] {
        record(dir.path(),"default",&json!({"containers":[{"id":id,"metricsAvailable":true,"cpu":3.0,"rx":rx,"state":"running"}]}),time).unwrap();
    }
    assert_eq!(sampling(dir.path(), None).unwrap(), (false, 0));
    sampling(dir.path(), Some(true)).unwrap();
    assert!(disk_sample(dir.path(), &json!({"rows":[{"id":id,"writable":12}]}), 4350).unwrap());
    let c = comparison(dir.path(), &id, 0, 7200).unwrap();
    assert_eq!(c["previous"]["rx"], 30);
    assert_eq!(c["current"]["rx"], 12);
    assert_eq!(c["disk"][0]["bytes"], 12);
    assert_eq!(c["current"]["tx"], Value::Null);
}
