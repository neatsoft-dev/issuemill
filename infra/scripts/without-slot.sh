#!/usr/bin/env bash
# Usage: without-slot.sh <command> [args…]
# Runs the command with every file descriptor above 2 closed. A machine-wide lock slot, such as the
# one a heavy-command wrapper holds with `flock`, is an open descriptor that children inherit. A
# process that outlives its run (a container's monitor, a background server) would keep the slot.
# The loop also closes the descriptor bash reads this file from, hence the function.
main() {
  local path fd
  for path in /dev/fd/*; do
    fd=${path##*/}
    [ "$fd" -le 2 ] || exec {fd}>&-
  done
  exec "$@"
}
main "$@"
