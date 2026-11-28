#!/usr/bin/env bash
# Updates the checkout the installed claim guard runs from, to origin/main, and only to a commit
# that is main on GitHub with every check green. This is the one change to that checkout an agent
# may make: the guard allows exactly `bash <checkout>/hooks/claim-guard/update.sh` (or the path
# alone), with no arguments, and refuses every other git command there (docs/GUARD.md).
#
#   hooks/claim-guard/update.sh               # update this script's own checkout
#   hooks/claim-guard/update.sh <checkout>    # another checkout (tests; the guard refuses it)
#
# Refuses (exit 2, nothing changed) unless:
#   1. the checkout is on `main`, has no tracked changes and no untracked files under hooks/, and
#      its origin is github.com/vikashruhilgit/loomwright-orca;
#   2. `git fetch origin main` brings the commit GitHub says main is, and moving to it is a
#      fast-forward;
#   3. that commit's check runs and commit statuses on GitHub are all success (pending: exit 75,
#      try later).
# Then it runs `git merge --ff-only`, checks that hooks/claim-guard/lib matches its sources
# (build.sh --check, in a scratch worktree so the live lib/ never disappears mid-session), and on
# failure resets back to the previous commit (exit 1). Applied updates and rollbacks are logged to
# hooks/claim-guard/updates.log (git-ignored; inside the folder the guard protects).
#
# The ~/.claude/settings.json entry does not change: it names this checkout's lib/, which is
# what moves. Honest limit: anyone who can merge to loomwright-orca main can change the guard.
set -euo pipefail

REPO=vikashruhilgit/loomwright-orca

main() {
  local here checkout
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  if [ $# -gt 1 ]; then echo "usage: update.sh [<checkout>]" >&2; exit 64; fi
  checkout=${1:-$here/../..}
  checkout=$(cd "$checkout" 2>/dev/null && pwd -P) || refuse "no such checkout: ${1:-}"

  # Git with no hooks and no fsmonitor: a planted .git/hooks/post-merge must not run as part of
  # an update.
  g() { git -C "$checkout" -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }

  local top
  top=$(g rev-parse --show-toplevel 2>/dev/null) || refuse "$checkout is not a git checkout"
  [ "$(cd "$top" && pwd -P)" = "$checkout" ] || refuse "$checkout is not the top of its checkout ($top is)"

  # 1. On main, clean, and the right origin.
  local branch
  branch=$(g symbolic-ref --quiet --short HEAD 2>/dev/null || echo '(detached)')
  [ "$branch" = main ] || refuse "the checkout is on $branch, not main"
  [ -z "$(g status --porcelain --untracked-files=no)" ] || refuse "the checkout has tracked changes:
$(g status --short --untracked-files=no | head -20)"
  [ -z "$(g status --porcelain --untracked-files=all -- hooks)" ] || refuse "the checkout has untracked files under hooks/:
$(g status --short --untracked-files=all -- hooks | head -20)"
  local url
  # The configured URL as written (`config --get`, not `remote get-url`, which applies insteadOf).
  url=$(g config --get remote.origin.url || true)
  if ! printf '%s' "$url" | grep -Eqi '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)vikashruhilgit/loomwright-orca(\.git)?/?$'; then
    refuse "origin is '${url:-unset}', not github.com/$REPO"
  fi

  # One update at a time.
  # (UPDATE_LOCK is global: the EXIT trap runs after main has returned.)
  UPDATE_LOCK="$(g rev-parse --absolute-git-dir)/loomwright-guard-update.lock"
  mkdir "$UPDATE_LOCK" 2>/dev/null || refuse "another update is running ($UPDATE_LOCK); try later" 75
  trap 'rmdir "$UPDATE_LOCK" 2>/dev/null || true' EXIT

  # 2. Fetch, and take only the commit GitHub itself says main is.
  local gh old target remote_main
  gh=$(find_gh) || refuse "gh not found"
  old=$(g rev-parse HEAD)
  g fetch --quiet --no-tags origin main || refuse "git fetch origin main failed; try later" 75
  target=$(g rev-parse FETCH_HEAD)
  remote_main=$("$gh" api "repos/$REPO/git/ref/heads/main" --jq .object.sha 2>/dev/null) ||
    refuse "could not read main from GitHub (gh api repos/$REPO/git/ref/heads/main); try later" 75
  if [ "$remote_main" != "$target" ]; then
    refuse "the fetch brought $target, but GitHub says main is ${remote_main:-?} (main moved, or origin does not fetch from GitHub); try later" 75
  fi
  if [ "$old" = "$target" ]; then
    echo "already at origin/main ($old); nothing to do."
    exit 0
  fi
  g merge-base --is-ancestor "$old" "$target" || refuse "moving $old to $target is not a fast-forward (the checkout has commits main does not)"

  # 3. Every check on the target green.
  checks_green "$gh" "$target"

  # 4. Fast-forward, then check lib/ against its sources; roll back on any failure.
  echo "updating $checkout: $old -> $target"
  if ! g merge --quiet --ff-only "$target"; then
    rollback "$old" "$target" "git merge --ff-only failed"
  fi
  if ! build_check "$target"; then
    rollback "$old" "$target" "hooks/claim-guard/lib does not match its sources at $target (build.sh --check)"
  fi
  log_line "$old" "$target" applied
  echo "updated: $old -> $target"
}

refuse() {
  echo "update.sh refused: $1" >&2
  exit "${2:-2}"
}

find_gh() {
  local c
  for c in "$(command -v gh 2>/dev/null || true)" /opt/homebrew/bin/gh /usr/local/bin/gh; do
    if [ -n "$c" ] && [ -x "$c" ]; then printf '%s' "$c"; return 0; fi
  done
  return 1
}

# All check runs completed with conclusion success, and all commit statuses success. At least one
# check must exist. GitHub reports a combined status of "pending" when there are no statuses at
# all, so statuses count only when there are some.
checks_green() {
  local gh=$1 sha=$2 runs statuses line name status conclusion n=0 pending="" red=""
  runs=$("$gh" api --paginate "repos/$REPO/commits/$sha/check-runs?per_page=100" \
    --jq '.check_runs[] | [.name, .status, (.conclusion // "")] | @tsv' 2>/dev/null) ||
    refuse "could not read the check runs of $sha; try later" 75
  while IFS=$'\t' read -r name status conclusion; do
    [ -n "$name" ] || continue
    n=$((n + 1))
    if [ "$status" != completed ]; then pending="$pending $name($status)"
    elif [ "$conclusion" != success ]; then red="$red $name($conclusion)"; fi
  done <<<"$runs"
  statuses=$("$gh" api --paginate "repos/$REPO/commits/$sha/statuses?per_page=100" \
    --jq '.[] | [.context, .state] | @tsv' 2>/dev/null) ||
    refuse "could not read the commit statuses of $sha; try later" 75
  # /statuses lists every report, newest first: the first line per context is its state.
  local seen=" "
  while IFS=$'\t' read -r name status; do
    [ -n "$name" ] || continue
    case "$seen" in *" $name "*) continue ;; esac
    seen="$seen$name "
    n=$((n + 1))
    case "$status" in
      success) ;;
      pending) pending="$pending $name(pending)" ;;
      *) red="$red $name($status)" ;;
    esac
  done <<<"$statuses"
  [ -z "$red" ] || refuse "checks on $sha are not green:$red"
  [ -z "$pending" ] || refuse "checks on $sha are still running:$pending; try later" 75
  [ "$n" -gt 0 ] || refuse "$sha has no checks on GitHub yet; try later" 75
}

