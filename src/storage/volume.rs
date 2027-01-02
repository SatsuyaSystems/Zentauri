//! Docker operations never receive user-provided flags or paths to the host.
use crate::engine;
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::Ipv4Addr;
use uuid::Uuid;

use super::Result;

const MARK: &str = "io.zentauri.creation";
const HELPER: &str =
    "python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e";
const SCRIPT: &str = concat!(
    include_str!("game/world.py"),
    "\n",
    include_str!("helper.py")
);

pub(super) async fn inspect(context: &str, name: &str, marker: Option<&str>) -> Result<String> {
    inspect_volume(context, name, marker, false).await
}

pub(super) async fn inspect_game(context: &str, name: &str) -> Result<String> {
    inspect_volume(context, name, None, true).await
}

async fn inspect_volume(
    context: &str,
    name: &str,
    marker: Option<&str>,
    local_only: bool,
) -> Result<String> {
    if !engine::valid_name(name) {
        return Err("Use an existing Docker volume name.".into());
    }
    let raw = engine::read(
        context,
        &["volume", "inspect", "--format", "{{json .}}", name],
    )
    .await
    .map_err(|_| "Volume not found. Refresh the environment.")?;
    let v: Value = serde_json::from_str(&raw).map_err(|_| "Cannot verify the volume.")?;
    if v["Name"] != name
        || v["Driver"] != "local"
        || !matches!(
            v["Labels"]["io.zentauri.protected"].as_str(),
            None | Some("false" | "")
        )
        || marker.is_some_and(|id| v["Labels"][MARK] != id)
    {
        return Err("Choose an unprotected Docker local volume.".into());
    }
    let opts = &v["Options"];
    if !(opts.is_null()
        || opts.as_object().is_some_and(|o| o.is_empty())
        || (!local_only
            && matches!(opts["type"].as_str(), Some("nfs" | "nfs4" | "cifs"))
            && !opts["o"]
                .as_str()
                .unwrap_or_default()
                .split(',')
                .any(|o| matches!(o.trim(), "bind" | "rbind"))))
    {
        return Err("Host bind mounts and custom mount types are unavailable here.".into());
    }
    Ok(v["CreatedAt"].as_str().unwrap_or_default().to_owned())
}

