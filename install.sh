#!/usr/bin/env bash
# Zentauri • interactive Linux installer. Keep the final call last for curl | bash.
set -Eeuo pipefail
umask 077

compose_template() {
  cat <<'ZENTAURI_COMPOSE'
name: zentauri
services:
  zentauri:
    image: ghcr.io/satsuyasystems/zentauri:stable
    pull_policy: missing
    ports:
      - "${ZENTAURI_HOST_IP:-127.0.0.1}:${ZENTAURI_HOST_PORT:-7878}:7878"
    environment:
      ZENTAURI_DISTRIBUTION: ghcr-v1
      ZENTAURI_MANAGE_HOME: "1"
      ZENTAURI_LOCAL_VAULT: "1"
      ZENTAURI_MONITOR_CONTEXTS: ${ZENTAURI_MONITOR_CONTEXTS-default}
      ZENTAURI_MAINTENANCE: ${ZENTAURI_MAINTENANCE:-0}
      ZENTAURI_SECURE_COOKIE: ${ZENTAURI_SECURE_COOKIE:-0}
      ZENTAURI_GIT_ONLY: ${ZENTAURI_GIT_ONLY:-0}
      ZENTAURI_REGISTRIES: ${ZENTAURI_REGISTRIES:-}
      ZENTAURI_REQUIRE_LIMITS: ${ZENTAURI_REQUIRE_LIMITS:-0}
      ZENTAURI_RESTRICT_COMPOSE: ${ZENTAURI_RESTRICT_COMPOSE:-0}
    volumes:
      - type: bind
        source: ${ZENTAURI_HOME_DIR:-/srv/zentauri/network}/control
        target: /run/zentauri-home
      - type: bind
        source: /srv/zentauri
        target: /data
        bind:
          create_host_path: false
      - type: bind
        source: /var/run/docker.sock
        target: /var/run/docker.sock
        bind:
          create_host_path: false
    restart: unless-stopped
    init: true
    read_only: true
    tmpfs:
      - /tmp:rw,noexec,nosuid,nodev,size=128m
      # Only the companion mounts the TLS identity.
      - /data/network:ro,noexec,nosuid,nodev,size=64k,mode=000
    stop_grace_period: 12m
    pids_limit: 512
    logging:
      driver: local
      options:
        max-size: "10m"
        max-file: "3"
    security_opt:
      - no-new-privileges:true
    cap_drop: [ALL]
ZENTAURI_COMPOSE
}

