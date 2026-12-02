# Loomwright for Orca

PR claims shared between Orca bots and Loomwright drains (`/review-pr`, `/automate`), so the two
never both work one PR. A claim is a marker comment plus the `loomwright:claimed` label on the PR,
so Loomwright can honour it without Orca. The contract is [docs/CLAIM.md](docs/CLAIM.md).

The dev bot → `pr-merge` handoff, the merge decision and the commands the bots run are in
[docs/HANDOFF.md](docs/HANDOFF.md); a draft SOUL for the `pr-merge` bot is in
[docs/bots/pr-merge.md](docs/bots/pr-merge.md), and the dev bots' side is the
[`loomwright-handoff`](skills/loomwright-handoff/SKILL.md) skill ([docs/bots/dev-bot.md](docs/bots/dev-bot.md)).

Who is working what per project (bots, claims, handoff rounds and replies) is in the **Work** panel:
[docs/WORK.md](docs/WORK.md).

Agents are kept from merging (only `pr-merge` merges), pushing to a project's base branch, and editing
settings files (Claude Code's, Orca's, this plugin's, the guard's own): [docs/GUARD.md](docs/GUARD.md).

Per-project merge settings (merge rule, method, checks, dev bot) are set up in the **Projects**
panel and kept in the plugin's own storage, which agents may read but not change:
[docs/PROJECTS.md](docs/PROJECTS.md). A bot can propose a project setup that the owner approves
from the phone (the owner's Orca item answer from a trusted device, read by the worker itself:
one paired before 1 Dec, or one the owner pinned) or in the panel: [docs/PHONE-APPROVAL.md](docs/PHONE-APPROVAL.md).

A daily usage budget (a share of the weekly subscription limit per day, plus a weekly floor) that
pauses new unattended agent work at the cap, and the `budget` CLI planners ask before starting work:
[docs/BUDGET.md](docs/BUDGET.md) (being built in steps; the requirement is
[docs/requirements/usage-budget.md](docs/requirements/usage-budget.md)).

