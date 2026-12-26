//! A rolling history of aggregate Docker usage. No container names or raw
//! inventory data are persisted, and gaps between reads are left as gaps.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use uuid::Uuid;

const DAY: i64 = 86_400;
const INTERVAL: i64 = 30;
const MAX_POINTS: usize = (DAY / INTERVAL) as usize;
const MAX_FILE: u64 = 256 * 1024;
const STORAGE: &str = "Could not read or write usage history.";

#[derive(Serialize, Deserialize)]
struct Sample {
    time: i64,
    cpu: f64,
    ram: f64,
}

impl Sample {
    fn measure(data: &Value, time: i64) -> Option<Self> {
        if data["warnings"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .any(|w| w.starts_with("Metrics:") || w.starts_with("Host information:"))
        {
            return None;
        }
        let cpus = data["host"]["cpus"].as_u64()?;
        let capacity = data["host"]["memory"].as_u64()?;
        if cpus == 0 || capacity == 0 {
            return None;
        }
        let (mut cpu, mut bytes) = (0.0, 0.0);
        for c in data["containers"].as_array()? {
            cpu += c["cpu"].as_f64().filter(|v| *v >= 0.0)?;
            bytes += c["memory"].as_u64()? as f64;
        }
        if !cpu.is_finite() {
            return None;
        }
        // Docker reports per-container CPU relative to a single logical CPU.
        // Bound transient overshoot when CLI samples span different instants.
        let percent = |v: f64| (v.min(100.0) * 100.0).round() / 100.0;
        Some(Self {
            time,
            cpu: percent(cpu / cpus as f64),
            ram: percent(100.0 * bytes / capacity as f64),
        })
    }
}

pub struct Metrics {
    dir: PathBuf,
    // Access already holds the data-directory lock across server processes.
    // Serialize the short read/modify/rename cycle across concurrent requests.
    writer: Mutex<()>,
}

impl Metrics {
    pub fn open(dir: &Path) -> Result<Self, String> {
        let dir = dir.join("metrics");
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        if let Err(e) = builder.create(&dir)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(STORAGE.into());
        }
        if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            return Err(STORAGE.into());
        }
        Ok(Self {
            dir,
            writer: Mutex::new(()),
        })
    }

    fn path(&self, context: &str) -> PathBuf {
        self.dir.join(format!("{:x}.json", Sha256::digest(context)))
    }

    fn load(path: &Path) -> io::Result<Vec<Sample>> {
        match fs::symlink_metadata(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
            Ok(m) if !m.is_file() => return Err(io::Error::other(STORAGE)),
            Ok(m) if m.len() > MAX_FILE => return Ok(Vec::new()),
            _ => {}
        }
        let mut raw = Vec::new();
        File::open(path)?.take(MAX_FILE).read_to_end(&mut raw)?;
        // Metrics are a rebuildable cache. A malformed record must not prevent
        // access to the Docker inventory or contaminate plots with invalid data.
        Ok(serde_json::from_slice(&raw).unwrap_or_default())
    }

    fn save(&self, path: &Path, samples: &[Sample]) -> io::Result<()> {
        let temp = self.dir.join(format!(".{}.tmp", Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        let result = (|| {
            file.write_all(&serde_json::to_vec(samples)?)?;
            file.sync_all()?;
            fs::rename(&temp, path)?;
            #[cfg(unix)]
            File::open(&self.dir)?.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }

    pub fn record(&self, context: &str, data: &Value) -> Result<Value, String> {
        let _guard = self.writer.lock().map_err(|_| STORAGE)?;
        self.record_at(context, data, jiff::Timestamp::now().as_second())
            .map_err(|_| STORAGE.into())
    }

    fn record_at(&self, context: &str, data: &Value, now: i64) -> io::Result<Value> {
        let path = self.path(context);
        let mut samples = Self::load(&path)?;
        let old_len = samples.len();
        let mut last = None;
        samples.retain(|point| {
            if point.time <= now - DAY
                || point.time > now
                || !(0.0..=100.0).contains(&point.cpu)
                || !(0.0..=100.0).contains(&point.ram)
                || last.is_some_and(|t| point.time - t < INTERVAL)
            {
                return false;
            }
            last = Some(point.time);
            true
        });
        let mut changed = samples.len() != old_len;
        if last.is_none_or(|t| now - t >= INTERVAL)
            && let Some(point) = Sample::measure(data, now)
        {
            samples.push(point);
            changed = true;
        }
        // The rolling window and minimum spacing bound even a hand-edited file.
        debug_assert!(samples.len() <= MAX_POINTS);
        if changed {
            self.save(&path, &samples)?;
        }
        Ok(serde_json::to_value(samples)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_800_000_000;

    fn usage() -> Value {
        json!({"host":{"cpus":4,"memory":1000},
               "containers":[{"cpu":125,"memory":100},{"cpu":25,"memory":250}]})
    }

    #[test]
    fn history_survives_restart_and_is_atomically_replaced() {
        let root = tempfile::tempdir().unwrap();
        let metrics = Metrics::open(root.path()).unwrap();
        let first = metrics.record_at("east", &usage(), NOW).unwrap();
        assert_eq!(first, json!([{"time":NOW,"cpu":37.5,"ram":35.0}]));
        let path = metrics.path("east");
        let old = File::open(&path).unwrap();
        drop(metrics);
        let metrics = Metrics::open(root.path()).unwrap();
        assert_eq!(
            metrics.record_at("east", &usage(), NOW + 29).unwrap(),
            first
        );
        assert_eq!(
            metrics.record_at("west", &Value::Null, NOW).unwrap(),
            json!([])
        );
        let next = metrics.record_at("east", &usage(), NOW + 30).unwrap();
        assert_eq!(next.as_array().unwrap().len(), 2);
        // Existing readers still see the complete original inode after rename.
        assert_eq!(serde_json::from_reader::<_, Value>(old).unwrap(), first);
        assert_eq!(
            serde_json::from_reader::<_, Value>(File::open(&path).unwrap()).unwrap(),
            next
        );
        assert_eq!(fs::read_dir(&metrics.dir).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn stale_future_and_corrupt_samples_are_discarded() {
        let root = tempfile::tempdir().unwrap();
        let m = Metrics::open(root.path()).unwrap();
        let path = m.path("east");
        let mut samples: Vec<_> = (0..=MAX_POINTS)
            .map(|n| Sample {
                time: NOW - DAY + INTERVAL * n as i64,
                cpu: 1.0,
                ram: 2.0,
            })
            .collect();
        samples.push(Sample {
            time: NOW + 300,
            cpu: 0.0,
            ram: 0.0,
        });
        m.save(&path, &samples).unwrap();
        let points = m.record_at("east", &usage(), NOW).unwrap();
        assert_eq!(points.as_array().unwrap().len(), MAX_POINTS);
        assert_eq!(points[0]["time"], NOW - DAY + INTERVAL);
        assert_eq!(
            m.record_at("east", &Value::Null, NOW + DAY).unwrap(),
            json!([])
        );
        for bad in [b"invalid".to_vec(), vec![b' '; MAX_FILE as usize + 1]] {
            fs::write(&path, bad).unwrap();
            let recovered = m.record("east", &usage()).unwrap();
            assert_eq!(recovered.as_array().unwrap().len(), 1);
            assert_eq!(Metrics::load(&path).unwrap().len(), 1);
        }
    }

    #[test]
    fn incomplete_reads_do_not_create_artificial_zeroes() {
        let root = tempfile::tempdir().unwrap();
        let m = Metrics::open(root.path()).unwrap();
        let first = m.record_at("local", &usage(), NOW).unwrap();
        for pointer in [
            "/host/cpus",
            "/host/memory",
            "/containers/0/cpu",
            "/containers/1/memory",
        ] {
            let mut data = usage();
            *data.pointer_mut(pointer).unwrap() = Value::Null;
            assert_eq!(m.record_at("local", &data, NOW + 60).unwrap(), first);
        }
        let mut data = usage();
        data["containers"] = json!([]);
        data["warnings"] = json!(["Metrics: timeout"]);
        assert_eq!(m.record_at("local", &data, NOW + 60).unwrap(), first);
        data["warnings"] = json!([]);
        let updated = m.record_at("local", &data, NOW + 60).unwrap();
        assert_eq!(updated[1], json!({"time": NOW + 60, "cpu":0.0, "ram":0.0}));
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_history_is_never_followed_or_replaced() {
        let root = tempfile::tempdir().unwrap();
        let m = Metrics::open(root.path()).unwrap();
        let other = root.path().join("elsewhere");
        fs::write(&other, "unchanged").unwrap();
        std::os::unix::fs::symlink(&other, m.path("east")).unwrap();
        assert!(m.record("east", &usage()).is_err());
        assert_eq!(fs::read_to_string(other).unwrap(), "unchanged");
    }
}
