#!/usr/bin/env bash
# The Lighthouse check of the public website (`deno task lighthouse`): every page in
# lighthouserc.json must score, in Lighthouse mobile, at least 95 for performance and 100 for
# accessibility, best practices and SEO, the median of three runs ("Design gate" in the global
# agent rules). `LIGHTHOUSE_PAGES=quick`, which hourly runs set (.woodpecker/ci-browser.yml), measures
# only the pages in quick.ts, with the same three runs and scores, except that performance only
# warns when none of the pull request's changed files feeds a page (quick.ts, `feedsPages`); `all`, the default, measures
# every page. A busy machine lowers only the performance score, so when that is all that failed, on
# at most four pages, those pages are measured again, up to three rounds in all (remeasure.ts). Each
# round prints the host's load and every Lighthouse run's metrics.
# Starts the blog API stand-in (blog-api.ts), the built MPA (`deno task mpa:build`
# first), nginx with gzip in front of it (nginx.conf), and Lighthouse CI. Reports land in
# .lighthouseci/. The three servers listen on free ports the kernel hands out at the start, and
# one run at a time holds a lock on the machine, so a second run waits for the first instead of
# failing on a taken port or sharing its CPU and skewing both scores.
# CI runs this script (.woodpecker/ci-browser.yml); run it the same way on a machine, from the
# repository root. Needs nginx, and a Chromium: `CHROME_PATH`, or the newest one Playwright installed.
set -euo pipefail

HERE=apps/mpa/lighthouse
PAGES=${LIGHTHOUSE_PAGES:-all}
case "$PAGES" in
  all | quick) ;;
  *) echo "LIGHTHOUSE_PAGES must be all or quick, not $PAGES"; exit 1 ;;
esac
[ -f apps/mpa/dist/server.js ] || { echo "no MPA build: run deno task mpa:build first"; exit 1; }

if [ -z "${CHROME_PATH:-}" ]; then
  CHROME_PATH=$(find "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" \
    -path '*/chromium-*/chrome-linux*/chrome' -type f 2>/dev/null | sort -V | tail -n 1)
  [ -n "$CHROME_PATH" ] || { echo "no Chromium found: set CHROME_PATH"; exit 1; }
fi
export CHROME_PATH

# One run at a time on a machine: the lock lives outside the repository, so runs from different
# worktrees share it, and is held until this script exits. A run that waits longer than
# LIGHTHOUSE_LOCK_WAIT seconds (default 30 minutes) fails. Without flock (macOS has none), runs
# may overlap, which costs only score accuracy.
LOCK_FILE="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/ringmaster-lighthouse.lock"
if command -v flock >/dev/null; then
  exec {LOCK_FD}>>"$LOCK_FILE"
  flock -n "$LOCK_FD" || {
    echo "another Lighthouse run holds $LOCK_FILE: waiting for it"
    flock -w "${LIGHTHOUSE_LOCK_WAIT:-1800}" "$LOCK_FD" ||
      { echo "another Lighthouse run still holds $LOCK_FILE: giving up"; exit 1; }
  }
else
  echo "no flock: this run does not wait for other Lighthouse runs on this machine" >&2
fi

SCRATCH=$(mktemp -d)
PIDS=()
cleanup() {
  set +e
  # Each PID is a `timeout`, which passes TERM on to its server and, with `-k 5`, sends KILL five
  # seconds later: `deno serve` does not exit on TERM while it has open connections. Killing
  # `timeout` itself would leave the server running, so that is only the last resort.
  for pid in "${PIDS[@]}"; do
    kill -TERM "$pid" 2>/dev/null
    for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
    kill -KILL "$pid" 2>/dev/null
  done
  find "$SCRATCH" -delete
}
trap cleanup EXIT INT TERM

wait_for() { # <name> <pid> <url>
  for _ in $(seq 1 120); do
    curl -fsS --max-time 2 -o /dev/null "$3" 2>/dev/null && return 0
    kill -0 "$2" 2>/dev/null || { echo "$1 stopped"; tail -n 40 "$SCRATCH/$1.log"; return 1; }
    sleep 0.5
  done
  echo "$1 did not answer at $3 within 60 s"
  tail -n 40 "$SCRATCH/$1.log"
  return 1
}

