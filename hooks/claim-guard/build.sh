#!/usr/bin/env bash
# Rebuilds hooks/claim-guard/lib from the TypeScript sources (src/guard.ts, src/claim.ts and
# src/gh.ts are compiled from the plugin's own src/, not copied). `--check` fails when the
# committed lib/ differs from a fresh build, which is how CI keeps the hook and the worker from
# drifting apart.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
rm -rf "$here/lib"
npx --yes -p typescript@5.6.3 tsc -p "$here/tsconfig.build.json"
printf '{\n  "type": "commonjs"\n}\n' > "$here/lib/package.json"
if [ "${1:-}" = "--check" ]; then
  # A fresh build must equal what is checked in (the index: HEAD in CI, staged files locally).
  untracked=$(git -C "$root" ls-files --others --exclude-standard -- hooks/claim-guard/lib)
  if [ -n "$untracked" ] || ! git -C "$root" diff --quiet -- hooks/claim-guard/lib; then
    echo "hooks/claim-guard/lib is stale: run hooks/claim-guard/build.sh and commit the result." >&2
    [ -z "$untracked" ] || printf 'untracked: %s\n' $untracked >&2
    git -C "$root" --no-pager diff --stat -- hooks/claim-guard/lib >&2
    exit 1
  fi
  echo "hooks/claim-guard/lib matches its sources."
fi
