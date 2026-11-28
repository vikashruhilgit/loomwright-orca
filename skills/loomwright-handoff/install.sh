#!/usr/bin/env bash
# Gives one Orca bot the loomwright-handoff skill: writes this folder's SKILL.md to
# <bots dir>/<bot>/skills/loomwright-handoff/SKILL.md (where Orca looks for a bot's own skills and
# links them for each chat it starts), with <checkout> and <dev-bot> filled in.
#
#   bash <checkout>/skills/loomwright-handoff/install.sh <bot name> [--dry-run]
#
# Run it from this checkout, the one the skill's commands will use (keep it; do not run it from a
# worktree you will delete). It writes only that one file. ORCA_BOTS_DIR overrides ~/.orca/bots.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
checkout=$(cd "$here/../.." && pwd -P)
bot=${1:-}
dry=${2:-}
if [ -z "$bot" ] || [ "${bot#-}" != "$bot" ]; then
  echo "usage: install.sh <bot name> [--dry-run]" >&2
  exit 2
fi
case "$bot" in
  *[!A-Za-z0-9._:@/+-]* | */* | .* ) echo "install.sh: not a bot name: $bot" >&2; exit 2 ;;
esac
if [ "$bot" = "pr-merge" ]; then
  echo "install.sh: pr-merge is the merge bot; this skill is for dev bots (docs/bots/pr-merge.md is its SOUL)" >&2
  exit 2
fi
bots_dir=${ORCA_BOTS_DIR:-$HOME/.orca/bots}
home="$bots_dir/$bot"
if [ ! -f "$home/bot.json" ]; then
  echo "install.sh: no bot $bot ($home/bot.json not found); see orca bot list" >&2
  exit 1
fi
if [ ! -f "$checkout/cli/lib/cli/src/handoff-step.js" ]; then
  echo "install.sh: $checkout has no cli/lib/cli/src/handoff-step.js; run it from a loomwright-orca checkout" >&2
  exit 1
fi
# The checkout path goes into sed's replacement: escape \ & and the | delimiter.
esc() { printf '%s' "$1" | sed -e 's/[\\&|]/\\&/g'; }
rendered=$(sed -e "s|<checkout>|$(esc "$checkout")|g" -e "s|<dev-bot>|$(esc "$bot")|g" "$here/SKILL.md")
target="$home/skills/loomwright-handoff/SKILL.md"
if [ "$dry" = "--dry-run" ]; then
  printf '%s\n' "$rendered"
  echo "--- (dry run: would write $target)" >&2
  exit 0
fi
mkdir -p "$(dirname "$target")"
printf '%s\n' "$rendered" > "$target.tmp"
mv "$target.tmp" "$target"
echo "wrote $target (checkout $checkout). It applies from $bot's next chat."
