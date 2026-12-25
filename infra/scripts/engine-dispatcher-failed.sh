#!/bin/sh
# One urgent push that the engine dispatcher stopped (docs/homelab-engine-jobs.md, "When the
# dispatcher stops"). Run by issuemill-engine-dispatcher-failed.service, the dispatcher unit's
# OnFailure=. A push that cannot go out, such as during an ntfy outage, is tried up to 6 times over
# half an hour, and never once the dispatcher runs again.
#
# Env: MONITOR_SERVICE_RESULT, the dispatcher's result, set by systemd.
set -eu

unit=issuemill-engine-dispatcher.service
result=${MONITOR_SERVICE_RESULT:-}

# A restart whose stop timed out, such as a deploy's, fails the dispatcher with `timeout` and then
# starts it again: 5 seconds on it is active, so one journal line and no push.
if [ "$result" = timeout ] && sleep 5 && systemctl --user is-active --quiet "$unit"; then
  echo "issuemill: the dispatcher stop timed out, but it runs again, so no push"
  exit 0
fi
if [ "$result" = start-limit-hit ]; then
  why="crashed 5 times in 10 minutes, so systemd stopped restarting it"
else
  why="stopped with the result $result"
fi

# The seconds to wait before each try.
for wait in 0 60 120 240 480 900; do
  if [ "$wait" -gt 0 ]; then
    sleep "$wait"
    if systemctl --user is-active --quiet "$unit"; then
      echo "issuemill: the dispatcher runs again, so no push"
      exit 0
    fi
  fi
  # The installation's own tasks: this script lives in its infra/scripts.
  if timeout 120 deno task --config="$(dirname "$0")/../../deno.jsonc" engine:push --urgent --title "issuemill: dispatcher stopped" \
    "The engine dispatcher $why, and no run starts. Read why: journalctl --user -u issuemill-engine-dispatcher -n 50 --no-pager. Start it again: systemctl --user reset-failed issuemill-engine-dispatcher && systemctl --user start issuemill-engine-dispatcher"; then
    exit 0
  fi
done
echo "issuemill: the dispatcher stopped push did not go out in 6 tries" >&2
exit 1
