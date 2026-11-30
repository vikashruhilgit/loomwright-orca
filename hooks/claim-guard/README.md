# Claim guard for Claude Code (PreToolUse hook)

The Orca plugin's guard (`agent.tool.before`) only reaches Claude Code agents in Orca
**terminals**. Orca chat / structured sessions, bots among them, run Claude Code with no plugin
hook (`ORCA_STRUCTURED_SESSION=1`; the Orca-side fix is tracked in
[#3](https://github.com/vikashruhilgit/loomwright-orca/issues/3)).
This hook closes that gap from Claude Code's side. It also applies each set-up project's merge and
push policy and refuses agent edits to settings files (Claude Code's, Orca's, the plugin store, this
hook's own files): [docs/GUARD.md](../../docs/GUARD.md). It is a `PreToolUse` command hook on
`Bash|Write|Edit|MultiEdit|NotebookEdit` that refuses a command writing to a PR someone else holds
a live claim on ([docs/CLAIM.md](../../docs/CLAIM.md)), and any agent write to the plugin's
settings store ([docs/PROJECTS.md](../../docs/PROJECTS.md#the-guard); decided from the tool call
alone, in every repo, with no GitHub call). Once it is in `~/.claude/settings.json`, it runs in every
Claude Code session on the machine: Orca terminal, Orca chat / structured worker, Orca bot, and
plain `claude`.

## What it decides, and from what

- **Scope: repos of the owners in `LOOMWRIGHT_CLAIM_OWNERS` only** (comma or space separated,
  case-insensitive, default `vikashruhilgit`). The owner is resolved from the write itself: `-R`,
  a PR URL, a GitHub push URL, or the `origin` remote of the checkout the command runs in. A write
  to any other owner's repo, or one whose repo cannot be resolved, is **allowed at once, without
  calling GitHub**. So a GitHub outage, or a logged-out `gh`, can never block work outside those
  repos.

- **Which commands are PR writes** comes from `src/guard.ts` (`findWrites` and `decide`), the same
  code the Orca worker runs: `gh pr merge|close|reopen|edit|comment|review|ready|lock|unlock|update-branch`,
  `gh api` non-GET calls to `repos/{o}/{r}/pulls|issues/{n}…`, and `git push` (by branch). Anything
  else returns at once, with no GitHub call.
- **The claims** are read from GitHub directly, through `gh` (`src/gh.ts`, also shared). The hook
  lists the repo's open PRs with the REST pulls list (to find PRs carrying `loomwright:claimed`),
  then reads each PR's marker comments. A PR the command names by number is read even when it has
  no label, because the marker comment is the claim and the label is not.
- **The repo and branch** come from the command (`-R`, a PR URL, a GitHub push URL) or from git at
  the hook's `cwd`, or at the `cd <dir>` / `git -C <dir>` the command uses.
- **Cache:** GitHub reads are reused for 15 s (`LOOMWRIGHT_CLAIM_CACHE_SECONDS`, `0` turns it
  off). They are stored as files under `<tmpdir>/loomwright-claim-guard`. So a claim taken
  elsewhere is enforced at most about 15 s later, and a release takes effect at most about 15 s
  later. Expiry is computed at decision time, so the cache never stretches a lease.

`hooks/claim-guard/lib/` is that TypeScript compiled to CommonJS, so the hook runs on plain
`node` 18 or newer with no build step. `lib/` is committed, and CI rebuilds it and fails on any
difference (`build.sh --check`). The hook therefore cannot drift from `src/guard.ts`.

## Fails closed

If a command is a PR write to a guarded owner's repo and its claims cannot be read (gh missing or logged out, GitHub
down, a timeout), the command is **refused**. The reason says why, and that the guard fails
closed. The reasons for this choice:

- The hook exists for unattended bots, where the harm it prevents is a write onto a PR another
  automation holds.
- A refused write can be retried, and in a GitHub outage the write would mostly fail anyway.
- Commands that are not PR writes, and writes to repos outside the guarded owners, never touch
  GitHub, so an outage does not stop them.

There are limits, stated plainly:

- **Infrastructure failures fail open.** Claude Code treats a hook that cannot start or crashes
  before it answers as a non-blocking error, and the command runs. That covers node gone, the
  checkout moved or deleted, and the 60 s hook timeout. Keep the checkout the hook points at in
  place, and re-run `install.sh` after moving it.
- **The command text is all it reads.** A script that calls `gh` or `git push` internally
  (`bash x.sh`) is not seen, the same as in the Orca guard.
- **PR writes: the `Bash` tool only.** MCP or other tools that write to GitHub are not seen. The
  settings-store check also covers `Write`, `Edit`, `MultiEdit` and `NotebookEdit`.
- **An install from before the settings guard** matches `Bash` only. Re-run `install.sh`; it
  replaces its own entry with the wider matcher.
- **The kill switch:** `LOOMWRIGHT_CLAIM_GUARD=off` in a session's environment turns the guard
  off for that session.

## Who the session is

Set `LOOMWRIGHT_CLAIM_HOLDER=<holder id>` in a session's environment, and that session may write
to PRs it holds. There is no implicit default. A session that sets nothing is refused on every
claimed PR, including claims its own Orca took with the plugin's default `orca-bot@<host>`. A
single command can declare its holder instead:

```sh
LOOMWRIGHT_CLAIM_HOLDER=loomwright@ci-runner-3 gh pr comment 42 -b "…"
```

The holder is a declaration, not an authentication. The guard protects automations from each
other's accidents. It is not a defence against a session that wants to get around it.

## Install

```sh
hooks/claim-guard/install.sh --dry-run    # prints the exact diff to ~/.claude/settings.json
hooks/claim-guard/install.sh              # applies it; backs the file up first
hooks/claim-guard/uninstall.sh [--dry-run]
```

- **What install adds:** one `PreToolUse` group, `{"matcher": "Bash|Write|Edit|MultiEdit|NotebookEdit", "hooks": [{"type": "command",
  "command": "'<node>' '<checkout>/hooks/claim-guard/lib/hooks/claim-guard/src/main.js' # loomwright-claim-guard", "timeout": 60}]}`.
  It is appended after the hooks already there, and every other part of the file is left as is.
- **Re-running install** changes nothing. If the checkout or node path changed, it replaces its
  own entry.
- **And the budget's prompt gate:** install also adds one `UserPromptSubmit` group,
  `{"hooks": [{"type": "command", "command": "'<node>' '<checkout>/hooks/claim-guard/lib/hooks/claim-guard/src/budget-prompt.js' # loomwright-budget-prompt", "timeout": 10}]}`,
  after any prompt hooks already there ([docs/BUDGET.md](../../docs/BUDGET.md#enforcement)).
- **Uninstall** removes only the entries ending in `# loomwright-claim-guard` and
  `# loomwright-budget-prompt`.
- **Other files:** `--settings <file>` targets another settings file (for example
  `claude -p --settings <file>` in tests), and `--node <path>` picks the node.

Run install from a checkout that stays put, not from a worktree you will delete. The installed
command names that checkout's `lib/`.

**Owner only, from a plain terminal.** Inside a Claude Code session (`CLAUDECODE=1`) install and
uninstall refuse to change the real user settings (exit 3); `--dry-run` and `--settings <other file>`
still work. The hook refuses an agent's call to them, edits to `hooks/claim-guard/` of the installed
checkout, and git commands that rewrite that checkout. Neither proves who is typing
([GUARD.md](../../docs/GUARD.md#owner-or-agent-the-install--uninstall-scripts)).

## Update

```sh
bash <checkout>/hooks/claim-guard/update.sh
```

This updates the checkout the hook runs from to `origin/main`. It is the one command the guard lets
an agent run there, and only exactly as written above: no arguments, prefixes, pipes or chains. It
refuses unless all of these hold:

- the checkout is on a clean `main`, with origin `github.com/vikashruhilgit/loomwright-orca`;
- the move is a fast-forward to the commit GitHub says `main` is;
- every check on that commit is green. Pending checks get exit 75, "try later".

After `git merge --ff-only` it runs `build.sh --check` in a scratch worktree, and resets back to
the old commit if that fails. Each update or rollback is logged to `hooks/claim-guard/updates.log`.
The `settings.json` entry does not change. A checkout installed before `update.sh` existed needs
one `git pull` by the owner first.

The limit: anyone who can merge to loomwright-orca `main` can change the guard. So set
loomwright-orca up as a project, so that its merges go only through `pr-merge`. Details are in
[GUARD.md](../../docs/GUARD.md#updating-the-installed-guard).

## Other environment

| Variable | Meaning |
| --- | --- |
| `LOOMWRIGHT_CLAIM_OWNERS` | Repo owners to guard, comma or space separated (default `vikashruhilgit`). |
| `LOOMWRIGHT_CLAIM_GUARD_LOG` | Append one line per PR-write decision (allow/deny + reason) to this file. |
| `LOOMWRIGHT_CLAIM_CACHE_DIR` | Cache directory (default `<tmpdir>/loomwright-claim-guard`). |
| `LOOMWRIGHT_CLAIM_GH` | Path to `gh` (default `gh` on PATH, then Homebrew's). |
| `LOOMWRIGHT_GUARD_STORE` | The plugin store file the project policy is read from (owner and tests). Unset: the installed plugin's store, else the single dev-load store ([PROJECTS.md](../../docs/PROJECTS.md#which-folder)); ambiguous refuses PR writes with the reason; no store at all means no project is set up. A Bash line that sets it is refused. |

## Verified

Verified 2026-11-28 with Claude Code 2.1.332 and Orca 1.4.277 against
`vikashruhilgit/studio-sandbox#28`, a throwaway PR claimed by `rival@claim-guard-probe`. The PR
is now closed and its branch deleted.

- **`claude -p --settings <temp file> --dangerously-skip-permissions`:** this is how Orca runs
  structured sessions. `gh pr comment 28 …` and `git push origin HEAD:<branch>` were both
  refused with `PreToolUse:Bash hook error: Loomwright claim: vikashruhilgit/studio-sandbox#28 is
  claimed by rival@claim-guard-probe …`. So a `permissionDecision: "deny"` holds even with
  permissions skipped.
- **A real Orca structured worker** (`ORCA_STRUCTURED_SESSION=1`, launched by Orca with
  `--dangerously-skip-permissions`), with the hook in its worktree's `.claude/settings.local.json`:
  - `gh pr comment 28 …` and `git -C <clone> push origin <branch>` were refused with the same
    reason. The remote branch stayed at its old commit.
  - `LOOMWRIGHT_CLAIM_HOLDER=rival@claim-guard-probe gh pr comment 28 …` went through.
  - After `claim.release`, the same comment and push both went through.
- **Re-run after owner scoping** (same day, `vikashruhilgit/studio-sandbox#29`, now closed and its
  branch deleted), in the same structured worker: `gh pr comment 29 …` and `git -C <clone> push`
  were refused while `rival@claim-guard-probe` held the PR, and the remote stayed at `674dddb`.
  After release, both went through and the remote moved to `be4a174`. Writes to other owners'
  repos are covered by `core.test.ts` and `e2e.test.ts`, the latter with a `gh` that cannot run.
  Nothing outside studio-sandbox was written to.