/// Bind paths here come exclusively from inspected game containers. The
/// ordinary volume APIs never accept paths or run with game privileges.
#[derive(Clone, Copy)]
pub(super) enum Mount<'a> {
    Volume(&'a str),
    GameVolume(&'a str),
    GameBind(&'a str),
}

fn helper(source: Mount<'_>, op: &str, restore_label: Option<&str>) -> Result<Vec<String>> {
    let image = std::env::var("ZENTAURI_STORAGE_HELPER")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| HELPER.to_owned());
    if image.starts_with('-')
        || !image.split_once("@sha256:").is_some_and(|(repo, hash)| {
            !repo.is_empty()
                && repo
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_./:-".contains(&b))
                && hash.len() == 64
                && hash.bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err("Pin ZENTAURI_STORAGE_HELPER to a Python 3.13 image by sha256 digest.".into());
    }
    crate::policy::check_image(&image)?;
    let readonly = matches!(
        op,
        "backup"
            | "list"
            | "read"
            | "chunk"
            | "inspectGame"
            | "inspectApp"
            | "Players"
            | "WorldList"
    );
    let mode = if readonly { ",readonly" } else { "" };
    let mount = match source {
        Mount::Volume(name) | Mount::GameVolume(name) => {
            format!("type=volume,source={name},target=/volume,volume-nocopy{mode}")
        }
        Mount::GameBind(path) => {
            format!("type=bind,source={path},target=/volume,bind-recursive=disabled{mode}")
        }
    };
    let mut args = vec![
        "run",
        "--rm",
        "--interactive",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--cap-add=DAC_OVERRIDE",
        "--security-opt=no-new-privileges:true",
        "--pids-limit=16",
        "--memory=256m",
        "--cpus=1",
        "--label",
        "io.zentauri.protected=true",
        "--log-driver=none",
        "--mount",
        &mount,
        "--entrypoint",
        "python3",
    ];
    let parent_mount;
    if matches!(op, "inspectGame" | "purgeGame" | "inspectApp" | "purgeApp") {
        let Mount::GameBind(path) = source else {
            return Err("Missing game folder.".into());
        };
        let (parent, _) = path.rsplit_once('/').ok_or("Missing parent folder.")?;
        let valid = if matches!(op, "inspectApp" | "purgeApp") {
            super::apps::valid_folder(path)
        } else {
            super::valid_game_folder(path)
        };
        if !valid || parent.matches('/').count() < 2 {
            return Err("Use a dedicated subfolder before removing game data.".into());
        }
        parent_mount =
            format!("type=bind,source={parent},target=/game-parent,bind-recursive=disabled{mode}");
        args.extend(["--mount", &parent_mount]);
    }
    if !readonly {
        args.push("--cap-add=FOWNER");
    }
    let game = !matches!(source, Mount::Volume(_));
    if matches!(op, "restore" | "metadata" | "save")
        || game
            && matches!(
                op,
                "upload"
                    | "writePart"
                    | "mkdir"
                    | "extract"
                    | "copy"
                    | "WorldImport"
                    | "GameOwner"
                    | "GameIcon"
                    | "WorldExport"
            )
    {
        args.push("--cap-add=CHOWN");
    }
    if let Some(label) = restore_label {
        args.extend(["--label", label]);
    }
    args.extend([&image, "-I", "-S", "-B", "-c", SCRIPT, op]);
    if game {
        args.push("game");
        if let Mount::GameBind(path) = source {
            args.push(path);
        }
    }
    Ok(args.into_iter().map(str::to_owned).collect())
}

pub(super) async fn folder_identity(
    app: bool,
    context: &str,
    path: &str,
    apply: Option<&str>,
) -> Result<String> {
    let op = match (app, apply.is_some()) {
        (false, true) => "purgeGame",
        (false, false) => "inspectGame",
        (true, true) => "purgeApp",
        (true, false) => "inspectApp",
    };
    let args = helper(Mount::GameBind(path), op, None)?;
    let (out, _) = engine::run(Some(context), &args, apply, 600).await
        .map_err(|_| "Cannot verify or remove the data folder. Check the storage helper, permissions, symlinks and mount points.")?;
    if apply.is_none() && out.trim().is_empty() {
        return Err("Missing folder identity.".into());
    }
    Ok(out.trim().to_owned())
}

pub(super) fn archive_command(
    context: &str,
    source: Mount<'_>,
    op: &str,
) -> Result<tokio::process::Command> {
    let mut cmd = tokio::process::Command::new("docker");
    cmd.args(["--context", context])
        .args(helper(source, op, None)?)
        .kill_on_drop(true);
    Ok(cmd)
}

pub(super) fn game_restore_command(
    context: &str,
    source: Mount<'_>,
    marker: &str,
    snapshot: &super::archive::Snapshot,
) -> Result<tokio::process::Command> {
    let label = format!("io.zentauri.game-restore={marker}");
    let mut cmd = tokio::process::Command::new("docker");
    cmd.args(["--context", context])
        .args(helper(source, "restore", Some(&label))?)
        .arg(snapshot.size.to_string())
        .arg(&snapshot.sha256)
        .kill_on_drop(true);
    Ok(cmd)
}

pub(super) async fn files(context: &str, name: &str, op: &str, args: &Value) -> Result<Value> {
    mounted_files(context, Mount::Volume(name), op, args).await
}

pub(super) async fn mounted_files(
    context: &str,
    source: Mount<'_>,
    op: &str,
    args: &Value,
) -> Result<Value> {
    let path = args["path"].as_str().ok_or("Select a path.")?;
    if path.len() > 4096
        || !(op == "list" && path.is_empty())
            && path
                .split('/')
                .any(|n| matches!(n, "" | "." | "..") || n.len() > 255 || n.contains('\0'))
    {
        return Err("Invalid volume path.".into());
    }
    if op == "rename"
        && !args["target"].as_str().is_some_and(|n| {
            !matches!(n, "" | "." | "..") && n.len() <= 255 && !n.contains(['/', '\0'])
        })
    {
        return Err("Choose a new file name in the current folder.".into());
    }
    if matches!(op, "upload" | "save" | "writePart")
        && !args["data"].as_str().is_some_and(|s| s.len() <= 1_398_104)
    {
        return Err("Upload a file of at most 1 MiB.".into());
    }
    if let Mount::Volume(name) = source {
        inspect(context, name, None).await?;
    }
    let cmd = helper(source, op, None)?;
    let seconds = if matches!(op, "WorldImport" | "WorldExport") {
        600
    } else {
        120
    };
    let raw=engine::run(Some(context),&cmd,Some(&args.to_string()),seconds).await
        .map_err(|_|"Could not run the file helper. Check volume access, image availability and Docker limits.")?.0;
    let result: Value =
        serde_json::from_str(&raw).map_err(|_| "Unexpected response from the file helper.")?;
    if let Some(msg) = result["error"].as_str() {
        return Err(msg.into());
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Share {
    name: String,
    protocol: String,
    address: Ipv4Addr,
    share: String,
    #[serde(default)]
    readonly: bool,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    domain: String,
    #[serde(default)]
    acknowledge: bool,
}

fn options(s: &Share) -> Result<Value> {
    let mode = if s.readonly { "ro" } else { "rw" };
    let ip = s.address;
    if !engine::valid_name(&s.name)
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_broadcast()
        || s.share.len() > 1024
        || s.share.trim() != s.share
        || s.share.contains([',', '\\'])
        || s.share.chars().any(char::is_control)
        || s.share
            .trim_start_matches('/')
            .split('/')
            .any(|n| matches!(n, "" | "." | ".."))
    {
        return Err("Use a valid name, IPv4 address and remote path.".into());
    }
    match s.protocol.as_str() {
        "nfs" if s.share.starts_with('/') && !s.share.starts_with("//") => Ok(
            json!({"type":"nfs","device":format!(":{}",s.share),"o":format!("addr={ip},nfsvers=4,{mode}")}),
        ),
        "cifs" if !s.share.contains('/') => {
            if !s.acknowledge
                || s.username.is_empty()
                || s.password.is_empty()
                || [&s.username, &s.password, &s.domain]
                    .iter()
                    .any(|f| f.len() > 255 || f.contains(',') || f.chars().any(char::is_control))
            {
                return Err("Provide SMB credentials without commas and acknowledge Docker stores them in volume options.".into());
            }
            let mut opts = format!(
                "addr={ip},vers=3.0,{mode},username={},password={}",
                s.username, s.password
            );
            if !s.domain.is_empty() {
                opts.push_str(&format!(",domain={}", s.domain));
            }
            Ok(json!({"type":"cifs","device":format!("//{ip}/{}",s.share),"o":opts}))
        }
        _ => Err("Use an absolute NFS export path or an SMB share name.".into()),
    }
}

pub(super) async fn create(context: &str, name: &str, share: Option<&Value>) -> Result<()> {
    let options = if let Some(value) = share {
        let s = serde_json::from_value(value.clone())
            .map_err(|_| "Check the protocol, IPv4 address and remote path.")?;
        options(&s)?
    } else {
        json!({})
    };
    let names = engine::read(context, &["volume", "ls", "--format", "{{.Name}}"])
        .await
        .map_err(|_| "Could not check for existing volumes.")?;
    if names.lines().any(|v| v == name) {
        return Err("Choose a new, unused volume name.".into());
    }
    let id = Uuid::new_v4().to_string();
    let body =
        json!({"Name":name,"Driver":"local","DriverOpts":options,"Labels":{(MARK):id}}).to_string();
    // Send JSON to this context's Docker API over stdin. Passwords must not
    // be exposed in process arguments, log output or file-based Compose specs.
    let request = format!(
        "POST /v1.44/volumes/create HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let error = "Cannot create the volume. Check Docker API v1.44 support and mount options.";
    let result = engine::run(Some(context), &["system", "dial-stdio"], Some(&request), 30)
        .await
        .map_err(|_| error)?
        .0;
    if !result.starts_with("HTTP/1.1 201 ") {
        return Err(error.into());
    }
    inspect(context, name, Some(&id)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn network_mounts_accept_only_typed_options() {
        let mut args = json!({"name":"media","protocol":"nfs","address":"192.0.2.1","share":"/projects","readonly":true});
        let make = |args: &Value| options(&serde_json::from_value(args.clone()).unwrap());
        assert_eq!(make(&args).unwrap()["o"], "addr=192.0.2.1,nfsvers=4,ro");
        args["share"] = json!("/data,bind");
        assert!(make(&args).is_err());
        let mut args = json!({"name":"media","protocol":"cifs","address":"192.0.2.2","share":"Shared","username":"u","password":"p"});
        assert!(make(&args).is_err());
        args["acknowledge"] = json!(true);
        assert_eq!(make(&args).unwrap()["device"], "//192.0.2.2/Shared");
        args["password"] = json!("p,bind");
        assert!(make(&args).is_err());
    }
}
