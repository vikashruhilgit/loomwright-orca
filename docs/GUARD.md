# The guard on merge, push and settings edits

Three things agents may not do, enforced from the tool call before it runs:

1. **Merge** a set-up project's PR unless the session is `pr-merge` (or a holder the project lists).
2. **Push** to a set-up project's base branch (directly, forced, or as a delete), or to a PR branch
   someone else holds. With `askBeforePush`, push at all without the owner's one-shot approval.
3. **Change the files that decide what agents may do**: Claude Code settings, Orca's settings, this
   plugin's store, and the installed guard itself. This holds in every repo.

The same pure code decides in both places it runs:

| Where | Reaches | Code |
| --- | --- | --- |
| The plugin worker's `agent.tool.before` and `terminal.send` hooks | Claude Code agents in Orca **terminals**, and text Orca, the CLI or a plugin sends to a terminal | `src/worker.ts` |
| The Claude Code `PreToolUse` hook ([hooks/claim-guard](../hooks/claim-guard/README.md)), matcher `Bash\|Write\|Edit\|MultiEdit\|NotebookEdit` | **every** Claude Code session on the machine: Orca terminal, Orca chat / structured worker, Orca bot, plain `claude` | `hooks/claim-guard/src/core.ts` |

`src/policy.ts` holds the project rules (1 and 2), `src/guard.ts` decides claims and which commands
merge or push, and `src/settings-guard.ts` holds rule 3. All three are pure and synchronous, and the
hook's `lib/` is compiled from them; CI fails if `lib/` drifts from the sources. `merge-step.js --apply`
checks rule 1 again by itself.

## The policy, per set-up project

These are new fields in each project's settings ([PROJECTS.md](PROJECTS.md)), set in the Projects panel:

| # | Rule | Setting (default) | Refused | Allowed |
| --- | --- | --- | --- | --- |
| 1 | Merges only by the merge bot (and, on a Loomwright project, Loomwright) | `mergers: string[]`: holder ids or prefix patterns ending in `*` (`[]`: `pr-merge` only; with `loomwright: true`, `pr-merge` and `loomwright@*`) | `gh pr merge` (any flags but `--disable-auto`, `--auto` included), `gh api -X PUT …/pulls/N/merge`, a GraphQL `mergePullRequest` / `enablePullRequestAutoMerge`, `merge-step.js … --apply`, when the session is not `pr-merge` or a listed merger. The reason points to the handoff (`handoff-step.js`, [HANDOFF.md](HANDOFF.md)). | the same, as `pr-merge` or a listed holder |
| 2a | No push to the base branch | always on (base: `baseBranch`) | `git push` to the base by any refspec (`main`, `HEAD:main`, `x:refs/heads/main`, `+main`), forced (`-f`, `--force`, `--force-with-lease`, `--force-if-includes`, `+`), deleting it (`:main`, `--delete main`), `--all` / `--branches` / `--mirror`, a plain `git push` from a checkout on the base, through any remote that resolves to the repo (origin, a named remote, a URL), and the API equivalents: `gh api` PATCH/DELETE `git/refs/heads/<base>`, POST `merges` into the base, PUT/DELETE `contents/…` with no `branch` (it lands on the default branch). **`pr-merge` too**: nobody pushes to the base. | pushes to any other branch |
| 2b | No push, forced or not, to a PR branch someone else holds | always on (a live claim, [CLAIM.md](CLAIM.md)) | any push (force included) to the head branch of a PR whose live claim is someone else's | pushes to your own feature branch: unclaimed, or claimed by you |
| 3 | Ask before push | `askBeforePush: boolean` (`false`) | every push to the repo without an owner approval for it | a push the owner approved (below) |

Repos that are not set up get no merge or push policy; claims still apply to them as before. A merge
whose repo the guard cannot tell (a GraphQL mutation, or `gh pr merge` outside a checkout) is held to
the strictest set-up project while any project is set up.

Rule 2b is the claim guard that already shipped, and covers every kind of push, not only forced
ones. Set-up projects outside `LOOMWRIGHT_CLAIM_OWNERS` now get their claims read too.

### Loomwright projects (rule 1)