# Three free ports from the OS, all held until all are known, so they differ. Another process can
# take one before its server binds it; then that server fails to start and wait_for says so.
read -r API_PORT MPA_PORT NGINX_PORT < <(deno eval --no-config \
  'const l = [0, 0, 0].map(() => Deno.listen({ hostname: "127.0.0.1", port: 0 }))
   console.log(l.map((x) => (x.addr as Deno.NetAddr).port).join(" ")); l.forEach((x) => x.close())')
[ -n "${NGINX_PORT:-}" ] || { echo "no free ports"; exit 1; }
echo "api on 127.0.0.1:$API_PORT, mpa on 127.0.0.1:$MPA_PORT, nginx on 127.0.0.1:$NGINX_PORT"

# The blog's pages read the API: blog-api.ts answers its public routes with the run's own fixture
# posts ($HERE/posts/), so /blog and a post are measured with content. Every other API address
# answers 404, and the pages render without it.
# The servers outlive every Lighthouse run: a loaded CI host can take minutes per page.
timeout -k 5 2400 deno run --allow-net=127.0.0.1 --allow-read="$HERE/posts" "$HERE/blog-api.ts" "$API_PORT" >"$SCRATCH/api.log" 2>&1 &
PIDS+=($!)
wait_for api "${PIDS[-1]}" "http://127.0.0.1:$API_PORT/api/blog/posts"

# Production mode, with example hosts.
ENV=prod DOMAIN=app.example.com MPA_DOMAIN=www.example.com API_URL="http://127.0.0.1:$API_PORT" \
  timeout -k 5 4800 deno serve --allow-all --port "$MPA_PORT" --host 127.0.0.1 apps/mpa/dist/server.js \
  >"$SCRATCH/mpa.log" 2>&1 &
PIDS+=($!)
wait_for mpa "${PIDS[-1]}" "http://127.0.0.1:$MPA_PORT/health"

sed -e "s/@NGINX_PORT@/$NGINX_PORT/" -e "s/@MPA_PORT@/$MPA_PORT/" "$HERE/nginx.conf" >"$SCRATCH/nginx.conf"
timeout -k 5 2400 nginx -p "$SCRATCH" -e stderr -c "$SCRATCH/nginx.conf" -g 'daemon off;' \
  >"$SCRATCH/nginx.log" 2>&1 &
PIDS+=($!)
wait_for nginx "${PIDS[-1]}" "http://127.0.0.1:$NGINX_PORT/health"

# The run's configuration: every page of lighthouserc.json moved from its placeholder origin to
# this run's nginx, and for `quick` only the quick pages. Woodpecker's list of the pull request's
# changed files decides whether performance fails a quick run or only warns (quick.ts,
# `quickConfig`); without it, performance fails.
CONFIG="$SCRATCH/lighthouserc.json"
deno run --allow-read="$HERE" --allow-write="$CONFIG" "$HERE/quick.ts" "$HERE/lighthouserc.json" \
  "$CONFIG" "http://127.0.0.1:$NGINX_PORT" "$PAGES" "${CI_PIPELINE_FILES:-}"

# Lighthouse CI runs from its own frozen lock, lhci.lock, so a fresh upstream npm release cannot
# break this step: an unlocked run resolved every transitive version anew, and the minimum
# dependency age refused one younger than a day. The lock is kept apart from deno.lock because
# Lighthouse CI depends on the npm `uuid` package, which tests/no-uuid-v4.test.ts refuses
# everywhere but in lhci.lock. `--no-config` keeps the workspace out of it: with deno.jsonc the
# lock would copy every workspace dependency and go stale on each change to them. To bump
# Lighthouse CI, change the version here and regenerate the lock from the repository root with
# `deno cache --no-config --minimum-dependency-age=1440 --lock=apps/mpa/lighthouse/lhci.lock
# npm:@lhci/cli@<version>` after deleting the old one; the age flag keeps deno.jsonc's rule.
# Lighthouse CI starts Lighthouse under Node, which finds packages only in a node_modules folder.
# Without the config, Deno makes that folder in the working directory, so Lighthouse CI runs in
# a scratch one instead of the repository's node_modules, and its .lighthouseci links back here.
mkdir -p .lighthouseci "$SCRATCH/lhci"
ln -s "$PWD/.lighthouseci" "$SCRATCH/lhci/.lighthouseci"
LOCK="$PWD/$HERE/lhci.lock"
# LHCI starts a fresh Node process for every sample. Limit each one independently.
REAL_NODE=$(command -v node)
install -m 755 "$HERE/measure.sh" "$SCRATCH/node"

LOAD_FILE="${LIGHTHOUSE_LOAD_FILE:-/proc/loadavg}"
wait_for_load() { # <next_round>
  local limit="${LIGHTHOUSE_LOAD_WAIT:-60}"
  local poll="${LIGHTHOUSE_LOAD_POLL:-5}"
  local threads load start=$SECONDS deadline
  [[ "$limit" =~ ^[1-9][0-9]*$ ]] || return 0
  threads=$(nproc 2>/dev/null || true)
  [ -r "$LOAD_FILE" ] && [[ "$threads" =~ ^[1-9][0-9]*$ ]] || return 0
  read -r load _ <"$LOAD_FILE" || return 0
  [[ "$load" =~ ^[0-9]+([.][0-9]+)?$ ]] || return 0
  LC_ALL=C awk -v l="$load" -v t="$threads" 'BEGIN { exit !(l > t) }' || return 0
  deadline=$((start + limit))
  echo "waiting up to ${limit}s before round $1: host load $load exceeds $threads threads"
  while [ "$SECONDS" -lt "$deadline" ]; do
    sleep "$poll"
    [ -r "$LOAD_FILE" ] || return 0
    read -r load _ <"$LOAD_FILE" || return 0
    [[ "$load" =~ ^[0-9]+([.][0-9]+)?$ ]] || return 0
    if ! LC_ALL=C awk -v l="$load" -v t="$threads" 'BEGIN { exit !(l > t) }'; then
      echo "load dropped to $load after $((SECONDS - start))s (<= $threads threads)"
      return 0
    fi
  done
  echo "load still $load after ${limit}s (> $threads threads): continuing to round $1"
}

# Other work on a busy host raises Total Blocking Time and so lowers the performance score; it can
# never raise a score. So when a round fails only on the performance of a few pages, just those
# pages are measured again, at most three rounds in all (remeasure.ts decides and rewrites
# $CONFIG). The script exits with the last round's status.
for round in 1 2 3; do
  load=-
  [ ! -r "$LOAD_FILE" ] || read -r load _ <"$LOAD_FILE"
  echo "round $round: host load $load, $(nproc 2>/dev/null || echo -) threads"
  # A Lighthouse CI that stops before its assert step must not leave the last round's results.
  rm -f .lighthouseci/assertion-results.json
  status=0
  (cd "$SCRATCH/lhci" && PATH="$SCRATCH:$PATH" REAL_NODE="$REAL_NODE" \
    deno run -A --no-config --node-modules-dir=auto --lock="$LOCK" --frozen \
    npm:@lhci/cli@0.15.1 autorun --config="$CONFIG") || status=$?
  if [ -f "$SCRATCH/timed-out" ]; then
    cat "$SCRATCH/timed-out" >&2
    exit 124
  fi
  # Lighthouse CI exits 1 on a missed score; any other failure is a crash and stands.
  again=()
  [ "$status" -ne 1 ] || [ "$round" -eq 3 ] || again=("$CONFIG")
  deno run --allow-read=".lighthouseci,$CONFIG" --allow-write="$CONFIG" "$HERE/remeasure.ts" \
    .lighthouseci "${again[@]}" || break
  wait_for_load "$((round + 1))"
done
exit "$status"
