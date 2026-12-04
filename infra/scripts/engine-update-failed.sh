#!/bin/sh
# The engine update's push for a pass that cannot run at all (docs/homelab-engine-jobs.md, "The
# engine update"). engine-update.ts pushes for itself when a pass fails or is stuck, but only once
# it loads; a merged syntax or import error, or a wrong task flag, makes deno exit 1 every pass and
# nothing pushes. This script loads nothing of the update, so it still runs then.
#
#   failed  run by ringmaster-next-engine-update-failed.service, the update unit's OnFailure=.
#           The stamp file holds when the failing streak began, and `pushed` on its second line
#           once the push went out. An hour into the streak it sends one urgent push.
#   ok      run by the update unit's ExecStartPost=, after a pass that ran: ends the streak.
#
# Env: ENGINE_UPDATE_BROKEN, the stamp file; ENGINE_UPDATE_NOW, epoch seconds (tests).
set -eu

stamp=${ENGINE_UPDATE_BROKEN:-$HOME/.local/state/ringmaster-next/engine-update-broken}
hour=3600

case ${1:-} in
ok)
  # -type f: a directory at that path is never deleted.
  if [ -e "$stamp" ]; then find "$stamp" -maxdepth 0 -type f -delete; fi
  exit 0
  ;;
failed) ;;
*)
  echo "usage: engine-update-failed.sh failed|ok" >&2
  exit 2
  ;;
esac

now=${ENGINE_UPDATE_NOW:-$(date +%s)}

# Writes its arguments, one per line, to the stamp file at once: a temporary file, then mv.
write_stamp() {
  dir=$(dirname "$stamp")
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.engine-update-broken.XXXXXX")
  printf '%s\n' "$@" >"$tmp"
  mv -f "$tmp" "$stamp"
}

# Only the first 64 bytes count, so a huge or binary file costs nothing.
content=$(head -c 64 "$stamp" 2>/dev/null) || content=
since=$(printf '%s\n' "$content" | sed -n 1p)
pushed=$(printf '%s\n' "$content" | sed -n 2p)

# A missing, unreadable or garbage stamp, or one in the future, starts the streak now.
case $since in
'' | *[!0-9]*) since= ;;
esac
if [ -z "$since" ] || [ ${#since} -gt 12 ] || [ "$since" -gt "$now" ]; then
  write_stamp "$now"
  exit 0
fi

if [ $((now - since)) -lt $hour ] || [ "$pushed" = pushed ]; then exit 0; fi

# A push that fails leaves the stamp unmarked, so the next failed pass tries again.
# The installation's own tasks: this script lives in its infra/scripts.
if deno task --config="$(dirname "$0")/../../deno.jsonc" engine:push --urgent --title "ringmaster-next: update cannot run" \
  "The engine update unit has failed every pass for an hour without reporting, so the update script likely cannot load and main is not deployed. Read why: journalctl --user -u ringmaster-next-engine-update -n 50 --no-pager"; then
  write_stamp "$since" pushed
fi
exit 0
