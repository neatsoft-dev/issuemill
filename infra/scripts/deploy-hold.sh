#!/bin/sh
# Holds the engine during a deploy, and after one that left code and database apart
# (docs/homelab-engine-jobs.md, "The engine update"). `deno task deploy` (deploy.ts and
# deploy-migrate.ts) runs it on the server from the staging folder, `<live folder>.next`, so it
# exists before the switch and works whatever state the live folder is in. It writes two files in
# ~/.local/state/issuemill:
#
# - `deploying`: {"commit","since"}, while a deploy runs (libs/server/engine-queue/deploy-marker.ts);
# - `deploy-held`: one line saying why the engine starts nothing until a deploy succeeds. No expiry.
#
# Usage: deploy-hold.sh start <commit or empty> | migrating | unchanged | migrated | upgrade |
# no-database | switched | started | end
#
# It acts only when the dispatcher is linked from the live folder, so a server without the engine,
# or a second copy of the app on the engine's host, is left alone. A write that fails exits non-zero.

set -eu

units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
dispatcher=issuemill-engine-dispatcher.service
here=$(pwd -P)
live=$(cd "${here%.next}" 2>/dev/null && pwd -P) || exit 0
[ "$(readlink -f "$units/$dispatcher" || :)" = "$live/infra/systemd/$dispatcher" ] || exit 0

state=$HOME/.local/state/issuemill
held=$state/deploy-held
before=$state/deploy-held.before
migrated="the database was migrated, but the new files were not all copied"

# Atomically, so a reader never sees half of a file.
write() {
  printf '%s\n' "$2" >"$1.$$"
  mv -f "$1.$$" "$1"
}

mkdir -p "$state"

case ${1:-} in
  start)
    since=$(($(date +%s) * 1000))
    if [ -n "${2:-}" ]; then
      write "$state/deploying" "{\"commit\":\"$2\",\"since\":$since}"
    else
      write "$state/deploying" "{\"since\":$since}"
    fi
    ;;
  migrating)
    if [ -e "$held" ]; then
      cp "$held" "$before"
    else
      rm -f "${before:?}"
    fi
    write "$held" "a database migration did not finish"
    ;;
  unchanged)
    if [ -e "$before" ]; then
      mv -f "$before" "$held"
    else
      rm -f "${held:?}"
    fi
    ;;
  migrated) write "$held" "$migrated" ;;
  upgrade)
    write "$held" "the database needs a Postgres upgrade: run deno task db:upgrade, then deploy again"
    ;;
  no-database)
    write "$held" "the database was not running, so the start still has to apply the migrations"
    ;;
  switched)
    # Code and database match now, even if the start then fails. Any other hold stays.
    if [ "$(cat "$held" 2>/dev/null)" = "$migrated" ]; then rm -f "${held:?}" "${before:?}"; fi
    ;;
  started) rm -f "${held:?}" "${before:?}" ;;
  end)
    rm -f "${state:?}/deploying"
    if [ -e "$held" ]; then
      reason=$(head -n 1 "$held") || reason=""
      echo "The engine starts nothing until a deploy succeeds: ${reason:-no reason was written}"
    fi
    ;;
  *)
    echo "deploy-hold.sh: unknown verb ${1:-}" >&2
    exit 2
    ;;
esac
