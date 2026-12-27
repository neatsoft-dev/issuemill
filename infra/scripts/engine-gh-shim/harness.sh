#!/bin/sh
echo run >> ../seen/harness
{ /usr/bin/env; printf '%s\n' "$@"; } >> ../seen/others
[ "$(/usr/bin/wc -l < ../seen/harness)" -lt 5 ] || exit 99
self=${0%/gh}
path=
IFS=:
for dir in $PATH; do
  [ "$dir" = "$self" ] || path=${path:+$path:}$dir
done
unset IFS
real=$(PATH=$path && command -v gh) || exit 98
exec "$real" "$@"