fail() { printf '\n%sInstallation stopped%s  %s\n' "$purple" "$reset" "$*" >&2; exit 1; }
step() { printf '\n%s%s%s  %s\n' "$purple" "$1" "$reset" "$2"; }
ask() {
  printf '  %s [%s]  ' "$1" "$2" >&3
  IFS= read -r reply <&3 || fail 'Input closed.'
  [[ -n $reply ]] || reply=$2
}
yes_no() {
  while :; do
    ask "$1" "$2"
    case "$reply" in
      y|Y|yes|YES|1) reply=1; return ;;
      n|N|no|NO|0) reply=0; return ;;
      *) printf '  Choose y or n.\n' >&3 ;;
    esac
  done
}
valid_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && (( 10#$1 <= 65535 )); }
ipv4() {
  local octet parts
  [[ $1 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  IFS=. read -ra parts <<<"$1"
  for octet in "${parts[@]}"; do
    [[ $octet == 0 || $octet != 0* ]] && (( 10#$octet < 256 )) || return 1
  done
}
valid_list() {
  local item items host label labels
  [[ $1 != ,* && $1 != *, && $1 != *,,* ]] || return 1
  IFS=, read -ra items <<<"$1"
  (( ${#items[@]} <= 64 )) || return 1
  for item in "${items[@]}"; do
    if [[ $2 == contexts ]]; then
      [[ $item =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$ ]] || return 1
    else
      host=${item%%:*}
      [[ $item == "$host" ]] || valid_port "${item#*:}" || return 1
      [[ $host =~ ^[a-zA-Z0-9.-]{1,253}$ && $host != .* && $host != *. && $host != *..* ]] || return 1
      IFS=. read -ra labels <<<"$host"
      for label in "${labels[@]}"; do
        [[ ${#label} -le 63 && $label != -* && $label != *- ]] || return 1
      done
    fi
  done
}
customize() {
  step '01 / Network' 'Press Enter to keep a default.'
  printf '  Use 127.0.0.1 for local access. 0.0.0.0 publishes on every IPv4 interface.\n'
  while :; do
    ask 'HTTP bind address' "$bind"
    if ipv4 "$reply"; then bind=$reply; break; fi
    printf '  Enter a valid IPv4 address.\n'
  done
  while :; do
    ask 'Host port' "$port"
    if valid_port "$reply"; then port=$reply; break; fi
    printf '  Enter a port from 1 to 65535.\n'
  done
  printf '  ZENTAURI_SECURE_COOKIE requires a working HTTPS reverse proxy for sign-in.\n'
  yes_no 'Use HTTPS-only cookies' n; secure=$reply
  printf '  ZENTAURI_HOME_DIR stores home settings and certificates. Home access starts disabled.\n'
  printf '  Use the default or a new dedicated directory directly under /srv.\n'
  while :; do
    ask 'Home directory' "$home_dir"
    if [[ $reply == "$data/network" || ( $reply =~ ^/srv/[a-zA-Z0-9][a-zA-Z0-9_-]*$ && $reply != "$data" && ! -e $reply && ! -L $reply ) ]]; then
      home_dir=$reply; break
    fi
    printf '  Choose a new, unused /srv directory or press Enter.\n'
  done
  step '02 / Monitoring' 'ZENTAURI_MONITOR_CONTEXTS'
  while :; do
    ask 'Docker contexts, comma separated, or "-" to disable' default
    if [[ $reply == - ]]; then contexts=''; break; fi
    if valid_list "$reply" contexts; then contexts=$reply; break; fi
    printf '  Use up to 64 names without spaces. Example: default,lab\n'
  done
  step '03 / Policies' 'Restrictions also disable in-app controller updates.'
  yes_no 'ZENTAURI_GIT_ONLY · Require Git deployments' n; git_only=$reply
  yes_no 'ZENTAURI_REQUIRE_LIMITS · Require CPU and memory limits' n; limits=$reply
  yes_no 'ZENTAURI_RESTRICT_COMPOSE · Restrict privileged Compose options' n; restrict=$reply
  while :; do
    ask 'ZENTAURI_REGISTRIES · Allowed hosts, e.g. docker.io,ghcr.io' '-'
    if [[ $reply == - ]]; then registries=''; break; fi
    if valid_list "$reply" registries; then registries=$reply; break; fi
    printf '  Use registry hostnames with optional ports, no URLs. "-" allows all.\n'
  done
}

write_env() {
  cat <<EOF
# Edit these settings, then run docker compose up -d --wait.
ZENTAURI_HOST_IP=$bind
ZENTAURI_HOST_PORT=$port
ZENTAURI_HOME_DIR=$home_dir
ZENTAURI_MONITOR_CONTEXTS=$contexts
ZENTAURI_SECURE_COOKIE=$secure
ZENTAURI_GIT_ONLY=$git_only
ZENTAURI_REQUIRE_LIMITS=$limits
ZENTAURI_RESTRICT_COMPOSE=$restrict
ZENTAURI_REGISTRIES=$registries
# Maintenance requires an existing administrator.
ZENTAURI_MAINTENANCE=0
EOF
}

install_zentauri() {
  local purple='' reset='' reply mode bind=127.0.0.1 port=7878 secure=0 contexts=default
  local git_only=0 limits=0 restrict=0 registries='' data=/srv/zentauri home_dir=/srv/zentauri/network
  local config="$HOME/.config/zentauri" project=zentauri image=ghcr.io/satsuyasystems/zentauri:stable
  local existing url restore_source='' snapshot='' passphrase=''
  local -a root=()
  if [[ -t 1 && -z ${NO_COLOR:-} ]]; then purple=$'\033[1;95m'; reset=$'\033[0m'; fi
  [[ $# == 0 ]] || fail 'Usage: bash install.sh'
  exec 3<>/dev/tty || fail 'Run the installer in an interactive terminal.'
  printf '\n%s  Z E N T A U R I%s     Docker management  /  Stable\n\n' "$purple" "$reset"
  [[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail 'This release requires Linux x86-64.'
  command -v docker >/dev/null || fail 'Install Docker Engine and the Compose plugin first.'
  [[ -S /var/run/docker.sock ]] || fail 'The local Docker socket is unavailable.'
  unset DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_API_VERSION DOCKER_DEFAULT_PLATFORM
  export DOCKER_HOST=unix:///var/run/docker.sock
  unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_PROFILES COMPOSE_REMOVE_ORPHANS
  unset ZENTAURI_HOST_IP ZENTAURI_HOST_PORT ZENTAURI_HOME_DIR ZENTAURI_MONITOR_CONTEXTS
  unset ZENTAURI_SECURE_COOKIE ZENTAURI_MAINTENANCE ZENTAURI_GIT_ONLY ZENTAURI_REQUIRE_LIMITS
  unset ZENTAURI_RESTRICT_COMPOSE ZENTAURI_REGISTRIES
  docker info >/dev/null 2>&1 || fail 'Check Docker Engine and your permission to use the local Docker socket.'
  docker compose up --help | grep -- '--wait-timeout' >/dev/null || fail 'Install a recent Docker Compose v2 plugin with --wait-timeout.'
  existing=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  [[ -z $existing ]] || fail 'This Compose project already exists. Use Update Center or the existing Compose file.'
  [[ ! -e $data && ! -L $data ]] || fail "Existing $data detected. Keep your data and follow the migration guide."
  [[ ! -e $config && ! -L $config ]] || fail "Existing $config detected. No settings changed."
  if (( EUID != 0 )); then
    command -v sudo >/dev/null || fail 'sudo is needed to create the private data directory.'
    root=(sudo)
  fi
  printf '  1  Normal   Local dashboard, port 7878, default policies\n  2  Custom   Network, monitoring and deployment policies\n  3  Restore  Offline recovery on a fresh machine\n\n'
  while :; do
    ask 'Installation' 1
    case "$reply" in
      1|normal|Normal) mode=Normal; break ;;
      2|custom|Custom) mode=Custom; customize; break ;;
      3|restore|Restore)
        mode=Restore
        printf '  Only restore a trusted full controller archive. Its administrators and tasks regain Docker access.\n'
        printf '  The source must be readable by root and remain unchanged during recovery.\n'
        ask 'Verified local controller image (use docker load first)' 'zentauri:6.0.0'
        [[ $reply =~ ^(ghcr.io/satsuyasystems/)?zentauri:[a-zA-Z0-9._-]+$ ]] || fail 'Use a tagged Zentauri controller image.'
        image=$reply
        docker image inspect "$image" >/dev/null || fail 'Load the matching controller image before offline recovery.'
        ask 'Absolute repository path or verified staging directory' '/srv/zentauri-restore'
        [[ $reply =~ ^(/[a-zA-Z0-9_.-]+)+$ && $(realpath -e -- "$reply") == "$reply" && -d $reply ]] ||
          fail 'Use an existing absolute path without links, spaces or relative components.'
        restore_source=$reply
        [[ $data != "$restore_source"/* ]] || fail 'Provide a separate source directory.'
        yes_no 'Is this an encrypted Archive Center repository' y
        if [[ $reply == 1 ]]; then
          ask 'Full snapshot ID' ''
          [[ $reply =~ ^[0-9a-f]{64}$ ]] || fail 'Supply the full 64-character snapshot ID.'
          snapshot=$reply
        fi
        ask 'Type RESTORE to trust this source and restore its accounts' ''
        [[ $reply == RESTORE ]] || fail 'Recovery cancelled.'
        break ;;
      *) printf '  Choose 1, 2 or 3.\n' ;;
    esac
  done
  step 'Review' "$mode installation"
  printf '  %-20s%s\n' Image "$image" Dashboard "$bind:$port" Data "$data" 'Home identity' "$home_dir" 'Compose files' "$config" Monitoring "${contexts:-off}" Registries "${registries:-all}"
  printf '  HTTPS cookies %s   Git only %s   Require limits %s   Restrict Compose %s\n' "$secure" "$git_only" "$limits" "$restrict"
  printf '\n  Zentauri receives full control of the local Docker host.\n'
  if [[ $bind != 127.* ]]; then
    printf '  Warning: HTTP is reachable beyond localhost. Protect the port with a firewall and TLS.\n'
    yes_no 'Publish on this address' n
    [[ $reply == 1 ]] || { printf '  Cancelled.\n'; return 0; }
  fi
  yes_no 'Install and start Zentauri' y
  [[ $reply == 1 ]] || { printf '  Cancelled.\n'; return 0; }
  step '1 / 3' 'Checking Compose and controller image'
  temp=$(mktemp -d /tmp/zentauri-install.XXXXXXXX)
  trap 'rm -f -- "$temp/compose.yaml" "$temp/.env"; rmdir -- "$temp"' EXIT
  compose_template > "$temp/compose.yaml"
  if [[ $mode == Restore ]]; then
    sed -i "s|^    image: .*|    image: $image|" "$temp/compose.yaml"
  fi
  write_env > "$temp/.env"
  local -a preview=(docker compose --env-file "$temp/.env" -p "$project" -f "$temp/compose.yaml")
  [[ $("${preview[@]}" config --images) == "$image" ]] || fail 'Unexpected image in the Compose configuration.'
  if [[ $mode == Restore ]]; then
    set +x
    if [[ -n $snapshot ]]; then
      printf '  Archive passphrase  ' >&3
      IFS= read -rs passphrase <&3 || fail 'Input closed.'
      printf '\n' >&3
      [[ -n $passphrase ]] || fail 'A passphrase is required.'
    fi
    "${root[@]}" mkdir -m 0700 -- "$data" <&3
    printf '%s\n%s\n' "$snapshot" "$passphrase" | docker run --rm -i --pull=never --read-only \
      --network=none --cap-drop=ALL --security-opt=no-new-privileges:true --tmpfs=/tmp:rw,size=128m \
      --mount "type=bind,src=$restore_source,dst=/source,readonly" --mount "type=bind,src=$data,dst=/restore" \
      --entrypoint python3 "$image" -IB /usr/local/lib/zentauri/data6_migration.py prepare ||
      fail "Recovery stopped before startup. Inspect $data before retrying with an empty destination."
    unset passphrase
  else
    "${preview[@]}" pull || fail 'Check Docker connectivity to ghcr.io and the available disk space, then retry.'
  fi
  step '2 / 3' 'Preparing private storage and configuration'
  mkdir -p -- "$HOME/.config"
  mkdir -m 0700 -- "$config"
  mv -- "$temp/.env" "$temp/compose.yaml" "$config/"
  rmdir -- "$temp"; trap - EXIT
  cd "$config"
  printf '  Configuration saved. To resume after creating storage: cd %q && docker compose up -d --wait\n' "$config"
  if [[ $mode != Restore ]]; then "${root[@]}" mkdir -m 0700 -- "$data" <&3; fi
  if [[ $home_dir != "$data/network" ]]; then "${root[@]}" mkdir -m 0700 -- "$home_dir" <&3; fi
  step '3 / 3' 'Starting Zentauri and waiting for the health check'
  docker compose -p "$project" -f compose.yaml up -d --wait --wait-timeout 120 --pull never ||
    fail "Check docker compose logs in $config. Your files have been preserved."
  url="http://$bind:$port"
  [[ $bind != 0.0.0.0 ]] || url="http://127.0.0.1:$port"
  [[ $secure != 1 ]] || url='Your HTTPS reverse proxy'
  step 'Ready' "$url"
  if [[ $mode == Restore ]]; then
    printf '  Sign in with an archived account. Review automation, then restore workloads from Backups.\n'
    return 0
  fi
  printf '  Choose Connect Docker and create your administrator.\n  To read the private setup code later:\n  cd %q && docker compose exec -T zentauri cat /data/setup-token\n' "$config"
  yes_no 'Show the setup code in this terminal now' n
  if [[ $reply == 1 ]]; then
    docker compose -p "$project" -f compose.yaml exec -T zentauri cat /data/setup-token >&3
    printf '\n' >&3
  fi
}

install_zentauri "$@"
