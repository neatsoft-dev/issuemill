#!/usr/bin/env bash
# LHCI retries a failed sample twice and captures stderr. Leave the timeout message for
# run.sh and refuse those retries. Ordinary Node failures still follow LHCI's retry policy.
[[ $1 == */lighthouse/cli/index.js ]] || exec "$REAL_NODE" "$@"
marker="${0%/*}/timed-out"
[[ ! -f $marker ]] || exit 124

# Record TERM before the five-second KILL grace period. Exit codes alone are ambiguous:
# a Node process killed by the host can also exit with 137.
limit=300
exec timeout -k 5 "$limit" bash -c '
  timed_out() {
    echo "$url timed out after $limit seconds" > "$marker"
    wait
  }
  marker=$1 limit=$2
  shift 2
  url=$2
  trap timed_out TERM
  "$REAL_NODE" "$@" &
  wait "$!"
' bash "$marker" "$limit" "$@"
