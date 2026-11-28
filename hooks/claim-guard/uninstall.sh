#!/usr/bin/env bash
# Removes the Loomwright claim guard hook from Claude Code's settings. Same flags as install.sh.
set -euo pipefail
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/install.sh" --uninstall "$@"
