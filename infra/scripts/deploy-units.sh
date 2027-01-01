#!/bin/sh
# The last step of `deno task deploy` (deploy.ts, planDeploy), run on the server from the app's
# folder after the copy. The engine's user units are linked from that folder
# (docs/homelab-engine-jobs.md), so the copy can rewrite them or add new ones. This script:
#
# 1. links each unit file in infra/systemd that no unit of that name is linked for yet, and names
#    it; a new timer is linked but not started, and the line says how to start it;
# 2. reloads systemd's user units, then sends one notice push naming the timers it just linked
#    that are not enabled, since only this log would say so;
# 3. restarts the dispatcher and the chat starter when they run; resets and starts either one when
#    it is failed and enabled, so the deploy of a fix brings it back; names one it leaves alone,
#    such as one a person stopped; and checks that those it restarted or started still run. A
#    restart that takes over 5 minutes is left to systemd and not checked.
#
# It acts only when the dispatcher is linked from this folder, so a server without the engine, or
# a second copy of the app on the engine's host, is left alone. It never fails the deploy, whose
# app is up by now: each step that fails prints a warning, and the script exits 0.

set -u

units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
here=$(pwd -P)
dispatcher=issuemill-engine-dispatcher.service
chat=issuemill-engine-chat.service

warn() {
  echo "Warning: $*" >&2
}

if [ "$(readlink -f "$units/$dispatcher")" != "$here/infra/systemd/$dispatcher" ]; then
  echo "The engine dispatcher is not linked from $here, so the deploy leaves the engine's units alone."
  exit 0
fi

timers=""
for file in infra/systemd/*.service infra/systemd/*.timer; do
  [ -f "$file" ] || continue
  name=${file##*/}
  # A broken link counts as linked: it is left for a person to look at.
  if [ -e "$units/$name" ] || [ -L "$units/$name" ]; then continue; fi
  if ! systemctl --user link "$here/$file" >/dev/null; then
    warn "could not link the new $name. Link it as docs/homelab-engine-jobs.md says."
    continue
  fi
  case $name in
    *.timer)
      echo "Linked the new $name. Start it with: systemctl --user enable --now $name"
      timers="$timers $name"
      ;;
    *) echo "Linked the new $name." ;;
  esac
done

if ! systemctl --user daemon-reload; then
  warn "systemctl --user daemon-reload failed, so systemd may still run the old unit files." \
    "Run it by hand."
fi

waiting=""
for timer in $timers; do
  systemctl --user is-enabled --quiet "$timer" || waiting="$waiting $timer"
done
waiting=${waiting# }
if [ -n "$waiting" ]; then
  enable="systemctl --user enable --now $waiting"
  # The title names a timer because a notice goes out once per title per day. The PATH is the
  # engine units' own: the deploy's ssh shell may not have deno on it.
  PATH=$HOME/.deno/bin:/usr/local/bin:/usr/bin:/bin sh infra/scripts/engine-db-env.sh \
    timeout -k 5 60 deno task engine:push --notice \
    --title "issuemill: new timer not enabled: ${waiting%% *}" \
    "The deploy linked $waiting. A linked timer does not run until it is enabled. Enable it on the server with: $enable" ||
    warn "the push about $waiting did not go out. Enable it with: $enable"
fi

running=""
started=""
for unit in $dispatcher $chat; do
  if systemctl --user is-active --quiet "$unit"; then
    running="$running $unit"
    continue
  fi
  state=$(systemctl --user is-active "$unit")
  # A unit a person stopped is inactive, not failed, so it stays stopped.
  if [ "$state" != failed ] || ! systemctl --user is-enabled --quiet "$unit"; then
    echo "$unit is ${state:-unknown}, so the deploy leaves it alone: it restarts a running unit and starts only a failed, enabled one."
    continue
  fi
  # Past its start limit a unit refuses to start until it is reset.
  if systemctl --user reset-failed "$unit" && systemctl --user start "$unit"; then
    echo "Started $unit, which had failed."
    started="$started $unit"
  else
    warn "could not start the failed $unit. Read why: journalctl --user -u $unit -n 50 --no-pager"
  fi
done
[ -n "$running$started" ] || exit 0

if [ -n "$running" ]; then
  case $running in
    *"$dispatcher"*) echo "Restarting$running. The dispatcher finishes its current pass first; the deploy waits up to 5 minutes for it." ;;
    *) echo "Restarting$running." ;;
  esac
  # Unquoted on purpose: one word per unit.
  # shellcheck disable=SC2086
  timeout 300 systemctl --user try-restart $running
  case $? in
    0) ;;
    # Ending the client leaves systemd's restart job queued.
    124)
      echo "The dispatcher is still finishing its work; systemd restarts it when it ends."
      [ -n "$started" ] || exit 0
      running=""
      ;;
    *) warn "systemctl --user try-restart$running failed." ;;
  esac
fi

# A unit that cannot load its code exits within seconds of its start.
sleep 10
for unit in $running $started; do
  state=$(systemctl --user is-active "$unit")
  if [ "$state" != active ]; then
    warn "$unit is ${state:-unknown} after its restart. Read why: journalctl --user -u $unit -n 50 --no-pager"
  fi
done
exit 0
