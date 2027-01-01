# Sourced by the `codex`, `agy` and `claude-as` of infra/bin, so `$0` is that file. It execs the
# real program, the first one of that name on PATH that is no such shim. Inside a run (AGENT_RUN_ID
# set, even to nothing) it first asks engine-account-call.ts whether the owner paused the account
# the call would use or a usage limit holds it, and refuses the call if so or if it cannot tell.
# For `codex` the check also reads the session files of the folder the call would use, its one read
# permission, to remember a limit an earlier call met.
# Variables are set only in subshells: setting one the caller exported would change it for the real program too, so the real
# program's path is kept as `$1`, before the call's own arguments.
# Design: docs/engine-runs.md, "Inside a run".
set -- "$(
  self=$(readlink -f "$0")
  name=${self##*/}
  set -f
  IFS=:
  for dir in $PATH; do
    [ -f "$dir/$name" ] && [ -x "$dir/$name" ] || continue
    # Keep binary bytes in the pipe. Report a head failure separately from grep's status.
    case $(
      exec 3>&1
      { head -c 100 "$dir/$name" || echo error >&3; } | grep -q agent-run-account-shim
      echo "$?"
    ) in
      0) continue ;;
      1) ;;
      *) echo "$name: cannot inspect $dir/$name" >&2; exit 1 ;;
    esac
    printf '%s\n' "$dir/$name"
    exit 0
  done
  echo "$name: no $name on PATH besides the agent-run wrapper $self" >&2
)" "$@"
[ -n "$1" ] || exit 127

if [ -n "${AGENT_RUN_ID+set}" ]; then (
  self=$(readlink -f "$0")
  name=${self##*/}
  root=${self%/infra/bin/*}
  file=$root/infra/envs/.env
  [ -f "$file" ] || file=$root/infra/envs/.env.prod
  status=0
  # A clean environment, since `--env-file` never overrides a set variable and a lead's shell may
  # hold another database's DB_*. No stdin, which is the real program's prompt.
  # shellcheck disable=SC2016 # the inner shell expands its own arguments
  env -i PATH="$PATH" ${HOME+"HOME=$HOME"} ${CODEX_HOME+"CODEX_HOME=$CODEX_HOME"} \
    ${DENO_DIR+"DENO_DIR=$DENO_DIR"} AGENT_RUN_ID="$AGENT_RUN_ID" \
    timeout -k 5 30 sh "$root/infra/scripts/engine-db-env.sh" sh -c \
    'r=/dev/null; [ "$3" != codex ] || r=${CODEX_HOME:-${HOME-}/.codex}/sessions
      case $r in *,*) r=/dev/null ;; esac # a comma would grant Deno a second path
      exec deno run -q --no-prompt --frozen --config "$2/deno.jsonc" --env-file="$1" -E \
      "-N=$DB_HOST:$DB_PORT" "-R=$r" "$2/infra/scripts/engine-account-call.ts" "$3" "$4"' \
    sh "$file" "$root" "$name" "${2-}" </dev/null >&2 || status=$?
  if [ "$status" != 0 ]; then
    # The check prints its own reason when it exits 1.
    [ "$status" = 1 ] ||
      echo "$name: cannot tell whether the account is paused: the check ended $status" >&2
    exit 1
  fi
) || exit 1; fi
exec "$@"
