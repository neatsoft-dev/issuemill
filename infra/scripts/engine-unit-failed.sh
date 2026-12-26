#!/bin/sh
# The push for an engine unit that failed (docs/homelab-engine-jobs.md, "When a unit fails"). It
# loads nothing of the engine, so it still runs when a merged change stops the engine loading.
#
#   failed <unit>  run by issuemill-engine-failed@<unit>.service, the unit's OnFailure=.
#                  A timer job's stamp file holds when its failing streak began, and `pushed` on
#                  its second line once the push went out, so a streak pushes once. The mirror,
#                  import and retro run again within 15 minutes and the update within the hour,
#                  so they push once they have failed for an hour;
#                  the others push at the first failure. The chat starter keeps no stamp: systemd
#                  runs this only when it gave up, so each time is one push.
#   ok <unit>      run by the unit's ExecStartPost=, after a run that passed: ends the streak.
#
# <unit> is the unit's name without `.service`. Env: MONITOR_SERVICE_RESULT, set by systemd;
# ENGINE_FAILED_NOW, epoch seconds (tests).
set -eu
export LC_ALL=C

usage() {
  echo "usage: engine-unit-failed.sh failed|ok <unit>" >&2
  exit 2
}

[ $# -eq 2 ] || usage
unit=$2
case $unit in '' | *[!A-Za-z0-9_-]*) usage ;; esac

stamp=$HOME/.local/state/issuemill/failed/$unit

case $1 in
ok)
  # -type f: a directory at that path is never deleted.
  if [ -e "$stamp" ]; then find "$stamp" -maxdepth 0 -type f -delete; fi
  exit 0
  ;;
failed) ;;
*) usage ;;
esac

name=${unit#issuemill-}
name=${name#engine-}
result=${MONITOR_SERVICE_RESULT:-unknown}
read_why="Read why: journalctl --user -u $unit -n 50 --no-pager"

# Exit 0 only when the push went out.
push() {
  sh "$(dirname "$0")/engine-alert.sh" "issuemill: $name failed" "$1"
}

if [ "$unit" = issuemill-engine-chat ]; then
  # A stop that timed out during a restart, such as a deploy's, is no outage.
  if [ "$result" = timeout ] && sleep 5 && systemctl --user is-active --quiet "$unit.service"; then
    echo "issuemill: the chat starter's stop timed out, but it runs again, so no push"
    exit 0
  fi
  push "The unit $unit stopped with the result $result, and no chat question is answered. $read_why. Start it again: systemctl --user reset-failed $unit && systemctl --user start $unit" || true
  exit 0
fi

wait=0
body="The unit $unit failed with the result $result. $read_why"
case $unit in
issuemill-engine-update)
  wait=3600
  body="The engine update unit has failed every pass for an hour (result $result) without reporting, so the update script likely cannot load and main is not deployed. $read_why"
  ;;
issuemill-engine-mirror | issuemill-engine-import | issuemill-engine-retro)
  wait=3600
  body="The unit $unit has failed every run for an hour (result $result). $read_why"
  ;;
esac

now=${ENGINE_FAILED_NOW:-$(date +%s)}

# Writes its arguments, one per line, to the stamp file at once: a temporary file, then mv.
write_stamp() {
  dir=$(dirname "$stamp")
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.stamp.XXXXXX")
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
  since=$now pushed=
  write_stamp "$now"
fi

if [ $((now - since)) -lt $wait ] || [ "$pushed" = pushed ]; then exit 0; fi

# A push that fails leaves the stamp unmarked, so the next failure tries again.
if push "$body"; then write_stamp "$since" pushed; fi
exit 0
