#!/bin/sh
# Runs its arguments with DB_HOST and DB_PORT set to where this host reaches the installation's
# Postgres (docs/homelab-engine-jobs.md). The env file's own DB_HOST and
# DB_PORT name the Compose network, which only containers reach; Compose publishes Postgres on
# this host at DB_HOST_PORT, by default 127.0.0.1:<DB_PORT> (infra/compose/compose.shared.yml).
# The engine's units run their commands through this script; the two variables it exports win over
# the env file, which `--env-file` never lets override a set variable.
#
# The env file is infra/envs/.env next to this script, or infra/envs/.env.prod without it, as the
# tasks choose. Only its DB_HOST_PORT and DB_PORT lines are read, and no value is ever printed.
set -eu

[ $# -gt 0 ] || {
  echo "usage: engine-db-env.sh <command> [args...]" >&2
  exit 2
}

envs=$(dirname "$0")/../envs
file=$envs/.env
[ -f "$file" ] || file=$envs/.env.prod
if [ ! -r "$file" ]; then
  echo "engine-db-env: no readable env file at $envs/.env or $envs/.env.prod" >&2
  exit 1
fi

# The value of the last `NAME=` line, `export ` allowed, trimmed and without one pair of quotes.
value() {
  v=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$1[[:space:]]*=//p" "$file" |
    tail -n 1 | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  case $v in
  \"*\" | \'*\') v=${v#?} && v=${v%?} ;;
  esac
  printf '%s' "$v"
}

bad() {
  echo "engine-db-env: $1 in $file is not $2" >&2
  exit 1
}

name=DB_HOST_PORT
hostport=$(value DB_HOST_PORT)
if [ -z "$hostport" ]; then
  # Compose's default: this machine only, on DB_PORT.
  name=DB_PORT
  hostport=127.0.0.1:$(value DB_PORT)
fi
case $hostport in
*:*) host=${hostport%:*} port=${hostport##*:} ;;
*) host=127.0.0.1 port=$hostport ;;
esac

shape="[host:]port, with a host of letters, digits, dots and dashes and a port of 1 to 5 digits"
case $host in '' | *[!A-Za-z0-9.-]*) bad $name "$shape" ;; esac
case $port in '' | *[!0-9]*) bad $name "$shape" ;; esac
[ ${#port} -le 5 ] || bad $name "$shape"

export DB_HOST="$host" DB_PORT="$port"
exec "$@"
