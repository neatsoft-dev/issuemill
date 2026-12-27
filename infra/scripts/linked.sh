#!/bin/sh
# Deno cannot load the workspace or its lockfile until the linked packages exist.
set -eu

run() {
  timeout 300 deno run --no-config --no-lock --no-prompt -R=. -W=infra/vendor \
    --allow-net=codeload.github.com --allow-run=deno infra/scripts/linked.ts "$@"
}

case ${1:-} in
# Three attempts, as for released packages in CI: a dropped download must not fail the run.
fetch | install) run "$@" || { sleep 10; run "$@"; } || { sleep 30; run "$@"; } ;;
*) run "$@" ;;
esac
