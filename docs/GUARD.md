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
| Orca's items | `<Orca data>/bot-items.sqlite` and its `-wal`, `-shm`, `-journal` files: an owner answer written there directly would pass for one Orca stamped, which [phone approval](PHONE-APPROVAL.md) trusts. Reading is fine (`sqlite3 -readonly`, `orca bot item show`) |
| The plugin's store | `<Orca data>/plugins-data/[<source>.]loomwright-orca/` (projects, push approvals, the handoff log, phone approval's [trusted devices](PHONE-APPROVAL.md#3-trusted-devices): the pins, the frozen list of devices paired before 1 Dec, and the untrust revocations in `storage.json`), matched by name under any root: every such folder, not only the live one |
| The installed guard | `<checkout>/hooks/claim-guard/` of every checkout a `# loomwright-claim-guard` entry in `~/.claude/settings.json` runs, plus the hook's own checkout (`update.sh` and its `updates.log` included), git commands that rewrite such a checkout (`git pull/checkout/reset/stash/merge/rebase/…` in it), and running its scripts any way but one. **The one exception:** exactly `bash <checkout>/hooks/claim-guard/update.sh` ([Updating the installed guard](#updating-the-installed-guard)) |

Bot homes' `~/.orca/bots/<bot>/.claude/settings.local.json` are covered by the first row (any
`.claude/settings*.json`). Their one writer is the plugin worker's billing reconcile (the
`apiKeyHelper` and the `LOOMWRIGHT_UNATTENDED` marker, [BUDGET.md](BUDGET.md#billing-source-per-bot-d13)):
the worker is not an agent, so this rule never sees it, and no request or CLI reaches it. Its log,
state and backups sit in the store (row four).

`<Orca data>` is `~/Library/Application Support/orca`. Matching ignores case (APFS and NTFS do), expands
`~` and `$HOME`, resolves paths relative to the cwd (and to any `cd` earlier in the same line), and
folds `.` and `..`. In the Claude Code hook it also follows symlinks, so writing through a link to a
protected file is refused as that file.

**Which store the guard reads policy from.** The hook (and the worker, and the bot CLIs) resolve
the live store with `src/store-path.ts`: `LOOMWRIGHT_GUARD_STORE` first (explicit beats
discovered; agents are refused setting or unsetting it, so it stays an owner and test tool), then
the installed plugin's folder from `<Orca data>/plugins/plugins.lock.json`, then the single
`[<source>.]loomwright-orca` folder holding `storage.json`, else it fails. When it is ambiguous a PR
write is refused with the resolver's message and everything else runs; with no store at all no
project policy applies (nothing is set up); the
settings-file protection above does not depend on the resolution. The order, the evidence for the
installed folder name and the limits are in [PROJECTS.md](PROJECTS.md#which-folder).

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
  (`F=~/.claude/settings.json; echo > $F`, `export P=…; jq … > "$P"`). A target with a variable the
  guard cannot resolve is refused only when that word itself could be protected: it names a
  protected path (`"${F:-~/.claude/settings.json}"`), ends in the tail of one (`$D/settings.json`,
  `$X/profiles/…`), starts inside a folder holding one (`~/.claude/$F`), the variable was given a
  protected value earlier on the line or loops over the line's words (`for f in …`, `read f`), or
  its name says settings, store or guard (`"$SETTINGS_FILE"`). A protected path named only in
  another argument (`printf '… ~/.claude/settings.json …' > $S/note.md`) does not count;
- command substitutions (`$(…)`, backticks, `<(…)`, `>(…)`) are read like any other command: a
  write inside one is refused as above, and its output counts as a variable the guard cannot
  resolve, as does a variable set from it (`s=$(…)`). So the output is refused as a write target
  (`> "$(echo ~/.claude/settings.json)"`, `tee "$s"`, `cp x "$(…)/settings.json"`) when the line
  names a protected path, and `eval` / `bash -c` of computed text naming one is refused. A
  substitution that only feeds a read stays allowed (`s=$(jq … ~/.claude/settings.json); echo "$s"`,
  `grep x "$(echo ~/.claude/settings.json)"`). One the guard cannot read (unclosed, or nested more
  than 8 deep) on a line that names a protected path is refused;
- running `claim-guard/install.sh` / `uninstall.sh` against the real user settings (`--dry-run` and
  `--settings <another file>` are fine);
- setting or unsetting `LOOMWRIGHT_CLAIM_GUARD`, `LOOMWRIGHT_GUARD_STORE` or `LOOMWRIGHT_CLAIM_OWNERS`
  (only a session started with them would see them), and `claude --setting-sources` without `user`;
- `orca plugin dev request … project.save|remove|approvePush`, `receivers.set` and
  `proposals.decide|pin` (the owner's panel requests; `proposals.list` and the other reads stay
  allowed), and `orca plugin disable|uninstall loomwright-orca`;
- `orca pair` (any form but `--help`) and `orca serve reset-identity`. A client paired from a
  terminal answers items as the owner; phone approval ignores it anyway: its new device id is never on
  the frozen list, and the owner has not pinned it ([PHONE-APPROVAL.md](PHONE-APPROVAL.md#limits-stated-plainly)).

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
checkout the hook runs from is the one exception, below.

## Updating the installed guard

The hook runs from a checkout (`node <checkout>/hooks/claim-guard/lib/…/main.js`), and the guard
refuses agents' git commands in that checkout. Without a sanctioned path, every update would need
the owner at a plain terminal. So agents may update it, but only to code that already went through
a merged, CI-green PR on `origin/main`, and only one way. The entry in `~/.claude/settings.json`
does not change. It names the checkout's `lib/`, and the update moves what is in that folder.

**The allow rule** (`guardUpdateCommand` in `src/settings-guard.ts`, used by the hook and the Orca
worker alike). The whole tool call must be exactly one of these:

```sh
bash <checkout>/hooks/claim-guard/update.sh
<checkout>/hooks/claim-guard/update.sh
```

Here `<checkout>/hooks/claim-guard` must be an installed guard folder. The path may be quoted,
start with `~`, be relative to the cwd, or contain `.` or `..`, because it is compared in canonical
form. Any other text is a different command, and the usual rules apply to it. Those rules refuse
running an installed guard's scripts, so all of these are refused:

- an argument (`update.sh <checkout>`, `--force`);
- an env prefix (`X=1 bash …`, `env bash …`) or a wrapper (`sudo`, `bash -x`, `sh`, `source`);
- a redirect, a pipe or a chain (`;`, `&&`, `||`, `|`, a newline);
- a subshell, `$(…)`, a variable, a glob, a comment, or a `cd <checkout> && …` first;
- another checkout's `update.sh`, and every other script in the folder (`build.sh`).

Raw `git pull/merge/reset/…` in the checkout stays refused. So does any edit to `update.sh`, which
is a guard file like the rest of `hooks/claim-guard/`.

**What `update.sh` does**, in order. It refuses at the first step that fails, and changes nothing:

1. It checks the checkout. It must be on `main`, with no tracked changes and no untracked files
   under `hooks/`. Its `remote.origin.url`, as written, must be
   `github.com/vikashruhilgit/loomwright-orca` (https, `git@` or `ssh://`). Otherwise exit 2.
2. It runs `git fetch origin main`. The fetched commit must be the one GitHub's API says `main` is
   (`gh api repos/…/git/ref/heads/main`), so an `insteadOf` rewrite or a stale fetch cannot bring
   in another commit. Moving to it must be a fast-forward. Otherwise exit 2 (not a fast-forward)
   or 75 (main moved: try later).
3. It reads the commit's checks on GitHub. Every check run must be `completed` with `success`, and
   every commit status must be `success`, with at least one check in all. Pending or missing checks
   get exit 75, "try later". Any other conclusion gets exit 2, `skipped` and `cancelled` included.
4. It runs `git merge --ff-only <sha>`, then `build.sh --check` at that commit, so `lib/` must match
   its sources. The check runs in a scratch worktree, so the live `lib/` never disappears under a
   running hook. If either step fails, it runs `git reset --hard <old sha>` and exits 1.
5. It logs one line per applied update or rollback to `<checkout>/hooks/claim-guard/updates.log`.
   The file is git-ignored, and it is inside the folder the guard protects. The line has the time
   (UTC), the old and new SHA, and who ran it: `$USER@host`, plus `holder=$LOOMWRIGHT_CLAIM_HOLDER`
   when that is set and `(Claude Code)` under `CLAUDECODE=1`.

It runs git with `core.hooksPath=/dev/null`, so a planted `.git/hooks/post-merge` does not run. It
takes a lock in the checkout's git dir, so only one update runs at a time. Its body is a function
that bash parses in full before running, so the fast-forward rewriting `update.sh` cannot change
the script while it runs.

**Bootstrap:** the checkout installed today predates `update.sh`. After this lands, the owner runs
`git pull` there once from a plain terminal. Agents can update it from then on.

**The honest limit.** This moves the trust boundary from the owner's terminal to
`loomwright-orca`'s `main` branch. **Anyone who can merge to loomwright-orca `main` can change the
guard**, and the next `update.sh` installs that change on this machine. Branch protection (one
approving review, required check `ci`) is what stands between an agent's PR and the guard. So
**set loomwright-orca itself up as a project** in the Projects panel. Then its merges go only
through `pr-merge` (rule 1), and nothing pushes to its `main` (rule 2a). Also not covered:

- `update.sh` checks GitHub's view of `main` and of its checks, not the review before the merge.
  An admin merge past red checks is caught only when GitHub records those checks on the merged
  commit.
- The checkout's `.git` (its config, `info/attributes`, filters) is not a protected path. A
  worktree's `git config` writes the shared config, so a session set on it could plant a filter
  that runs during the fast-forward. As everywhere else here, this guards against accidents, not a
  determined session.
- A `gh` earlier on `PATH` than the real one answers the checks. The allowed command takes no env
  prefix, but the guard does not inspect a session whose environment was changed before it started.

## Order of decisions

For one tool call (hook and worker alike):

0. the daily usage budget: an unattended session's command that starts new work, over the cap
   ([BUDGET.md](BUDGET.md#enforcement); fails open, needs no GitHub call);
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
- **Fail closed vs fail open, side by side.** A PR write whose claims cannot be read is refused
  (rule 2b fails **closed**: a wrong write to someone's PR is hard to undo). The daily usage
  budget ([BUDGET.md](BUDGET.md)) fails **open** on purpose: with no fresh reading (no cache, an
  unreadable one, a broken probe, Orca closed) every budget gate allows and warns, so a broken probe
  never stops all work, and never hides that the cap is off.
- **Not covered:** `gh repo sync`, MCP tools that write to GitHub, `~/.claude.json`, and pushes or
  merges from other tools than Bash and terminal text.
- **GitHub lag:** after a claim is released, GitHub's comment list served the deleted marker for
  about 30 s in the live run. The hook's 15 s cache adds to that, so a just-released claim can still
  refuse for up to a minute.

## The temporary usage-budget scripts

The daily usage budget ([BUDGET.md](BUDGET.md)) replaces the temporary scripts in
`~/.local/share/usage-budget/`. Their removal is an owner step, like every settings change here:

1. Wait until the plugin's own probe has a fresh reading and the Work panel's budget strip has
   shown for a full budget day (`budget status` exits 0 or 10, not 20).
2. Remove `--precheck …/usage-ok.sh` from each automation that has it, and disable, then delete, the
   temporary probe automations. The Work panel lists them with the exact command ("Temporary scripts
   still in use"), matched by name: Orca's automation list does not return prechecks, so check each
   with `orca automations show <id>` first. On this Mac on 2026-11-30 (`orca automations list --json`):
   - `Hourly sweep: answer bots' questions`: precheck `bash ~/.local/share/usage-budget/usage-ok.sh`
     → `orca automations edit <id> --precheck ""`;
   - `Usage budget watchdog (15%/day)`: runs `usage-probe.sh` in its precheck → `orca automations
     edit <id> --disabled`, a day later `orca automations remove <id>`;
   - `Usage budget resume (22:35 IST, after budget-day start)` and `Check usage probe after weekly
     reset`: the temporary version's helpers → disable, then remove;
   - `sys-keeper-watch` is named in D8 but its precheck is `~/.config/sys-keeper/check.sh`, not the
     temporary scripts: leave it. PR #1060's automation was not in the list.
3. Remove any `UserPromptSubmit` entry that calls the temporary scripts from `~/.claude/settings.json`
   (none on this Mac on 2026-11-30: its only prompt hook is Orca's own).
4. Delete `~/.local/share/usage-budget/` (or `touch ~/.local/share/usage-budget/DISABLED` first and
   wait a day). Until then both probes may run, and the panel warns "temporary usage-budget probe
   still scheduled (double probe cost)".

Nothing in the plugin deletes that folder or edits those automations.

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
