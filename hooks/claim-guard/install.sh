#!/usr/bin/env bash
# Adds the Loomwright claim guard to Claude Code's user settings as a PreToolUse hook on Bash and
# the file tools, so every Claude Code session on this machine (Orca terminal, Orca chat /
# structured worker, Orca bot, plain `claude`) refuses writes to a PR someone else has claimed,
# and agent writes to the plugin's settings store; and the daily usage budget's UserPromptSubmit
# gate (budget-prompt.js beside main.js; docs/BUDGET.md). Idempotent.
#
#   hooks/claim-guard/install.sh --dry-run                # print the exact diff, change nothing
#   hooks/claim-guard/install.sh                          # apply it (backs the file up first)
#   hooks/claim-guard/install.sh --settings <file> ...    # another settings file (tests)
#   hooks/claim-guard/uninstall.sh [--dry-run] [--settings <file>]
#
# The hook runs this checkout's hooks/claim-guard/lib with the node found now (or --node): keep
# the checkout where it is, and re-run install after moving it or changing node.
#
# Owner only, from a plain terminal. Changing the real user settings is refused inside a Claude
# Code session (CLAUDECODE=1 in its Bash tool), so an agent cannot remove or move the guard; the
# hook also refuses an agent's call to this script by its text (docs/GUARD.md). Neither proves who
# is typing: an agent that unsets CLAUDECODE and hides the call in another script gets past both.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
mode=install
dry=0
settings="${HOME}/.claude/settings.json"
node=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --uninstall) mode=uninstall ;;
    --settings) settings="${2:?--settings needs a file}"; shift ;;
    --node) node="${2:?--node needs a path}"; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 64 ;;
  esac
  shift
done

# The real user settings, however they are spelled (a symlink, ~ expanded, a trailing slash).
real_user_settings() {
  local f="$1" d
  d=$(cd "$(dirname "$f")" 2>/dev/null && pwd -P) || { printf '%s' "$f"; return; }
  printf '%s/%s' "$d" "$(basename "$f")"
}
if [ "$dry" -eq 0 ] && [ "${CLAUDECODE:-}" = "1" ] &&
  [ "$(real_user_settings "$settings")" = "$(real_user_settings "${HOME}/.claude/settings.json")" ]; then
  echo "refused: this is a Claude Code session (CLAUDECODE=1), and $settings is the real user settings." >&2
  echo "The owner runs $(basename "$0") from a plain terminal, outside Claude Code. --dry-run and --settings <other file> work here." >&2
  exit 3
fi

if [ -z "$node" ]; then node=$(command -v node || true); fi
if [ -z "$node" ] || [ ! -x "$node" ]; then
  echo "node not found; pass --node <path to node 18 or newer>" >&2
  exit 1
fi
major=$("$node" -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 18 ]; then echo "node $major is too old; need 18 or newer" >&2; exit 1; fi

lib="$here/lib/hooks/claim-guard/src"
script="$lib/main.js"
if [ ! -f "$script" ] || [ ! -f "$lib/settings-cli.js" ]; then
  echo "missing $script; run hooks/claim-guard/build.sh" >&2
  exit 1
fi

proposed=$(mktemp "${TMPDIR:-/tmp}/claim-guard-settings.XXXXXX")
trap 'rm -f "$proposed"' EXIT
status=0
"$node" "$lib/settings-cli.js" "$mode" "$settings" "$node" "$script" > "$proposed" || status=$?
if [ "$status" -eq 10 ]; then
  echo "$settings: claim guard and budget prompt gate already $( [ "$mode" = install ] && echo installed || echo absent ); nothing to change."
  exit 0
elif [ "$status" -ne 0 ]; then
  exit "$status"
fi

current="$settings"
[ -f "$settings" ] || current=/dev/null
diff -u --label "$settings" --label "$settings ($mode)" "$current" "$proposed" || true

if [ "$dry" -eq 1 ]; then
  echo "(dry run: $settings not changed)"
  exit 0
fi

mkdir -p "$(dirname "$settings")"
if [ -f "$settings" ]; then
  backup="$settings.bak-claim-guard-$(date +%Y%m%d%H%M%S)"
  cp -p "$settings" "$backup"
  echo "backup: $backup"
fi
# Write in place (cat >) so the file keeps its mode and any symlink stays a symlink.
cat "$proposed" > "$settings"
echo "$settings: claim guard and budget prompt gate ${mode}ed."
