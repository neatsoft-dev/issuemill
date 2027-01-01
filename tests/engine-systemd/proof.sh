#!/usr/bin/env bash
# `deno task test:engine-systemd`: proves the engine's runs on this host's real systemd user
# manager (docs/engine-runs.md, "The systemd proof"). Host only, never in `check`: it needs
# `systemd-run --user`, Docker and Deno, and fails loudly when one is missing.
#
# It starts a throwaway Postgres and runs the engine from a stand-in checkout (checkout.sh) whose
# env file names it. A run finds the real account shim (infra/bin/claude-as) first on its PATH, and
# a fake `claude-as` stands behind it. The proof checks three runs:
#   a. a short run ends `done`, its cost and result are in Postgres, and its unit is gone;
#   b. a run with a 20s deadline is killed with its whole process tree and recorded as `timeout`;
#   c. a run in a folder that does not exist is recorded as `failed` by its own `finish`, at once.
# Units, the container and the temp folder are removed on exit, whatever happens.
# With `cpu` it proves the shared CPU budget instead (cpu-proof.ts).
set -euo pipefail

fail() { echo "FAIL: $*" >&2; exit 1; }

# `deno task test:engine-systemd cpu`: the shared CPU budget's controller on a scratch slice. It
# needs no Docker and no database.
if [ "${1:-}" = cpu ]; then
  cd "$(dirname "$0")/../.."
  exec deno run --no-prompt --allow-env \
    --allow-run=systemctl,systemd-run,loginctl,/usr/bin/cat tests/engine-systemd/cpu-proof.ts
fi

command -v systemd-run >/dev/null || fail "no systemd-run on this host"
systemctl --user show-environment >/dev/null 2>&1 || fail "no systemd user manager (systemctl --user)"
command -v docker >/dev/null || fail "no docker for the throwaway Postgres"

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d)
NAME="issuemill-proof-$$"
IDS=()
cleanup() {
  for id in "${IDS[@]}"; do
    systemctl --user stop "issuemill-run-$id.service" >/dev/null 2>&1 || true
    systemctl --user reset-failed "issuemill-run-$id.service" >/dev/null 2>&1 || true
  done
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  [ -n "$TMP" ] && [ -d "$TMP" ] && find "$TMP" -delete
}
trap cleanup EXIT INT TERM

# The throwaway Postgres, on a random local port, its data in memory.
PASS=$(openssl rand -hex 16)
docker run -d --rm --name "$NAME" --pids-limit=500 --memory=2g --tmpfs /var/lib/postgresql:size=1g \
  -e POSTGRES_USER=tester -e POSTGRES_PASSWORD="$PASS" \
  -e POSTGRES_DB=engine_proof -p 127.0.0.1::5432 postgres:19.0-alpine \
  -c max_wal_size=256MB >/dev/null
for _ in $(seq 60); do
  docker exec "$NAME" pg_isready -U tester -d engine_proof -h 127.0.0.1 >/dev/null 2>&1 && break
  sleep 1
done
PORT=$(docker port "$NAME" 5432/tcp | head -1 | sed 's/.*://')
export DB_HOST=127.0.0.1 DB_PORT=$PORT DB_USER=tester DB_PASS=$PASS DB_NAME=engine_proof
query() { docker exec "$NAME" psql -U tester -d engine_proof -tAc "$1"; }
(cd "$ROOT" && deno task -q db:migrate >/dev/null)

# The stand-in checkout's env file is read by the units for the login and by the account shim for
# the database; the runs live under the temp folder.
mkdir "$TMP/checkout"
sh "$ROOT/tests/engine-systemd/checkout.sh" "$TMP/checkout"
ENV_FILE="$TMP/checkout/infra/envs/.env.prod"
umask 077
printf 'DB_HOST_PORT=127.0.0.1:%s\nDB_USER=%s\nDB_PASS=%s\nDB_NAME=%s\n' \
  "$PORT" tester "$PASS" engine_proof > "$ENV_FILE"
printf 'ENGINE_OWNER=acme\nENGINE_CODE_ROOT=%s\n' "$TMP/code" >> "$ENV_FILE"
unset ENGINE_ENV_FILE ENGINE_TASK_ENV_FILE DB_USER DB_PASS DB_NAME
export ENGINE_RUNS_DIR="$TMP/runs"
export ENGINE_OWNER=acme ENGINE_CODE_ROOT="$TMP/code"

