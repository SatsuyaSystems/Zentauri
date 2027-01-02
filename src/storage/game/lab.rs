//! Administrator-only operations, addressed by immutable container ID and game mount key.
use super::*;

fn user(args: &Value) -> Result<&str> {
    args["player"]
        .as_str()
        .filter(|s| {
            (1..=16).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        })
        .ok_or_else(|| "Choose an online Java player.".into())
}

fn replace_item(args: &Value) -> Result<String> {
    let player = user(args)?;
    if args["confirm"] != player {
        return Err("Type the player name to replace an inventory slot.".into());
    }
    let slot = args["slot"]
        .as_u64()
        .filter(|s| *s < 9)
        .ok_or("Choose a hotbar slot.")?;
    let item = args["item"]
        .as_str()
        .filter(|s| {
            (1..=64).contains(&s.len())
                && s.bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
        })
        .ok_or("Enter a Minecraft item ID without a namespace.")?;
    let count = args["count"]
        .as_u64()
        .filter(|n| (1..=64).contains(n))
        .ok_or("Choose 1–64 items.")?;
    Ok(format!(
        "item replace entity {player} hotbar.{slot} with minecraft:{item} {count}"
    ))
}

async fn sample(server: &Server, args: &Value) -> Result<Value> {
    let online = console::send("default", server, "list").await?;
    let players = console::players(&online);
    // Plugin command output is server-specific. Keep replies intact so that
    // unsupported commands are distinguishable from low tick rates.
    let mut replies = json!({"players":players,"list":online});
    let commands = if args["player"].as_str().is_some_and(|p| !p.is_empty()) {
        let p = user(args)?;
        if !players.contains(&p) {
            return Err("That player is no longer online.".into());
        }
        vec![
            ("ping", format!("ping {p}")),
            ("position", format!("data get entity {p} Pos")),
            ("inventory", format!("data get entity {p} Inventory")),
        ]
    } else {
        vec![
            ("tps", "tps".to_owned()),
            ("mspt", "mspt".to_owned()),
            ("ticks", "tick query".to_owned()),
        ]
    };
    for (field, cmd) in commands {
        replies[field] = json!(console::send("default", server, &cmd).await?);
    }
    Ok(replies)
}

pub(crate) async fn lab(root: &Path, op: &str, args: &Value) -> Result<Value> {
    let context = "default";
    let id = args["container"]
        .as_str()
        .filter(|s| engine::full_id(s))
        .ok_or(CHANGED)?;
    let server = Server::inspect(context, id).await?;
    server.check(args)?;
    if server.game != "java" {
        return Err("Choose a Minecraft Java server.".into());
    }
    if op == "runtime6.sample" {
        return sample(&server, args).await;
    }
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    crate::resilience::verify(context, &json!({"ids":[id]})).await?;
    if op == "runtime6.item" {
        let command = replace_item(args)?;
        let online = console::send(context, &server, "list").await?;
        if !console::players(&online).contains(&user(args)?) {
            return Err("That player is no longer online.".into());
        }
        return Ok(json!({"output":console::send(context,&server,&command).await?}));
    }
    server.confirm(args)?;
    server.require_stopped(context, None).await?;
    let dir = archive::game_folder(root)?;
    let selected_file = match op {
        "runtime6.player" => {
            let selected = engine::name(args, "region")?;
            let valid = selected
                .strip_suffix(".dat")
                .is_some_and(|id| Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id));
            if args["confirmRegion"] != selected
                || !valid
                || args["world"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.len() > 48)
            {
                return Err("Confirm the exact player data file and world.".into());
            }
            Some(archive::verified(&dir, context, &server.key, engine::name(args, "id")?).await?)
        }
        "runtime6.region" => {
            let selected = engine::name(args, "region")?;
            if args["confirmRegion"] != selected
                || selected.len() > 32
                || !selected.starts_with("r.")
                || !selected.ends_with(".mca")
                || args["world"]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.len() > 48)
            {
                return Err("Confirm the exact region file and world.".into());
            }
            Some(archive::verified(&dir, context, &server.key, engine::name(args, "id")?).await?)
        }
        "runtime6.icon"
            if args["png"]
                .as_str()
                .is_some_and(|s| s.len() <= 65536 && s.starts_with("iVBORw0KGgo")) =>
        {
            None
        }
        _ => return Err("Use a 64 × 64 PNG smaller than 48 KiB.".into()),
    };
    let previous = archive::capture(&dir, context, &server.key, None, server.mount()).await?;
    let current = Server::inspect(context, id).await?;
    current.check(args)?;
    current.confirm(args)?;
    current.require_stopped(context, None).await?;
    crate::resilience::verify(context, &json!({"ids":[id]})).await?;
    if let Some((snapshot, source)) = selected_file {
        let selection =
            json!({"world":args["world"],"region":args["region"],"player":op=="runtime6.player"});
        restore_world(context, &current, args, &snapshot, source, Some(&selection)).await?;
    } else {
        volume::mounted_files(
            context,
            current.mount(),
            "GameIcon",
            &json!({"path":"server-icon.png","png":args["png"]}),
        )
        .await?;
    }
    Ok(json!({"previous":previous}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inventory_replacements_target_one_confirmed_hotbar_slot() {
        let mut a =
            json!({"player":"Bob_01","confirm":"Bob_01","slot":2,"item":"iron_pickaxe","count":1});
        assert_eq!(
            replace_item(&a).unwrap(),
            "item replace entity Bob_01 hotbar.2 with minecraft:iron_pickaxe 1"
        );
        for (k, v) in [
            ("player", json!("@a")),
            ("confirm", json!("")),
            ("slot", json!(9)),
            ("item", json!("stone\nstop")),
            ("count", json!(65)),
        ] {
            let old = a[k].take();
            a[k] = v;
            assert!(replace_item(&a).is_err());
            a[k] = old;
        }
    }
}
