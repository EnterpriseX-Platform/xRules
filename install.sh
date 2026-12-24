#!/usr/bin/env bash
# XRules on one machine, with Docker Compose. Makes a new installation, or upgrades the one that is here.
#
#   ./install.sh                                        in a checkout: uses the code as it is there
#   curl -fsSL <address of this file> | bash            gets the code first, into ~/xrules (INSTALL_DIR)
#
#   --identity https://xrules.example.com   also the sign-in service for several applications (docs/deployment/docker.md)
#   --demo                                  also the demo data. Its accounts have published passwords: for a try on this machine
#
# From the environment: ADMIN_EMAIL (else it is asked), INSTALL_DIR, XRULES_REPO_URL, XRULES_BRANCH, XRULES_BACKUP=off.
# Secrets are made here, kept in .env (readable by you only) and never shown.

set -euo pipefail

REPO_URL="${XRULES_REPO_URL:-https://github.com/EnterpriseX-Platform/xRules.git}"
BRANCH="${XRULES_BRANCH:-main}"
DOCS="docs/deployment/docker.md"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { printf '\033[33m    %s\033[0m\n' "$*"; }
err()  { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

# stdin is closed for every command: with "curl | bash" it holds the rest of this file
compose() { docker compose -f docker-compose.production.yml "$@" </dev/null; }
random()  { openssl rand -hex "$1"; }

# ---------------------------------------------------------------- .env
env_get() {
  local line value=""
  [ -f .env ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$1="*) value="${line#*=}" ;; esac
  done < .env
  value="${value%$'\r'}"
  case "$value" in
    \"*\") value="${value#\"}"; value="${value%\"}" ;;
    \'*\') value="${value#\'}"; value="${value%\'}" ;;
  esac
  printf '%s' "$value"
}

# In a shell of its own for the umask. Only commands of bash itself see the value, so no other process shows it.
env_set() (
  umask 077
  tmp=".env.$$.local"; written=""
  trap 'rm -f "$tmp"' EXIT
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      "$1="*) if [ -z "$written" ]; then printf '%s=%s\n' "$1" "$2"; written=1; fi ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < .env > "$tmp"
  if [ -z "$written" ]; then printf '%s=%s\n' "$1" "$2" >> "$tmp"; fi
  mv -f "$tmp" .env
)
env_fill() { if [ -z "$(env_get "$1")" ]; then env_set "$1" "$2"; fi; }

# the values of .env.example in earlier versions, which everybody can read
is_example() { case "$1" in replace-with-*|xrules_secret|changeme) return 0 ;; *) return 1 ;; esac; }

# ---------------------------------------------------------------- steps
get_code() {
  local here="${BASH_SOURCE[0]:-}"
  if [ -z "${INSTALL_DIR:-}" ] && [ -n "$here" ] && [ -f "$here" ] && [ -f "$(dirname "$here")/docker-compose.production.yml" ]; then
    cd "$(dirname "$here")"
    bold "==> Using the code in $PWD"
    return 0
  fi
  local dir="${INSTALL_DIR:-$HOME/xrules}"
  command -v git >/dev/null 2>&1 || err "git not found. Install it."
  if [ -d "$dir/.git" ]; then
    bold "==> Bringing the code in $dir up to date"
    [ -z "$(git -C "$dir" status --porcelain --untracked-files=no)" ] || err "Files in $dir were changed by hand. Keep them elsewhere first; nothing was changed."
    [ -n "$(git -C "$dir" branch -r --contains HEAD 2>/dev/null)" ] || err "$dir holds commits of its own. Bring it up to date by hand and run ./install.sh there; nothing was changed."
    git -C "$dir" fetch --depth=1 origin "$BRANCH" </dev/null
    git -C "$dir" reset --quiet --hard FETCH_HEAD
  else
    bold "==> Getting the code into $dir"
    git clone --depth=1 --branch "$BRANCH" "$REPO_URL" "$dir" </dev/null
  fi
  cd "$dir"
}

project_name() {
  local name="${COMPOSE_PROJECT_NAME:-}"
  if [ -z "$name" ]; then name="$(env_get COMPOSE_PROJECT_NAME)"; fi
  if [ -z "$name" ]; then name="$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-' | sed 's/^[_-]*//')"; fi
  printf '%s' "$name"
}

admin_email() {
  local answer="${ADMIN_EMAIL:-}" form='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$'
  if [ -z "$answer" ] && { : < /dev/tty; } 2>/dev/null; then
    printf '    E-mail address of the first administrator [admin@example.com]: ' > /dev/tty
    IFS= read -r answer < /dev/tty || answer=""
  fi
  answer="${answer:-admin@example.com}"
  [[ "$answer" =~ $form ]] || err "Not an e-mail address: $answer"
  printf '%s' "$answer"
}

# A new installation: everything that is empty, or still the text of an example, gets a value of its own.
new_settings() {
  local name email
  if [ ! -f .env ]; then ( umask 077; cp .env.example .env ); fi
  chmod 600 .env
  for name in JWT_SECRET JWT_REFRESH_SECRET CONNECTION_ENC_KEY POSTGRES_PASSWORD; do
    if [ -z "$(env_get "$name")" ] || is_example "$(env_get "$name")"; then env_set "$name" "$(random 32)"; fi
  done
  if [ -z "$(env_get ADMIN_EMAIL)" ]; then email="$(admin_email)"; env_set ADMIN_EMAIL "$email"; fi
  env_fill ADMIN_PASSWORD "$(random 12)"
  note "The secrets are in $PWD/.env. Keep a copy in a safe place."
}

# An installation with data: nothing it runs with is changed, only what is missing is added.
old_settings() {
  local name
  [ -f .env ] || err "There is a database here (volume $VOLUME) but no .env: without its CONNECTION_ENC_KEY and password the data cannot be used.
Put the .env of this installation back. If the volume holds nothing you need, remove it: docker volume rm $VOLUME"
  chmod 600 .env
  [ -n "${XRULES_TZ:-$(env_get XRULES_TZ)}" ] || warn "XRULES_TZ is not in .env: times are shown in UTC. Earlier versions showed them in Asia/Bangkok. Which one to set: docs/self-hosting.md, \"Time zones\""
  [ -n "$(env_get CONNECTION_ENC_KEY)" ] || err "CONNECTION_ENC_KEY is missing in .env. Put the value back that this installation was made with; with a new one its stored passwords cannot be read."
  env_fill JWT_SECRET "$(random 32)"
  if [ -z "$(env_get JWT_REFRESH_SECRET)" ]; then
    env_set JWT_REFRESH_SECRET "$(random 32)"
    note "Added JWT_REFRESH_SECRET: everybody signs in once more"
  fi
  if [ -z "$(env_get POSTGRES_PASSWORD)" ]; then env_set POSTGRES_PASSWORD xrules_secret; fi      # what it was without one
  if [ -z "$(env_get XRULES_BIND)" ]; then
    env_set XRULES_BIND 0.0.0.0
    note "Added XRULES_BIND=0.0.0.0: other machines reach the ports, as before. With a reverse proxy on this machine, 127.0.0.1 is safer"
  fi
  for name in JWT_SECRET CONNECTION_ENC_KEY POSTGRES_PASSWORD; do
    if is_example "$(env_get "$name")"; then warn "$name is a value published with the source code. How to change it: $DOCS, \"Changing a secret\""; fi
  done
}

identity_settings() {
  local url="${1%/}" form='^https://[A-Za-z0-9.-]+(:[0-9]+)?$' line pem="" profiles
  [[ "$url" =~ $form ]] || err "--identity needs the public https address of the Studio, without a path: --identity https://xrules.example.com"
  env_set PUBLIC_APP_URL "$url"
  env_set PUBLIC_BACKEND_URL "$url/_studio"
  env_set SSO_ISSUER "$url/idp"
  env_set SSO_CLIENT_ID xrules-studio
  env_fill SSO_CLIENT_SECRET "$(random 32)"
  env_fill IDP_COOKIE_KEYS "$(random 32)"
  env_fill IDP_STORE_KEY "$(random 32)"
  if [ -z "$(env_get IDP_SIGNING_KEY)" ]; then
    while IFS= read -r line; do pem="$pem$line\\n"; done < <(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 2>/dev/null)
    case "$pem" in *"END PRIVATE KEY"*) ;; *) err "openssl could not make the signing key" ;; esac
    env_set IDP_SIGNING_KEY "'$pem'"
  fi
  profiles="$(env_get COMPOSE_PROFILES)"
  case ",$profiles," in *,identity,*) ;; *) env_set COMPOSE_PROFILES "${profiles:+$profiles,}identity" ;; esac
}

