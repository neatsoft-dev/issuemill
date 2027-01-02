#!/usr/bin/env bash
set -euo pipefail

tag=${CI_COMMIT_TAG:?}
sha=${CI_COMMIT_SHA:?}

resolved=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}") || {
  echo "Refusing to publish $tag: local tag ref refs/tags/$tag is missing." >&2
  exit 1
}
[[ $resolved == "$sha" ]] || {
  echo "Refusing to publish $tag: tag points to $resolved, not $sha." >&2
  exit 1
}

skip_reason=""
if [[ $(git cat-file -t "refs/tags/$tag") == "tag" ]]; then
  body=$(git cat-file tag "refs/tags/$tag" | sed '1,/^$/d')
  skip_lines=()
  while IFS= read -r line; do
    if [[ $line == skip-translations:* ]]; then
      skip_lines+=("$line")
    fi
  done <<< "$body"

  if (( ${#skip_lines[@]} > 1 )); then
    echo "Refusing to publish $tag: multiple skip-translations lines found." >&2
    exit 1
  fi
  if (( ${#skip_lines[@]} == 1 )); then
    line=${skip_lines[0]}
    if [[ ! $line =~ ^skip-translations:\ (.*)$ ]]; then
      echo "Refusing to publish $tag: malformed skip-translations line (expected 'skip-translations: <reason>')." >&2
      exit 1
    fi
    reason=${BASH_REMATCH[1]}
    if [[ $reason =~ ^[[:space:]]*$ ]]; then
      echo "Refusing to publish $tag: skip-translations reason must not be empty." >&2
      exit 1
    fi
    if [[ $reason =~ [[:cntrl:]] ]]; then
      echo "Refusing to publish $tag: skip-translations reason must not contain control characters." >&2
      exit 1
    fi
    skip_reason=$reason
  fi
fi

if [[ -n $skip_reason ]]; then
  echo "Skipping pending translation gate for $tag: $skip_reason"
  deno task i18n:pending
  exit 0
fi

if ! deno task i18n:pending --strict; then
  echo "Refusing to publish $tag: pending translations remain. Run 'deno task i18n:pending' to list them, or tag with 'skip-translations: <reason>' for an urgent release." >&2
  exit 1
fi
