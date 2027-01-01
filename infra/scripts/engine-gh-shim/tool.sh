#!/bin/sh
if [ "${0##*/}" = deno ]; then
  printf '%s\n' "$PWD" "$@" "$ENGINE_RUN_ID" "$DB_HOST" "$DB_PORT" "${DB_PASS-unset}" > "${0%/*}/../seen/check"
  case $ENGINE_RUN_ID in
    automated) exit 0 ;;
    manual) echo '{"success":false,"error":"manual merge required"}' ;;
    missing) echo '{"success":false,"error":"no such project"}' ;;
    *) echo '{"success":false,"error":"private database error"}'; echo 'private detail' >&2 ;;
  esac
  exit 1
fi
{ /usr/bin/env; printf '%s\n' "$@"; } >> ../seen/others
if [ "${0##*/}" = "$FAIL_ONCE" ]; then
  # On a retry, run the normal tool so even a recursive shim finishes.
  if [ ! -f ../seen/probes ]; then
    echo run > ../seen/probes
    case $FAIL_ONCE in
      head) exit 1 ;;
      grep)
        # Drain the pipe so a SIGPIPE in head cannot mask the grep error.
        /usr/bin/cat >/dev/null
        exit 2 ;;
    esac
  fi
  echo run >> ../seen/probes
fi
exec "/usr/bin/${0##*/}" "$@"
