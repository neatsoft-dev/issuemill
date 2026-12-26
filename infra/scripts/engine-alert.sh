#!/bin/sh
# engine-alert.sh <title> <body>: one urgent push that a broken installation can still send.
#
# First `deno task engine:push`, cut off after 60 seconds. When that fails, a plain curl to the
# same ntfy topic, so a merge that breaks how tasks start cannot silence the alarm. The fallback
# follows libs/server/engine-pushes/settings.ts and sends only when ENGINE_PUSHES_LIVE is exactly
# `true`, which keeps a development copy off the owner's topic. It reads only the settings it
# names, never prints a value, and hands curl the url and token on stdin, never as arguments.
#
# Exit 0 when either went out, else 1 with one line on stderr.
set -eu
export LC_ALL=C

[ $# -eq 2 ] || {
  echo "usage: engine-alert.sh <title> <body>" >&2
  exit 2
}

scripts=$(dirname "$0")
root=$scripts/../..

if /bin/sh "$scripts/engine-db-env.sh" timeout -k 5 60 \
  deno task --config="$root/deno.jsonc" engine:push --urgent --title "$1" "$2"; then
  exit 0
fi

fail() {
  echo "engine-alert: the push did not go out: $1" >&2
  exit 1
}

# The value of the last `$1=` line of file $2, as value() in engine-db-env.sh reads it.
value() {
  v=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$1[[:space:]]*=//p" "$2" |
    tail -n 1 | tr -d '\r' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  case $v in
  \"*\" | \'*\') v=${v#?} && v=${v%?} ;;
  esac
  printf '%s' "$v"
}

env=$root/infra/envs/.env
[ -f "$env" ] || env=$root/infra/envs/.env.prod
[ -r "$env" ] || fail "no readable env file in infra/envs"
[ "$(value ENGINE_PUSHES_LIVE "$env")" = true ] || fail "ENGINE_PUSHES_LIVE is not true"

topic=$(value ENGINE_NTFY_TOPIC "$env")
case $topic in '' | *[!A-Za-z0-9_-]*) fail "ENGINE_NTFY_TOPIC is missing or invalid" ;; esac
[ ${#topic} -le 64 ] || fail "ENGINE_NTFY_TOPIC is missing or invalid"

url=$(value ENGINE_NTFY_URL "$env")
if [ -n "$url" ]; then
  prefix=ENGINE_
  token=$(value ENGINE_NTFY_TOKEN "$env")
else
  prefix=
  accounts=$(value ENGINE_ACCOUNTS_FILE "$env")
  accounts=${accounts:-infra/envs/.env.accounts}
  case $accounts in /*) ;; *) accounts=$root/$accounts ;; esac
  [ -f "$accounts" ] && [ -r "$accounts" ] || fail "the accounts file cannot be read"
  url=$(value NTFY_URL "$accounts")
  token=$(value NTFY_TOKEN "$accounts")
fi

# A `"` or `\` would end or escape curl's quoted config value, so both are refused.
case $url in
*[[:space:]\"\\]*) fail "${prefix}NTFY_URL is invalid" ;;
http://?* | https://?*) ;;
*) fail "${prefix}NTFY_URL is missing or invalid" ;;
esac
[ ${#url} -le 508 ] || fail "${prefix}NTFY_URL is invalid"
case $token in
*[!!-~]* | *[\"\\]*) fail "${prefix}NTFY_TOKEN is invalid" ;;
esac
[ ${#token} -le 500 ] || fail "${prefix}NTFY_TOKEN is invalid"

# printf is the shell's own, so no value shows in a process list. -q: no curlrc. No -L: curl
# follows no redirect, which could carry the token elsewhere.
{
  printf 'url = "%s/%s"\n' "${url%/}" "$topic"
  [ -z "$token" ] || printf 'header = "Authorization: Bearer %s"\n' "$token"
} | curl -q --fail --silent --globoff --max-time 20 --output /dev/null \
  --header "Title: $1" --header "Priority: urgent" --data-raw "$2" --config - ||
  fail "curl failed"
