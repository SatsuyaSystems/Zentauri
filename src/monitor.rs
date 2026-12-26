//! Server-side inventory sampling. Scrapes return an aggregate cache and never
//! launch Docker processes or expose individual workload names.
use crate::{Shared, field};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    sync::Mutex,
    time::Duration,
};
use subtle::ConstantTimeEq;

pub struct Monitor {
    pub contexts: Vec<String>,
    key: Option<[u8; 32]>,
    samples: Mutex<BTreeMap<String, Reading>>,
}

#[derive(Default)]
struct Reading {
    at: i64,
    up: bool,
    issues: BTreeSet<&'static str>,
    gauges: BTreeMap<&'static str, f64>,
}

impl Reading {
    fn new(snapshot: Option<&Value>) -> Self {
        let mut sample = Self {
            at: jiff::Timestamp::now().as_second(),
            ..Self::default()
        };
        let Some(snapshot) = snapshot else {
            sample.issues.insert("offline");
            return sample;
        };
        sample.up = true;
        let items = snapshot["containers"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let running = items.iter().filter(|c| c["state"] == "running").count();
        let unhealthy = items
            .iter()
            .filter(|c| {
                field(c, "status").contains("(unhealthy)")
                    || matches!(field(c, "state"), "restarting" | "dead")
            })
            .count();
        if unhealthy > 0 {
            sample.issues.insert("unhealthy");
        }
        sample.gauges.insert("containers", items.len() as f64);
        sample.gauges.insert("containers_running", running as f64);
        sample
            .gauges
            .insert("containers_unhealthy", unhealthy as f64);
        let capacity = snapshot["host"]["memory"].as_f64().unwrap_or_default();
        let cores = snapshot["host"]["cpus"].as_f64().unwrap_or_default();
        if snapshot["warnings"]
            .as_array()
            .is_some_and(|list| !list.is_empty())
            || capacity <= 0.0
            || cores <= 0.0
        {
            sample.issues.insert("partial");
        } else {
            let cpu = items.iter().filter_map(|c| c["cpu"].as_f64()).sum::<f64>() / (100.0 * cores);
            let memory = items
                .iter()
                .filter_map(|c| c["memory"].as_f64())
                .sum::<f64>();
            sample.gauges.insert("container_cpu_ratio", cpu);
            sample.gauges.insert("container_memory_bytes", memory);
            sample.gauges.insert("host_memory_bytes", capacity);
            if memory / capacity >= 0.9 {
                sample.issues.insert("high-memory");
            }
            if cpu >= 0.9 {
                sample.issues.insert("high-cpu");
            }
        }
        sample
    }
}

fn selected(list: &str) -> Result<Vec<String>, String> {
    let mut contexts = BTreeSet::new();
    if list.trim().is_empty() {
        return Ok(vec![]);
    }
    for item in list.split(',').map(str::trim) {
        if item.len() > 255
            || !item
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            || !item
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            || contexts.len() >= 64
        {
            return Err(
                "ZENTAURI_MONITOR_CONTEXTS requires up to 64 comma-separated context names.".into(),
            );
        }
        contexts.insert(item.to_owned());
    }
    Ok(contexts.into_iter().collect())
}

impl Monitor {
    pub fn open() -> Result<Self, String> {
        let contexts = selected(&env::var("ZENTAURI_MONITOR_CONTEXTS").unwrap_or_default())?;
        let key = if let Some(path) = env::var_os("ZENTAURI_METRICS_TOKEN_FILE") {
            let raw = fs::read_to_string(path).map_err(|_| "Cannot read the metrics token.")?;
            let key = raw.trim_end_matches(['\r', '\n']);
            if !(32..=1024).contains(&key.len())
                || !key.bytes().all(|b| b.is_ascii_graphic())
                || contexts.is_empty()
            {
                return Err(
                    "Monitoring needs at least one context and a private 32–1024 character token."
                        .into(),
                );
            }
            Some(Sha256::digest(key).into())
        } else {
            None
        };
        Ok(Self {
            contexts,
            key,
            samples: Mutex::default(),
        })
    }

    fn observe(&self, context: &str, next: Reading) -> Option<(String, bool)> {
        let mut samples = self.samples.lock().ok()?;
        let changed = samples
            .get(context)
            .map_or(!next.issues.is_empty(), |prior| prior.issues != next.issues);
        let signal = changed.then(|| {
            if next.issues.is_empty() {
                ("healthy".into(), true)
            } else {
                (
                    next.issues.iter().copied().collect::<Vec<_>>().join("+"),
                    false,
                )
            }
        });
        samples.insert(context.into(), next);
        signal
    }

