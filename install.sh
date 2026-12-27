#!/usr/bin/env bash
# Installs NoSignal, or updates it when run again. Your data and settings are kept.
#
#   curl -fsSL https://raw.githubusercontent.com/amirfrsd/NoSignal/main/install.sh | bash
#
# Optional settings: DOMAIN=push.example.com   NOSIGNAL_DIR=/opt/nosignal
set -euo pipefail

SOURCE=https://github.com/amirfrsd/NoSignal/archive/refs/heads/main.tar.gz

say() { printf '\n%s\n' "$*"; }
fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }

# The script itself arrives on standard input, so questions go through the terminal.
ask() {
  local answer=''
  if { exec 3<>/dev/tty; } 2>/dev/null; then
    printf '%s' "$1" >&3
    IFS= read -r answer <&3 || true
    exec 3>&-
  fi
  printf '%s' "$answer"
}

install_docker() {
  if [ "$(uname -s)" != Linux ]; then
    fail 'Docker is not installed. Get it from https://docs.docker.com/get-docker/, start it, and run this again.'
  fi
  local answer
  answer=$(ask "Docker is not installed. Install it now with Docker's official script? [y/N] ")
  case $answer in [yY]*) ;; *) fail 'NoSignal needs Docker. Install it and run this again.' ;; esac
  local script
  script=$(mktemp)
  curl -fsSL https://get.docker.com -o "$script"
  if [ "$(id -u)" = 0 ]; then sh "$script"; else sudo sh "$script"; fi
  rm -f "$script"
}

docker_() { if [ "$use_sudo" = 1 ]; then sudo docker "$@"; else docker "$@"; fi; }

find_docker() {
  use_sudo=0
  if docker info >/dev/null 2>&1; then
    :
  elif [ "$(uname -s)" = Linux ] && command -v sudo >/dev/null && sudo docker info >/dev/null 2>&1; then
    use_sudo=1
  else
    fail 'Docker is installed but not running. Start it and run this again.'
  fi
  docker_ compose version >/dev/null 2>&1 || fail 'The Docker Compose plugin is missing. See https://docs.docker.com/compose/install/'
}

download() {
  if [ -d "$dir/.git" ]; then
    say "Updating $dir"
    git -C "$dir" pull --ff-only || fail "Could not update $dir. It has changes of its own."
    return
  fi
  say "Downloading NoSignal to $dir"
  mkdir -p "$dir"
  curl -fsSL "$SOURCE" | tar xz --strip-components=1 -C "$dir"
}

configure() {
  if [ -f .env ]; then return; fi
  local domain=${DOMAIN:-}
  if [ -z "$domain" ]; then
    say 'Which domain will the panel use? It must already point to this server.'
    domain=$(ask 'Domain, such as push.example.com (leave empty to try it on this computer only): ')
  fi
  # People often paste the whole address.
  domain=${domain#http://}; domain=${domain#https://}; domain=${domain%%/*}
  if [ -z "$domain" ]; then
    echo 'COMPOSE_FILE=compose.local.yaml' > .env
  elif [[ $domain =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]*[A-Za-z0-9])$ ]]; then
    echo "DOMAIN=$domain" > .env
  else
    fail "\"$domain\" is not a valid domain name."
  fi
}

main() {
  command -v curl >/dev/null || fail 'curl is missing.'
  command -v docker >/dev/null || install_docker
  find_docker

  dir=${NOSIGNAL_DIR:-$HOME/nosignal}
  download
  cd "$dir"
  configure

  say 'Starting. The first time takes a minute or two.'
  docker_ compose up -d --build --wait || fail "It did not start. Ports 80 and 443 may be in use by another program. Details: cd $dir && docker compose logs"

  local domain url code
  domain=$(sed -n 's/^DOMAIN=//p' .env)
  url=http://localhost:8080
  if [ -n "$domain" ]; then
    url=https://$domain
    say "Waiting for the HTTPS certificate of $domain"
    local ready=0
    for _ in $(seq 1 20); do
      if curl -fsS -m 5 "$url/healthz" >/dev/null 2>&1; then ready=1; break; fi
      sleep 3
    done
    if [ "$ready" = 0 ]; then
      say "The panel is running, but $url does not answer yet. Check that the domain points to this server and that ports 80 and 443 are open. The certificate is retried automatically."
    fi
  fi

  # Only printed by the server until the admin account exists.
  code=$(docker_ compose logs --no-log-prefix --since 10m nosignal | grep -oE '[A-Z2-9]{4}(-[A-Z2-9]{4}){2}' | tail -n 1 || true)
  say "Panel:      $url"
  if [ -n "$code" ]; then echo "Setup code: $code   (create your admin account with it)"; fi
  echo "Folder:     $dir"
}

main "$@"
