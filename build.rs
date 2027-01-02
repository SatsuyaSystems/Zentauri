// Bundle Vite's output only for standalone builds. A normal debug server reads
// dist/ at request time, so UI development doesn't require Rust rebuilds.
use std::{env, fs, path::PathBuf};
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var_os("CARGO_FEATURE_BUNDLE").is_none() {
        return;
    }
    println!("cargo:rerun-if-changed=dist");
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("dist");
    let mut files: Vec<_> = [
        "index.html",
        "mark.svg",
        "manifest.webmanifest",
        "sw.js",
        "app-icon-180.png",
        "app-icon-192.png",
        "app-icon-512.png",
        "app-maskable-512.png",
    ]
    .iter()
    .map(|name| root.join(name))
    .collect();
    let assets =
        fs::read_dir(root.join("assets")).expect("Run pnpm build before bundling the web UI");
    for entry in assets {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_file() {
            files.push(entry.path())
        }
    }
    files.sort();
    let mut code = String::from("match uri.path() {\n");
    for path in files {
        let mime = match path.extension().and_then(|v| v.to_str()) {
            Some("html") => "text/html; charset=utf-8",
            Some("js") => "text/javascript; charset=utf-8",
            Some("css") => "text/css; charset=utf-8",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            Some("webmanifest") => "application/manifest+json",
            Some("woff2") => "font/woff2",
            _ => continue,
        };
        let url = format!(
            "/{}",
            path.strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        );
        if url == "/index.html" {
            code.push_str("\"/\" | ");
        }
        code.push_str(&format!("{url:?} => ([(header::CONTENT_TYPE, {mime:?})], include_bytes!({path:?}).as_slice()).into_response(),\n"));
    }
    code.push_str("_ => StatusCode::NOT_FOUND.into_response(),\n}");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        code,
    )
    .unwrap();
}
