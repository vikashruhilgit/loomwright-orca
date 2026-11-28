#!/usr/bin/env bash
# Rebuilds cli/lib from the TypeScript sources (cli/src plus the src/ modules it imports, compiled,
# not copied). `--check` fails when the committed lib/ differs from a fresh build, which is how CI
# keeps the bot CLIs and the worker from drifting apart.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd "$here/.." && pwd -P)
rm -rf "$here/lib"
npx --yes -p typescript@5.6.3 tsc -p "$here/tsconfig.build.json"
printf '{\n  "type": "commonjs"\n}\n' > "$here/lib/package.json"
if [ "${1:-}" = "--check" ]; then
  untracked=$(git -C "$root" ls-files --others --exclude-standard -- cli/lib)
  if [ -n "$untracked" ] || ! git -C "$root" diff --quiet -- cli/lib; then
    echo "cli/lib is stale: run cli/build.sh and commit the result." >&2
    [ -z "$untracked" ] || printf 'untracked: %s\n' $untracked >&2
    git -C "$root" --no-pager diff --stat -- cli/lib >&2
    exit 1
  fi
  echo "cli/lib matches its sources."
fi