wait_for() {
  local tries="$1" i; shift
  for (( i = 0; i < tries; i++ )); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
# shellcheck disable=SC2016  # the names are those inside the container
in_database() { compose exec -T postgres sh -c 'exec psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "$0"' "$1" | tr -d '[:space:]'; }
# shellcheck disable=SC2016
database_up() { compose exec -T postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; }
backend_up()  { compose exec -T backend wget -qO /dev/null http://127.0.0.1:4000/health; }

BACKUP=""
back_up() {
  if [ "${XRULES_BACKUP:-on}" = off ]; then warn "XRULES_BACKUP=off: no copy of the database is made"; return 0; fi
  local file
  file="backups/xrules-$(date +%Y%m%d-%H%M%S).dump"
  # shellcheck disable=SC2016
  if ( umask 077; mkdir -p backups; compose exec -T postgres sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$file" ); then
    BACKUP="$PWD/$file"; note "Copy of the database: $BACKUP"
  else
    rm -f "$file"; return 1
  fi
}

upgrade_database() {
  bold "==> Looking at the database"
  compose up -d postgres
  wait_for 60 database_up || err "The database does not start. See: docker compose -f docker-compose.production.yml logs postgres"
  local tables
  tables="$(in_database "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('users', 'workspaces', 'projects', 'rules')")"
  if [ "${tables:-0}" = 0 ]; then note "It is empty"; return 0; fi
  # once for a database made by an earlier version of this script; does nothing for the others
  compose run --rm --no-deps -T migrate node dist/install/database.js baseline \
    || err "The database was not changed and the installation still runs as before. What to do: $DOCS, \"From db push to migrations\""
  if [ -z "$(env_get ADMIN_PASSWORD)" ] && [ "$(in_database "SELECT count(*) FROM users WHERE email = 'admin@example.com'")" = 1 ]; then
    warn "The account admin@example.com was made by an earlier version of this script with a published password. If nobody changed it, do it now."
  fi
  bold "==> Making a copy of the database"
  compose stop backend
  back_up || { docker start xrules-backend >/dev/null 2>&1 || true; err "The copy of the database failed, so nothing was changed"; }
}

main() {
  local identity="" demo="${XRULES_DEMO:-}"
  while [ $# -gt 0 ]; do
    case "$1" in
      --identity) [ $# -ge 2 ] || err "--identity needs the public https address of the Studio"; identity="$2"; shift 2 ;;
      --identity=*) identity="${1#*=}"; shift ;;
      --demo) demo=1; shift ;;
      *) err "Not known: $1 (use --identity https://… or --demo)" ;;
    esac
  done

  bold "==> Checking what is needed"
  command -v docker  >/dev/null 2>&1 || err "Docker not found. Install Docker Engine 24 or later and run this again."
  docker compose version >/dev/null 2>&1 || err "Docker Compose v2 not found. Install it (2.20 or later)."
  docker info >/dev/null 2>&1 || err "Docker does not answer: is it running, and may you use it?"
  command -v openssl >/dev/null 2>&1 || err "openssl not found. Install it (it makes the secrets)."

  get_code
  VOLUME="$(project_name)_postgres_data"
  local old=""
  if docker volume inspect "$VOLUME" >/dev/null 2>&1; then old=1; fi

  bold "==> Settings (.env)"
  if [ -n "$old" ]; then old_settings; else new_settings; fi
  if [ -n "$identity" ]; then identity_settings "$identity"; fi
  if [ -n "$demo" ]; then
    # as Compose reads it: the environment before .env, and this machine only when neither says anything
    case "${XRULES_BIND:-$(env_get XRULES_BIND)}" in
      ""|127.0.0.1) ;;
      *) err "The demo accounts have published passwords, so --demo needs XRULES_BIND=127.0.0.1 in .env" ;;
    esac
  fi
  compose config --quiet || err "Compose cannot use these settings (see above). It needs version 2.20 or later."

  bold "==> Building the images. The first time this takes 10 to 20 minutes"
  if [ -d .git ] && command -v git >/dev/null 2>&1; then XRULES_VERSION="$(git describe --tags --always --dirty 2>/dev/null || true)"; export XRULES_VERSION; fi
  compose build

  if [ -n "$old" ]; then upgrade_database; fi

  bold "==> Starting"
  if ! compose up -d; then
    compose logs --no-log-prefix --tail 40 migrate || true
    err "XRules did not start.${BACKUP:+ The copy of the database is $BACKUP.} What to do: $DOCS, \"When a migration fails\""
  fi
  wait_for 90 backend_up || err "The backend does not answer yet. See: docker compose -f docker-compose.production.yml logs backend"

  if [ -n "$demo" ]; then
    bold "==> Adding the demo data"
    compose exec -T backend npx tsx prisma/seed.ts >/dev/null || err "The demo data could not be added"
    warn "The demo accounts (docs/quickstart.md) have published passwords. Do not open this installation to others."
  fi

  local studio port
  port="$(env_get STUDIO_PORT)"; studio="$(env_get PUBLIC_APP_URL)"
  bold "==> Done"
  printf '\n'
  note "Studio:    ${studio:-http://localhost:${port:-3000}}"
  if [ -n "$(env_get ADMIN_PASSWORD)" ]; then
    note "First administrator: $(env_get ADMIN_EMAIL)"
    note "Password:  the line ADMIN_PASSWORD in $PWD/.env, until it is changed in the Studio"
  fi
  note "Stop:      docker compose -f docker-compose.production.yml down        (in $PWD; the data stays)"
  note "Upgrade:   git pull && ./install.sh"
  if [ -n "$identity" ]; then note "The reverse proxy needs the paths in $DOCS, \"Behind a reverse proxy\", before anybody can sign in."; fi
  printf '\n'
}

# "exit" on the same line: with "curl | bash" nothing is read after main has started
main "$@"; exit $?
