//! Use the image's bundled RCON client. Credentials and RCON ports stay inside Docker.
use super::*;

fn player(name: &str) -> bool {
    (1..=16).contains(&name.len()) && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

pub(super) fn command(args: &Value) -> Result<String> {
    let kind = args["kind"].as_str().ok_or("Select a console action.")?;
    match kind {
        "list" => Ok("list".into()),
        "whitelist" => Ok("whitelist list".into()),
        "bans" => Ok("banlist players".into()),
        "command" => {
            let cmd = args["command"].as_str().ok_or("Enter a server command.")?;
            let cmd = cmd
                .trim_matches(' ')
                .strip_prefix('/')
                .unwrap_or(cmd.trim_matches(' '));
            if cmd.len() > 512
                || !cmd.starts_with(|c: char| c.is_ascii_alphabetic())
                || cmd.chars().any(char::is_control)
            {
                return Err("Enter a single server command of up to 512 bytes.".into());
            }
            Ok(cmd.into())
        }
        "kick" | "ban" | "pardon" | "allow" | "unallow" | "op" | "deop" => {
            let name = args["player"]
                .as_str()
                .filter(|n| player(n))
                .ok_or("Enter a valid Java player name.")?;
            let action = match kind {
                "allow" => "whitelist add",
                "unallow" => "whitelist remove",
                _ => kind,
            };
            Ok(format!("{action} {name}"))
        }
        _ => Err("Unknown console action.".into()),
    }
}

pub(super) async fn send(context: &str, server: &Server, cmd: &str) -> Result<String> {
    if server.game != "java" || !server.running {
        return Err("Start a Minecraft Java server and wait for RCON to be ready.".into());
    }
    // A single argv value prevents flags inside a server command reaching rcon-cli.
    let response = engine::read(context, &["exec", &server.id, "rcon-cli", cmd])
        .await
        .map_err(|_| "RCON unavailable. Check the server logs, wait for startup and verify the image has RCON enabled.")?;
    Ok(response
        .chars()
        .take(16384)
        .collect::<String>()
        .trim()
        .to_owned())
}

pub(super) fn players(text: &str) -> Vec<&str> {
    let Some((_, names)) = text.rsplit_once(':') else {
        return vec![];
    };
    names
        .split(',')
        .map(str::trim)
        .filter(|n| player(n))
        .take(1000)
        .collect()
}

pub(super) async fn action(context: &str, server: &Server, args: &Value) -> Result<Value> {
    if args["kind"] == "logs" && server.game == "java" {
        return engine::action(
            context,
            "container.logs",
            &json!({"id":server.id,"tail":100}),
        )
        .await;
    }
    let cmd = command(args)?;
    let output = send(context, server, &cmd).await?;
    let online = if cmd == "list" {
        players(&output)
    } else {
        vec![]
    };
    Ok(json!({"output":output, "players":online}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_server_command_per_call() {
        for cmd in [
            "",
            "--help",
            "/-p",
            "list\nstop",
            "say hi\0",
            "say\tmessage",
        ] {
            assert!(command(&json!({"kind":"command","command":cmd})).is_err());
        }
        for name in [
            "@a",
            "foo bar",
            "foo\nstop",
            "--version",
            "01234567890123456",
        ] {
            assert!(command(&json!({"kind":"ban","player":name})).is_err());
        }
        assert_eq!(
            command(&json!({"kind":"allow","player":"Ada_1"})).unwrap(),
            "whitelist add Ada_1"
        );
        assert_eq!(
            command(&json!({"kind":"command","command":"/say Server restart soon"})).unwrap(),
            "say Server restart soon"
        );
        assert_eq!(
            players("There are 2 of a max of 10 players online: Alice, Bob_1"),
            ["Alice", "Bob_1"]
        );
        assert!(players("There are 0 players online: ").is_empty());
    }
}
