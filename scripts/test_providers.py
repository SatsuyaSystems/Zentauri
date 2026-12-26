"""Render only the shipped OIDC templates. No daemon, IdP or secrets required."""

import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PROFILES = ROOT / "ops/providers"
TENANT = "33333333-3333-4333-8333-333333333333"
CLIENT = "44444444-4444-4444-8444-444444444444"
CASES = {
    "keycloak": (dict(KEYCLOAK_HOST="sso.example.invalid:9443/auth", KEYCLOAK_REALM="platform"),
                 "https://sso.example.invalid:9443/auth/realms/platform", "openid email profile",
                 "/zentauri/readers", "/zentauri/operators"),
    "entra": (dict(ENTRA_TENANT_ID=TENANT), f"https://login.microsoftonline.com/{TENANT}/v2.0",
              "openid email profile", "11111111-1111-4111-8111-111111111111",
              "22222222-2222-4222-8222-222222222222"),
    "okta": (dict(OKTA_DOMAIN="org.example.invalid"), "https://org.example.invalid",
             "openid email profile groups", "Zentauri-Readers", "Zentauri-Operators"),
}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def verify(work):
    home = Path(work)
    plugin = Path.home() / ".docker/cli-plugins/docker-compose"
    if plugin.is_file():
        plugins = home / ".docker/cli-plugins"
        plugins.mkdir(parents=True)
        (plugins / plugin.name).symlink_to(plugin)
    env = dict(PATH=os.defpath, HOME=work)
    site = home / "site.env"
    template = (PROFILES / "site.env.example").read_text()
    issuers = set()
    for name, (inputs, issuer, scopes, readers, operators) in CASES.items():
        cmd = ["docker", "compose", "--env-file", site, "--env-file", PROFILES / (name + ".env"),
               "-f", "compose.yaml", "-f", "compose.https.yaml", "-f", "compose.oidc.yaml",
               "config", "--format", "json"]
        fields = dict(inputs, ZENTAURI_OIDC_CLIENT=CLIENT, ZENTAURI_EMAIL_DOMAIN="example.invalid",
                      ZENTAURI_ORIGIN="https://console.example.invalid:9443")
        # Only fill documented blanks. An incomplete profile must fail before startup.
        for omitted in [*fields, None]:
            values = template
            for key, value in fields.items():
                if key != omitted:
                    values = values.replace(f"\n{key}=\n", f"\n{key}={value}\n")
            site.write_text(values)
            run = subprocess.run(cmd, cwd=ROOT, env=env, text=True, capture_output=True, timeout=15)
            if omitted:
                check(run.returncode and omitted in run.stderr, f"{name} must require {omitted}")
        check(run.returncode == 0, f"{name} Compose rendering failed. {run.stderr}")
        services = json.loads(run.stdout)["services"]
        state = next(v for v in services["zentauri"]["volumes"] if v["target"] == "/data")
        check(state["type"] == "bind" and state["source"] == "/srv/zentauri" and not state.get("read_only"),
              f"{name} incorrect application data mount")
        tls = next(v for v in services["gateway"]["volumes"] if v["target"] == "/run/tls")
        check(tls["read_only"] and tls["source"] == "/srv/zentauri-private/tls",
              f"{name} incorrect TLS mount")
        oidc = services["oidc"]
        options = dict(flag.split("=", 1) for flag in oidc["command"])
        expected = {
            "--provider": "oidc", "--client-id": CLIENT, "--oidc-issuer-url": issuer,
            "--redirect-url": "https://console.example.invalid:9443/oauth2/callback",
            "--email-domain": "example.invalid", "--scope": scopes, "--oidc-groups-claim": "groups",
            "--cookie-secure": "true", "--code-challenge-method": "S256",
            "--insecure-oidc-skip-nonce": "false", "--set-xauthrequest": "true",
            "--client-secret-file": "/run/identity/client-secret",
            "--cookie-secret-file": "/run/identity/cookie-secret",
        }
        check(expected.items() <= options.items(), f"{name} incorrect OAuth2 Proxy settings")
        check(not {"--client-secret", "--cookie-secret", "--insecure-oidc-allow-unverified-email",
                   "--insecure-oidc-skip-issuer-verification", "--ssl-insecure-skip-verify"} & options.keys(),
              f"{name} unexpected secret or unsafe flag")
        for service, files in [("oidc", ["client-secret", "cookie-secret"]),
                               ("gateway", ["proxy-header.conf"]),
                               ("zentauri", ["proxy-secret", "groups.json"])]:
            mounted = {v["target"]: v for v in services[service]["volumes"]}
            for filename in files:
                mount = mounted["/run/identity/" + filename]
                check(mount["read_only"] and mount["source"] == "/srv/zentauri-private/identity/" + filename,
                      f"{name} incorrect {filename} mount")
        mapping = json.loads((PROFILES / (name + ".groups.json")).read_text())
        check(set(mapping) == {"issuer", "groups"}
              and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.+_@-]{0,63}", mapping["issuer"])
              and mapping["issuer"] not in issuers, f"{name} invalid or duplicate provider label")
        issuers.add(mapping["issuer"])
        check(mapping["groups"] == {readers: "Readers", operators: "Platform operators"},
              f"{name} unexpected team mapping")
        print(f"PASS  {name} issuer, callback, scopes, claims, file mounts, team map and missing settings")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="zentauri-profiles-") as work:
        verify(work)
