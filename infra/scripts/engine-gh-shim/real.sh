#!/bin/sh
echo run >> ../seen/real
printf '%s\0' "$@" > ../seen/args
/usr/bin/cat > ../seen/stdin
printf %s "${GH_TOKEN-unset} ${GITHUB_TOKEN-unset}" > ../seen/tokens
exit 3