    fn render(&self, headers: &HeaderMap) -> Result<String, StatusCode> {
        let key = self.key.ok_or(StatusCode::NOT_FOUND)?;
        let mut auth = headers.get_all(header::AUTHORIZATION).iter();
        let secret = auth
            .next()
            .and_then(|v| v.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        let supplied: [u8; 32] = Sha256::digest(secret).into();
        if auth.next().is_some() || !bool::from(key.ct_eq(&supplied)) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let samples = self
            .samples
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let mut all: BTreeMap<&str, String> = BTreeMap::new();
        for (context, value) in &*samples {
            for (name, n) in [
                ("engine_up", if value.up { 1.0 } else { 0.0 }),
                ("sample_timestamp_seconds", value.at as f64),
            ]
            .into_iter()
            .chain(value.gauges.iter().map(|(k, v)| (*k, *v)))
            {
                let text = format!("zentauri_{name}{{context=\"{context}\"}} {n}\n");
                all.entry(name).or_default().push_str(&text);
            }
        }
        let mut body = format!(
            "# TYPE zentauri_monitored_contexts gauge\nzentauri_monitored_contexts {}\n",
            self.contexts.len()
        );
        for (name, values) in all {
            body.push_str(&format!("# TYPE zentauri_{name} gauge\n{values}"));
        }
        Ok(body)
    }
}

pub async fn endpoint(State(app): State<Shared>, headers: HeaderMap) -> Response {
    match app.monitor.render(&headers) {
        Ok(body) => (
            [(
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            )],
            body,
        )
            .into_response(),
        Err(status) => status.into_response(),
    }
}

pub async fn run(app: Shared, mut stopping: tokio::sync::watch::Receiver<bool>) {
    if app.monitor.contexts.is_empty() {
        return;
    }
    loop {
        tokio::select! {
            _=stopping.changed()=>return,
            _=tokio::time::sleep(Duration::from_secs(60))=>{}
        }
        if app.access(|a| a.setup_required()).await {
            continue;
        }
        for context in &app.monitor.contexts {
            let data = tokio::select! {
                _=stopping.changed()=>return,
                result=app.inventory(context)=>result
            };
            let reading = Reading::new(data.as_ref().ok());
            if let Some((status, healthy)) = app.monitor.observe(context, reading) {
                let op = if healthy {
                    "monitor.recovered"
                } else {
                    "monitor.alert"
                };
                crate::integrations::notify(
                    app.root(),
                    &format!("Zentauri · {context} · {status}"),
                )
                .await;
                app.log("Monitoring", op, context, &status, healthy, "scheduler")
                    .await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_explicit_safe_names_are_monitored() {
        assert_eq!(selected("west,east,west").unwrap(), vec!["east", "west"]);
        for v in ["-a", "context\"", "prod,", "*", "/tmp/test"] {
            assert!(selected(v).is_err());
        }
        assert!(selected("").unwrap().is_empty());
    }
    #[test]
    fn alerts_are_transitions_and_metrics_are_private_and_aggregate() {
        let token = "A".repeat(32);
        let mut monitor = Monitor {
            contexts: vec!["east".into()],
            key: None,
            samples: Mutex::default(),
        };
        let mut headers = HeaderMap::new();
        assert_eq!(monitor.render(&headers), Err(StatusCode::NOT_FOUND));
        monitor.key = Some(Sha256::digest(&token).into());
        assert_eq!(monitor.render(&headers), Err(StatusCode::UNAUTHORIZED));
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {token}").parse().unwrap(),
        );
        let data = json!({"host":{"memory":1024,"cpus":2},"containers":[{"name":"hidden","state":"running","cpu":50,"memory":512}]});
        assert!(monitor.observe("east", Reading::new(Some(&data))).is_none());
        let text = monitor.render(&headers).unwrap();
        assert!(!text.contains("hidden"));
        assert!(text.contains("zentauri_container_cpu_ratio{context=\"east\"} 0.25"));
        assert_eq!(
            monitor.observe("east", Reading::new(None)),
            Some(("offline".into(), false))
        );
        assert!(monitor.observe("east", Reading::new(None)).is_none());
        assert_eq!(
            monitor.observe("east", Reading::new(Some(&data))),
            Some(("healthy".into(), true))
        );
        headers.append(header::AUTHORIZATION, "Bearer xyz".parse().unwrap());
        assert_eq!(monitor.render(&headers), Err(StatusCode::UNAUTHORIZED));
    }
}
