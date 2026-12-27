#!/bin/sh
{ /usr/bin/env; printf '%s\n' "$@"; } >> ../seen/others
exec "/usr/bin/${0##*/}" "$@"
