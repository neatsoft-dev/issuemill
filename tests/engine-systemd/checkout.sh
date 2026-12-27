#!/bin/sh
# Builds a stand-in for this checkout in the empty folder `$1`, so that the real account shim can
# run against a test's Postgres: `infra/scripts/account-shim.sh` reads `infra/envs/.env` of the
# checkout it lies in. `infra/bin` and `infra/scripts` are copied, `infra/envs` is left empty for the
# caller's env file, `infra/vendor` (linked library packages) and every other top-level entry are
# links to this checkout's.
set -eu

[ $# -eq 1 ] || {
  echo "usage: checkout.sh <empty folder>" >&2
  exit 2
}

root=$(cd "$(dirname "$0")/../.." && pwd)
for entry in "$root"/* "$root"/.[!.]*; do
  case ${entry##*/} in
  infra | .git) ;;
  *) ln -s "$entry" "$1/" ;;
  esac
done
mkdir -p "$1/infra/envs"
cp -R "$root/infra/bin" "$root/infra/scripts" "$1/infra/"
ln -s "$root/infra/vendor" "$1/infra/"