# The fake `claude-as`: answers a short brief at once; a long one starts a child `sleep`, records
# its PID and sleeps past any deadline.
mkdir "$TMP/bin" "$TMP/work"
cat > "$TMP/bin/claude-as" <<FAKE
#!/bin/sh
[ "\$1" = proof ] || exit 2
# The engine appends its GitHub instructions after the brief.
brief=\$(sed -n '1p')
# The estimate takes a call's output from these events: the stream's output_tokens is a placeholder.
echo '{"type":"system","subtype":"thinking_tokens","estimated_tokens_delta":1000}'
echo '{"type":"assistant","message":{"id":"msg_1","model":"claude-haiku-4-5","usage":{"output_tokens":1000},"content":[]}}'
if [ "\$brief" = long ]; then
  sleep 300 &
  echo \$! > "$TMP/child.pid"
  echo \$\$ > "$TMP/claude.pid"
  sleep 300
fi
echo '{"type":"result","subtype":"success","total_cost_usd":0.0042,"num_turns":1,"structured_output":{"status":"done","summary":"hello","prs":[],"needs_owner":null,"injection":null,"noticed":[],"alert":null,"good_news":null,"handoff":null,"decision":null}}'
FAKE
chmod 700 "$TMP/bin/claude-as"
export PATH="$TMP/bin:$PATH"
export DENO_DIR="${DENO_DIR:-$HOME/.cache/deno}"
export HOME="$TMP/home"
mkdir -p "$HOME/.config/claude-proof"
printf 'fake-setup-token' > "$HOME/.config/claude-proof/token"

run() { (cd "$TMP/checkout" && deno task -q engine:run "$@"); }
field() { sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p"; }

# Starts a run (brief, deadline, folder) and sets RUN to its id. Not called in `$(…)`: the trap needs IDS in this shell.
start_run() {
  printf '%s' "$1" > "$TMP/$1.md"
  local out id
  out=$(run start --account proof --mode read --model haiku --cwd "${3:-$TMP/work}" --deadline "$2" --budget-usd 0.5 \
    --max-turns 3 --name "proof-$1" --brief "$TMP/$1.md") || fail "start: $out"
  id=$(echo "$out" | field id)
  [ -n "$id" ] || fail "no id in: $out"
  IDS+=("$id")
  RUN=$id
}

unit_gone() {
  local state
  state=$(systemctl --user show "issuemill-run-$1.service" -p LoadState --value)
  [ "$state" = not-found ] || fail "unit of $1 is still $state"
}

echo "a. a short run"
start_run short 60s
A=$RUN
run wait "$A" --timeout 90s >/dev/null || fail "wait $A exited $?"
row=$(query "SELECT status, cost_micros, turns, result->>'summary' FROM runs WHERE id = '$A'")
echo "   row: $row (status|cost_micros|turns|summary)"
[ "$row" = "2|4200|1|hello" ] || fail "short run row is $row"
unit_gone "$A"
D="$ENGINE_RUNS_DIR/$A"
modes=$(stat -c '%a' "$D" "$D/prompt.md" "$D/events.jsonl" "$D/stderr.log" | tr '\n' ' ')
[ "$modes" = "700 600 600 600 " ] || fail "run folder and file modes are $modes"
echo "   ok: done, cost and result in Postgres, unit gone, run files private ($modes)"

echo "b. a run past its 20s deadline"
# Long enough for the shim's account check, which takes seconds, before the fake starts.
start_run long 20s
B=$RUN
for _ in $(seq 38); do [ -s "$TMP/child.pid" ] && break; sleep 0.5; done
CHILD=$(cat "$TMP/child.pid") || fail "the fake claude never started its child"
kill -0 "$CHILD" 2>/dev/null || fail "the child sleep $CHILD is not running before the deadline"
code=0
run wait "$B" --timeout 60s >/dev/null || code=$?
[ "$code" = 4 ] || fail "wait $B exited $code, not 4"
row=$(query "SELECT status, cost_micros, (SELECT detail FROM run_events WHERE run_id = runs.id AND kind = 6) FROM runs WHERE id = '$B'")
echo "   row: $row (status|cost_micros|end event)"
[ "$row" = "7|5000|timeout (timeout)" ] || fail "deadline run row is $row"
if kill -0 "$CHILD" 2>/dev/null; then fail "the child sleep $CHILD outlived its unit"; fi
unit_gone "$B"
echo "   ok: timeout, estimated cost recorded, child sleep $CHILD gone, unit gone"

echo "c. a run in a folder that does not exist"
start_run gone 60s "$TMP/gone"
C=$RUN
code=0
run wait "$C" --timeout 20s >/dev/null || code=$?
row=$(query "SELECT status, (SELECT detail FROM run_events WHERE run_id = runs.id AND kind = 6) FROM runs WHERE id = '$C'")
echo "   row: $row (status|end event), wait exited $code"
[ "$row" = "6|failed (exit-code)" ] || fail "missing folder row is $row"
unit_gone "$C"
echo "   ok: failed at once, recorded by finish, unit gone"
echo "PASS"