| File | What it does |
| --- | --- |
| `src/claim.ts` | Marker parse/serialize, lease expiry, take / renew / release / check, race resolution. No Orca or Node imports. |
| `src/gh.ts` | The GitHub client over the `gh` CLI (the worker inherits no tokens; `gh auth login` must be done). |
| `src/guard.ts` | Which PR a shell command writes to, and whether a live claim refuses it. Pure and synchronous. |
| `src/worker.ts` | `claim.*` requests for the panel, the `agent.tool.before` / `terminal.send` guard, background claim index. |
| `src/protocol.ts` | The panel ↔ worker request contract. |
| `src/panel.tsx` | Claims on the focused repo's PRs; take / check / release by PR number. |
| `src/project.ts` | Project settings: validation, the forced "ask", reading branch protection and the bot list. Pure. |
| `src/projects-panel.tsx` | "Set up project": read the repo from GitHub, choose the rule, save; set-up projects; bots already serving a repo. |
| `src/settings-guard.ts` | Refuses agent writes to settings files: Claude Code's, Orca's, the plugin's store, the installed guard (both hooks call it). Pure. [docs/GUARD.md](docs/GUARD.md). |
| `src/policy.ts`, `src/approvals-fs.ts` | Each set-up project's merge and push policy: merges only by `pr-merge` (or listed holders), no push to the base, optional ask-before-push with one-shot owner approvals. [docs/GUARD.md](docs/GUARD.md). |
| `src/loomwright.ts` | Finds the installed Loomwright; parses its machine-readable run status (`lane-status --list/--json/--inbox/--resources`, `status-line.sh --json`) and turns it into runs, lanes, steps, warnings and the machine line. Pure. |
| `src/runs-worker.ts`, `src/runs-protocol.ts` | `runs.status`: lists each Loomwright checkout's active runs and reads them with Loomwright's JSON commands (read-only), falling back per call on an older Loomwright. [docs/RUNS.md](docs/RUNS.md). |
| `src/runs-panel.tsx` | "Runs": warnings first, then each project's run, waves, lanes and steps; refreshes while open. |
| `src/orca-cli.ts` | The `orca` CLI: `orca bot list --json` from the worker (read-only); the handoff send in `handoff-step`. |
| `src/work.ts`, `src/work-worker.ts`, `src/work-panel.tsx` | "Work": per set-up project, the dev bot and pr-merge, each open PR's claim (holder, kind, lease left, handed to pr-merge, parked) and its handoff round / last reply, warnings first. Read-only. [docs/WORK.md](docs/WORK.md). |
| `src/handoff-log.ts` | The append-only handoff log the bot CLIs write to the plugin's store (`handoff-step` and `reply-step`; `merge-step` decisions made with `--apply` or as the claim holder; `claim-step` parked pickups), and its reader. Pure. |
| `src/billing.ts`, `src/billing-worker.ts`, `src/billing-node.ts`, `src/billing-credit.ts`, `src/billing-view.ts` | Billing source per bot (D13): each bot's source (subscription unless a Keychain key exists and the helper test passed), the one sanctioned writer of bot homes' `apiKeyHelper` and unattended marker (merged, backed up, logged), the helper test and auto-revert, the credit estimate from bot transcripts and the enforced credit cap (prompt hook), the Work panel rows. [docs/BUDGET.md](docs/BUDGET.md#billing-source-per-bot-d13). |
| `src/budget.ts`, `src/budget-history.ts` | The daily usage budget: the one decision (cache + settings + clock → allow / pause / warn / allow-stale), budget days at the weekly reset's time, flat and adaptive caps, the suggested credit cap, settings bounds and mirror; the usage history, attribution and estimates. Pure. [docs/BUDGET.md](docs/BUDGET.md). |
| `src/budget-probe.ts`, `src/budget-worker.ts`, `src/budget-protocol.ts` | The budget's probe (stream-json → reading, baseline rules; pure), the worker's probe timer, locked atomic cache writes, the settings mirror and `budget.status`, `budget.import {accept}`. [docs/BUDGET.md](docs/BUDGET.md#the-probe). |
| `src/proposal.ts`, `src/proposals-worker.ts` | Phone approval: the proposal format and hash, the decision over item events (owner actor, trusted device, hash, latest question, expiry, stale), the worker's item reads, apply through the panel's save path, `proposals.log`, pinned and untrusted devices. `src/trusted-devices.ts`: the frozen list and the trust rule. [docs/PHONE-APPROVAL.md](docs/PHONE-APPROVAL.md). |
| `src/merge.ts` | The merge decision table for the `pr-merge` bot: PR state + project settings → merge / ask-owner / fix / wait / stop. Pure. |
| `src/handoff.ts` | The dev bot → `pr-merge` handoff body and the replies (`merged`, `fix-needed`, `waiting-owner`). Pure. |
| `cli/` | `merge-step.js` (decide, and `--apply` to merge as the claim holder), `claim-step.js` (take / renew / release / handover / unpark for bots), `handoff-step.js` (the dev bot hands a ready PR to pr-merge) and `reply-step.js` (pr-merge's reply → the close-out steps), compiled to `cli/lib/`. [docs/HANDOFF.md](docs/HANDOFF.md). `budget.js` (fit / estimate / status / record / plan): [docs/BUDGET.md](docs/BUDGET.md). `propose.js` (a project-setup proposal's item text; read-only): [docs/PHONE-APPROVAL.md](docs/PHONE-APPROVAL.md). |
| `skills/loomwright-handoff/` | The dev bot's skill (SKILL.md) and `install.sh <bot>`, which writes it into that bot's home. [docs/bots/dev-bot.md](docs/bots/dev-bot.md). |
| `hooks/claim-guard/` | The same guard as a Claude Code `PreToolUse` hook, for sessions Orca's plugin hooks do not reach (chat / structured workers, bots). [README](hooks/claim-guard/README.md). |

Requests (also callable as `orca plugin dev request . <name> --data '<json>'`):
`claim.take {repo, pr, holder?, kind?, leaseMinutes?}`, `claim.renew {repo, pr, holder?, leaseMinutes?}`,
`claim.release {repo, pr, holder?}`, `claim.check {repo, pr}`, `claim.list {repo?}`, `claim.context`,
`project.list`, `project.get {repo}`, `project.probe {repo, baseBranch?}`, `project.save {repo, baseBranch, mergeRule, …}`,
`project.remove {repo}`, `project.approvePush {repo, branch?, minutes?}`, `project.bots`, `runs.status {force?}`, `work.status {force?}`,
`budget.status`, `proposals.list {refresh?}`, `proposals.decide {hash, approve}`, `proposals.pin {device, pinned}`.

Settings: `holderId` (default `orca-bot@<hostname>`), `leaseMinutes` (30), `refreshSeconds` (60),
`ghPath` (gh on PATH, then Homebrew's), `statusRefreshSeconds` (60, at least 30); the budget's
`budgetEnabled`, `budgetDailyPercent`, `budgetWeeklyFloorPercent`, `budgetTimezone`,
`budgetProbeMinutes`, `budgetStaleMinutes`, `budgetCreditDailyUsd`, `budgetBotCreditDailyUsd`
([docs/BUDGET.md](docs/BUDGET.md#settings)).

## Removing the temporary usage-budget scripts

The shipped budget replaces `~/.local/share/usage-budget/`. The plugin never deletes that folder
or edits the automations that use it; the owner (or Tony) does, from a plain terminal:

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

Details: [docs/BUDGET.md](docs/BUDGET.md#migration-from-the-temporary-scripts-s8).

## Develop

```sh
orca plugin validate .
orca plugin check .
orca plugin test .                                   # unit tests; the live test skips
LOOMWRIGHT_LIVE_PR=<n> orca plugin test .            # + live round-trip on vikashruhilgit/studio-sandbox#<n>
LOOMWRIGHT_LIVE_WORK=1 orca plugin test .            # + read-only Work view of studio-sandbox, rendered
npx -p typescript@5.6.3 tsc -p .                     # types, after `orca plugin types .`
hooks/claim-guard/build.sh                           # rebuild the hook's lib/ after changing src/ (CI checks it)
cli/build.sh                                         # rebuild the bot CLIs' lib/ after changing src/ or cli/src (CI checks it)
```