# build.sh --check at the new commit, in a scratch worktree: it deletes and rebuilds lib/, which
# must not happen under a hook that is running from this checkout.
build_check() {
  local sha=$1 scratch ok=0
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/guard-update.XXXXXX")
  if g worktree add --quiet --detach "$scratch/c" "$sha" >/dev/null 2>&1; then
    if (cd "$scratch/c" && bash hooks/claim-guard/build.sh --check); then ok=1; fi
    g worktree remove --force "$scratch/c" >/dev/null 2>&1 || true
  else
    echo "could not make a scratch worktree at $sha" >&2
  fi
  rm -rf "$scratch"
  g worktree prune >/dev/null 2>&1 || true
  # The live checkout must now be exactly the new commit.
  [ "$ok" = 1 ] && [ "$(g rev-parse HEAD)" = "$sha" ] && [ -z "$(g status --porcelain --untracked-files=all -- hooks)" ]
}

rollback() {
  local old=$1 new=$2 why=$3
  echo "update.sh: $why; resetting to $old" >&2
  g reset --quiet --hard "$old"
  g clean -fdq -- hooks/claim-guard/lib
  log_line "$old" "$new" "rolled back: $why"
  exit 1
}

who() {
  local id="${USER:-$(id -un 2>/dev/null || echo '?')}@$(hostname -s 2>/dev/null || echo '?')"
  [ -z "${LOOMWRIGHT_CLAIM_HOLDER:-}" ] || id="$id holder=$LOOMWRIGHT_CLAIM_HOLDER"
  [ "${CLAUDECODE:-}" != 1 ] || id="$id (Claude Code)"
  printf '%s' "$id"
}

log_line() {
  local log="$checkout/hooks/claim-guard/updates.log"
  printf '%s %s -> %s by %s: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$(who)" "$3" >>"$log"
}

# Everything runs from main(), parsed in full before it starts, so the fast-forward rewriting this
# very file cannot change the script bash is in the middle of reading.
main "$@"
exit