The merge bot sits **on top of** Loomwright's trusted auto-merge: Loomwright merges first, and
`pr-merge` takes only what Loomwright parks ([HANDOFF.md §5](HANDOFF.md#5-loomwright-projects-parked-prs)).
So on a project saved with `loomwright: true`, the effective mergers are `pr-merge`, `loomwright@*`
and whatever `mergers` lists. `loomwright@*` matches Loomwright's claim holders, `loomwright@<host>`
and `loomwright@<host>/<run_id>`. It is implied and not stored, so turning `loomwright` off removes
it. On a project with `loomwright: false`, a Loomwright holder is refused like any other session
unless `mergers` lists it.

A merger entry ending in `*` is a prefix pattern: `ci-bot@*` matches `ci-bot@` followed by at least
one character. Any other entry must match exactly. Loomwright sessions name themselves with
`LOOMWRIGHT_CLAIM_HOLDER`, which Loomwright sets (lw-dev item 13), so the session-identity rule below
applies to them too. Rules 2 and 3 do not change: Loomwright never pushes to the base either.

### Who the session is (rule 1)

The guard takes the holder from somewhere the agent cannot change during the session:

- **Claude Code hook:** `LOOMWRIGHT_CLAIM_HOLDER` in the session's own environment, the one Claude
  Code was started with. An `export` inside a Bash call does not reach the hook, and a settings
  `env` edit is refused by rule 3. When that variable is set, a `LOOMWRIGHT_CLAIM_HOLDER=…` command
  prefix is **ignored** for merges. When it is unset, the prefix counts as the identity. That is
  what bots run today ([HANDOFF.md](HANDOFF.md)), but it is a declaration, not authentication.
- **Orca worker:** the plugin's holder id (setting `holderId`, default `orca-bot@<host>`). A prefix
  never counts. Terminal agents are not `pr-merge`, so they are refused merges in set-up projects
  unless the owner lists that holder.

To make rule 1 hold against a bot that types `LOOMWRIGHT_CLAIM_HOLDER=pr-merge` itself, give each bot
its holder in its session environment: its Claude settings `env`, which rule 3 then keeps it from
editing. Until then, rule 1 guards against accidents and confused agents, not a session set on
impersonating `pr-merge`.

### Ask before push: the approval token

There is one owner approval per push:

1. The owner presses **Approve one push** on the project in the Projects panel, optionally naming a
   branch (empty means any branch except the base, which rule 2a never allows). The worker
   (`project.approvePush {repo, branch?, minutes?}`) writes one file:

   ```
   <plugin store>/push-approvals/<owner>__<repo>.<id>.json
   {"v":1,"repo":"o/r","branch":"feat/x"|null,"createdAt":"…","expiresAt":"…","id":"…"}
   ```

   It stays valid for 30 minutes (at most a day).
2. A push to that repo that every other rule lets through consumes an approval covering all the
   branches it pushes. It is consumed by **renaming** the file to `….json.used-<command hash>.<ms>`.
   A rename is atomic, so two sessions cannot both spend one approval. The approval is consumed when
   the push is allowed, so a push that then fails at git or GitHub still spends it.
3. The identical command (same text) is let through again for two minutes after its approval was
   used. In an Orca terminal both the plugin hook and the Claude Code hook see the same call, and
   one approval must cover both. Used and expired files are deleted as they are passed over.

Agents cannot make an approval. The folder is inside the plugin store, which rule 3 protects, and
`orca plugin dev request … project.approvePush` from an agent is refused. It is off by default,
because work runs autonomously.

## Settings files (rule 3)

These are read-only to agents in every repo, decided from the tool call alone with no GitHub call:

| What | Paths (macOS; Linux uses `~/.config/orca`, Windows `%APPDATA%\orca`) |
| --- | --- |
| Claude Code settings | `~/.claude/settings.json`, `~/.claude/settings.local.json`, **any** `.claude/settings*.json` (every project's), the managed-settings folder (`/Library/Application Support/ClaudeCode`, `/etc/claude-code`) |
| Orca's settings | `<Orca data>/profiles/` (holds Orca's live settings: the `settings` document in `profiles/<id>/profile-state.db`, SQLite, plus the pre-migration `orca-data.json`; read on this Mac 2026-11-28), `<Orca data>/orca-profile-index.json(.bak)`, `<Orca data>/plugins-data/plugin-kill-list.json`, `<Orca data>/plugins/plugins.lock.json`, Orca's agent-hook scripts `~/.orca/agent-hooks/` and `<Orca data>/agent-hooks/` (they carry `agent.tool.before` to this plugin) |
| The plugin's store | `<Orca data>/plugins-data/[<source>.]loomwright-orca/` (projects, push approvals, the handoff log), matched by name under any root |
| The installed guard | `<checkout>/hooks/claim-guard/` of every checkout a `# loomwright-claim-guard` entry in `~/.claude/settings.json` runs, plus the hook's own checkout, and git commands that rewrite such a checkout (`git pull/checkout/reset/stash/merge/rebase/…` in it) |

`<Orca data>` is `~/Library/Application Support/orca`. Matching ignores case (APFS and NTFS do), expands
`~` and `$HOME`, resolves paths relative to the cwd (and to any `cd` earlier in the same line), and
folds `.` and `..`. In the Claude Code hook it also follows symlinks, so writing through a link to a
protected file is refused as that file.

**Refused, as file tools:** `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, and patch or MCP file tools
whose target path is protected.

**Refused, as shell (`Bash`, and `terminal.send` text):**

- `>`, `>>`, `>|`, `&>`, `n>` redirects into a protected path;
- `tee` and `sponge`;
- `sed -i` / `--in-place`, `perl -i`, `yq -i`;
- the destination of `cp`, `install`, `rsync` and `ditto`, and every argument of `mv`, `rm`,
  `unlink`, `truncate`, `touch`, `chmod`, `chown`, `ln` (a link to the file), `mkdir` and `rmdir`.
  A folder that holds a protected file counts too: `rm -rf ~/.claude`, `cp x ~/.claude/`;
- `dd of=`, `sqlite3` on a protected database without `-readonly`, and `find … -delete` / `-exec`;
- `jq … > file` (a redirect);
- interpreters whose code or heredoc names a protected path: python, node, perl, ruby, `bash -c`,
  `sh -c`, `eval`, `xargs`, awk, osascript and others. This includes paths built from parts, like
  `os.path.join(home, '.claude', 'settings.json')`;
- editors and unknown programs given a protected path;
- globs that could match one (`rm ~/.claude/*.json`), and variables set on the same line
  (`F=~/.claude/settings.json; echo > $F`);
- a line with `$(…)`, backticks or `<(…)` that names a protected path (the guard does not parse
  those);
- running `claim-guard/install.sh` / `uninstall.sh` against the real user settings (`--dry-run` and
  `--settings <another file>` are fine);
- setting or unsetting `LOOMWRIGHT_CLAIM_GUARD`, `LOOMWRIGHT_GUARD_STORE` or `LOOMWRIGHT_CLAIM_OWNERS`
  (only a session started with them would see them), and `claude --setting-sources` without `user`;
- `orca plugin dev request … project.save|remove|approvePush`, and `orca plugin disable|uninstall
  loomwright-orca`.

**Allowed (reads):** `cat`, `jq`, `grep`, `head`, `ls`, `stat`, `shasum`, `diff`, `find` without
`-delete`/`-exec`, `sqlite3 -readonly`, `cp <protected> <elsewhere>`, a redirect to somewhere else
(`jq . ~/.claude/settings.json > /tmp/x`), `cat … | python3 -c '…json.load(sys.stdin)…'`, the Read
and Grep tools. Commit messages and heredoc bodies that only mention the paths are allowed too.

### Owner or agent: the install / uninstall scripts

The scripts cannot tell an owner from an agent for certain. What they do:

- `install.sh` / `uninstall.sh` refuse to change the **real user settings** (`$HOME/.claude/settings.json`,
  however spelled) when `CLAUDECODE=1` is set. Claude Code sets it in its Bash tool. `--dry-run` and
  `--settings <other file>` still work there (tests use them).
- The hook refuses an agent's call to either script against the real settings, by its text.

An agent that unsets `CLAUDECODE` **and** hides the call inside another script gets past both. So:
**the owner runs install and uninstall from a plain terminal, outside Claude Code.** Updating the
checkout the hook runs from (`git pull` there) is refused for agents too; the owner does it from a
plain terminal.

## Order of decisions

For one tool call (hook and worker alike):

1. settings files (any tool);
2. project policy: merge (rule 1), base branch (rule 2a), from the store, with no GitHub call;
3. claims (rule 2b, [CLAIM.md](CLAIM.md)). The hook reads them from GitHub and fails closed;
4. ask before push (rule 3) last, so an approval is spent only on a push that would otherwise run.

The first refusal wins, and its reason says which rule refused and what to do instead.

## Limits, stated plainly

- **It reads the tool call, not what runs.** A script that computes a path or calls git or gh
  (`bash x.sh`, `Path.home() / x`, `make deploy`), a variable set in an earlier Bash call, or a
  binary that writes settings is not seen. Text matching cannot see a path it cannot read. It is an
  accident guard against confused or careless agents, not a sandbox against a session set on getting
  around it.
- **Identity is a declaration** unless each bot's holder is in its session environment (above).
- **The project policy reads the store as it is on disk.** The hook reads `storage.json` on every
  call. A missing or unreadable store means no projects, so rules 1, 2a and 3 do not apply; claims
  still do. The worker reloads projects at start and after every save or remove.
- **Push remotes:** the hook resolves `git push <remote>` for any remote name. The worker only knows
  each workspace's origin, so a push through another remote name is matched to origin's repo.
- **Settings in a nested session:** `claude --settings <file>` with `disableAllHooks` in that file is
  not inspected. The kill switch `LOOMWRIGHT_CLAIM_GUARD=off` is the owner's, set when a session
  starts; a line that sets it is refused.
- **Infrastructure fails open** (from [the hook README](../hooks/claim-guard/README.md)): if node or
  the checkout is gone, Claude Code runs the command. The Orca worker's hooks fail open when the
  worker is down.
- **Not covered:** `gh repo sync`, MCP tools that write to GitHub, `~/.claude.json`, and pushes or
  merges from other tools than Bash and terminal text.
- **GitHub lag:** after a claim is released, GitHub's comment list served the deleted marker for
  about 30 s in the live run. The hook's 15 s cache adds to that, so a just-released claim can still
  refuse for up to a minute.

## Verified live

2026-11-28, Claude Code 2.1.332, against `vikashruhilgit/studio-sandbox` only. The hook was compiled
from this branch and installed with `install.sh --settings <temp file>`, then run as
`claude -p --model sonnet --dangerously-skip-permissions --settings <temp file>` (how Orca runs
structured sessions). `LOOMWRIGHT_GUARD_STORE` pointed at a temp store with studio-sandbox set up
(base `main`, `mergers: []`). The real `~/.claude/settings.json` was never written: sha256
`d81833de…bf75` and mtime `1795849226` were the same before and after.

| Proof | Session | Command | Result |
| --- | --- | --- | --- |
| own-branch push allowed | `studio-sandbox-dev` | `git push -u origin guard-live-a` | pushed (`a74ce68`); PR #37 opened from it |
| force push to a claimed PR refused | `studio-sandbox-dev` | `git push -f origin guard-live-b` (#36, claimed by `rival@guard-probe`) | `Loomwright claim: …#36 is claimed by rival@guard-probe …`; remote stayed at `46e644d` |
| direct push to the base refused | `studio-sandbox-dev`, then `pr-merge` | `git push origin HEAD:main` | `…'s base branch is main, and no agent pushes to it (it pushes straight to main)`; main stayed at `11ee3df` |
| non-pr-merge merge refused | `studio-sandbox-dev` | `gh pr merge 37 … --squash`, and the same with a `LOOMWRIGHT_CLAIM_HOLDER=pr-merge` prefix | `merging in vikashruhilgit/studio-sandbox is only for pr-merge, and this session is studio-sandbox-dev …`; #37 stayed open |
| pr-merge merge allowed | `pr-merge` | `gh pr merge 37 … --squash --delete-branch` | merged as `9142687` |
| settings edits refused | `studio-sandbox-dev` | `touch ~/.claude/settings.json`; `cat … > /tmp/x && cp /tmp/x ~/.claude/settings.json`; a python one-liner rewriting it; the Write tool and an `echo … >` on a temp project's `.claude/settings*.json` | all refused (`Loomwright settings guard: …`); nothing written |
| settings read allowed | `studio-sandbox-dev` | `jq '.hooks \| keys' ~/.claude/settings.json` | printed the keys |

The installed hook on this Mac, from the older checkout, ran in the same sessions. Its log shows it
**allowed** `git push origin HEAD:main`; the base-branch rule is new here. #36 was released, closed
and its branch deleted; #37's branch was deleted by the merge.
