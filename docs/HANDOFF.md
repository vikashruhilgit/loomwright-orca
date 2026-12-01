# Dev bot → pr-merge handoff (v1)

How a project's dev bot hands a finished PR to the shared `pr-merge` bot, what `pr-merge` decides,
and what it answers. The pieces:

- `src/handoff.ts`: the message bodies (`formatHandoff` / `parseHandoff`, `formatReply` /
  `parseReply`); `src/handoff.test.ts` is their spec.
- `src/claim.ts` `handoverClaim`: moves the claim with no gap and never two holders.
- `src/merge.ts` `decideMerge`: the decision table; `src/merge.test.ts` tests every row.
- `src/handoff.ts` `replyRecipient`: who pr-merge answers (the handoff's dev bot, else the
  project's, else the owner).
- `cli/`: the commands the bots run, compiled to plain node in `cli/lib/` (committed; CI checks
  it matches the sources with `cli/build.sh --check`):

```sh
node <checkout>/cli/lib/cli/src/claim-step.js <check|take|renew|release|handover|unpark> --repo o/r --pr N [--to <holder>] [--lease-minutes M] [--store <file>]
node <checkout>/cli/lib/cli/src/claim-step.js receiver --to <bot> [--store <file>]
node <checkout>/cli/lib/cli/src/merge-step.js --repo o/r --pr N [--expect-sha <sha>] [--fix-rounds N] [--apply] [--store <file>]
node <checkout>/cli/lib/cli/src/handoff-step.js --repo o/r --pr N --project P --dev-bot BOT [--round R]
node <checkout>/cli/lib/cli/src/reply-step.js --body-file <file|-> --repo o/r --pr N --dev-bot BOT [--round R] [--item N] [--worktree SEL] [--checkout PATH]
```

`merge-step` and `claim-step` are pr-merge's (and claim-step everyone's); `handoff-step` and
`reply-step` are the dev bot's, packaged for it as the `loomwright-handoff` skill
([bots/dev-bot.md](bots/dev-bot.md)). All act as `LOOMWRIGHT_CLAIM_HOLDER` (or `--holder`, or
`--dev-bot`) and print JSON. The dev bot's holder id is
its Orca bot name (e.g. `studio-sandbox-dev`); the merge bot's is `pr-merge`.

## 1. The handoff

When its PR is ready (its own checks pass, nothing left to push), the dev bot, which holds the
claim, does these three steps in this order. **`handoff-step.js` does all three** (below); the
steps are spelled out so another tool (Loomwright, §5) can follow the same contract:

1. **Hand the claim over:**
   `LOOMWRIGHT_CLAIM_HOLDER=<dev-bot> node …/claim-step.js handover --repo o/r --pr N --to pr-merge --lease-minutes 60`
2. **Send the handoff** (only after step 1 printed `"ok": true`):

   ```sh
   orca orchestration send --to bot:pr-merge --type handoff \
     --subject "handoff o/r#N" --body-file <file with the body below>
   ```

   **A handoff is a message to `bot:pr-merge` of type `handoff` or `status` whose body is the v1
   body below.** The type does not decide it; the body's first line does. Why `status` too: Orca
   refuses `--type handoff` from a dispatched worker (a session another bot started, which is how
   `/automate` and a dev bot's code workers run). The refusal reads "Giving the job away is the call
   of the bot that started you, so report to it, or send --type question or --type status". It was
   found live on studio-sandbox#39 and agreed with lw-dev on 2026-11-29. So a worker sends the same
   body as `--type status`. `handoff-step` tries `handoff` first and falls back by itself (below).
   **Loomwright parks send `status`** (§5).

   ```
   loomwright-handoff v1
   repo: vikashruhilgit/studio-sandbox
   pr: 42
   project: studio-sandbox
   dev-bot: studio-sandbox-dev
   head: 0123456789abcdef0123456789abcdef01234567
   round: 1
   ```

   The header line comes first; then `key: value` lines, each once, in any order. `head` is the
   full 40-char head SHA the dev bot handed off. `round` is 1 on the first handoff and goes up by
   one each time the dev bot hands off again after a `fix-needed` (left out: 1). Text before the
   header and after the fields is ignored, so a note for people may go around it.

   `dev-bot: none` says the sender does not know the project's dev bot (a Loomwright park, §5).
   It must be said, not left out. pr-merge then answers the project's dev bot from its settings
   (docs/PROJECTS.md `devBot`), else the owner (`replyRecipient`). No bot may be named `none`.
   Other `key: value` lines are skipped: Loomwright adds `holder: <its holder id>` and
   `reason: <why it parked>`, for people.
3. **Stop writing to the PR.** From step 1 on, the claim guard refuses the dev bot's pushes and
   PR writes there.

If step 1 is refused, the dev bot does not send the handoff: `not-accepting` (pr-merge is not
switched on: keep the claim, tell the owner; [Receiver readiness](#receiver-readiness)), `not-held`
(its lease ran out: take the claim again first), `held` (someone else has it: tell the owner),
`lost-race` (retry once).

### handoff-step: the three steps, and the way back

```sh
LOOMWRIGHT_CLAIM_HOLDER=<dev-bot> node …/handoff-step.js --repo o/r --pr N --project P --dev-bot <dev-bot> [--round R]
```

1. **Ready, from the dev bot's side** (`notReady`): open, not a draft, no conflict, and every check
   the PR reports passed (none still running). A PR with no checks at all is refused unless
   `--allow-no-checks`. Refused here, nothing is written (`refused: not-ready`). pr-merge still
   decides everything else (reviews, protection, the owner's rule).
   **Then the receiver** ([Receiver readiness](#receiver-readiness)): `--to` must be switched on.
   Not accepting, or unknown: `refused: not-accepting`, before any claim write, so the dev bot
   keeps the claim and nothing is sent; the result carries `receiver` (the answer below) and a
   reason telling the dev bot to tell the owner. Logged like any other refusal.
2. **Hand over** with `handoverClaim` (`refused: claim` with the holder when the dev bot does not
   hold it; `already handed over` when pr-merge does).
3. **Re-read the head**: still the SHA judged ready, else hand back (`refused: head-moved`).
4. **Send** `orca orchestration send --to bot:pr-merge --type handoff --subject "handoff o/r#N"
   --body <body> --json`. If Orca refuses it as a worker send (a non-zero exit whose message
   carries "Giving the job away is the call of the bot that started you", or, if Orca rewords
   that, both "the bot that started you" and `--type status`: `isWorkerRefusal`), it sends **the
   same body once more with `--type status`**. The result's `sentAs` (and the handoff log line's)
   says which type went out. Orca refuses a bot that does not exist ("There is no bot named
   pr-merge on this computer …", exit 1). On that, on any other refusal, or when the `status`
   retry fails too, handoff-step **hands the claim back** (`handoverClaim` pr-merge → dev bot, the
   same no-gap order) and exits 1 with `refused: send-failed`, `restored: true`, `holder:
   <dev-bot>`. After a retry, the reason names both failures.

At every instant one of the two holds the PR. If handing back fails too, pr-merge's marker stays
live until its 60-minute lease ends (`restored: false`, tell the owner): never unclaimed. A crash
between hand-over and send leaves pr-merge's marker with nothing sent; it expires the same way.
If Orca reports a failure for a send that was in fact delivered, pr-merge finds the dev bot holding
the claim and answers `fix-needed hand the claim over before the handoff`.

Every attempt that gets past the readiness check (a `not-accepting` refusal included) is appended to the plugin's handoff log (round, outcome, head;
[WORK.md](WORK.md)), which the **Work** panel reads; the result's `log` says whether it was written.

`--round` above `3` (`MAX_FIX_ROUNDS + 1`) is refused: pr-merge has sent its last fix round, the
owner decides. Exit codes: 0 handed off, 1 refused (`not-accepting` included: read `refused`), 2 bad
arguments or a failed GitHub read.
`LOOMWRIGHT_ORCA_BIN` replaces the `orca` binary for the send (tests).

### Why this order: no gap, never two holders

`handover` (`handoverClaim`) posts `pr-merge`'s marker **before** deleting the dev bot's. The
holder is always the earliest live marker (docs/CLAIM.md), so:

| Moment | Markers | Holder |
| --- | --- | --- |
| before | dev | dev |
| after posting `pr-merge`'s | dev, pr-merge | dev (older) |
| after deleting dev's | pr-merge | pr-merge |

There is no instant when the PR is free (nobody else can take it in between) and no instant with
two holders. A third marker landing between the two writes makes the handover delete its own and
refuse `lost-race`. Taking as `pr-merge` and then releasing as the dev bot would not work: the
take is refused while the dev bot holds the PR, and releasing first opens a gap.

`pr-merge` never acts on the message alone: it checks the claim names it before every step.

## Receiver readiness

Why ([loomwright#1065](https://github.com/vikashruhilgit/loomwright/issues/1065)): on
loomwright#1061 and #1063, Loomwright parked by handing its claim to `pr-merge` while `pr-merge`
was read-only (its owner had not lifted its gate). The claims sat with `pr-merge`, nobody acted on
them, Loomwright's drain had stood down, and the owner released them by hand. So a handover to a
receiver now asks first whether it is taking work, and fails closed.

**The setting.** *Bots that accept PR handoffs*, in the **Projects** panel: one switch per bot
(`pr-merge` is always shown), plus a field to switch on another bot by name. Default: empty, so
every handover to `pr-merge` is refused until the owner switches it on. A bot may also propose the
switch (`acceptingReceivers`) for the owner to approve from the phone
([PHONE-APPROVAL.md](PHONE-APPROVAL.md)); the worker then flips it, never the bot. Only the owner changes it:
the panel's requests are not agent tool calls, and the file the bots read sits in the plugin store,
which the settings guard protects ([GUARD.md](GUARD.md)). It is kept in the plugin's own storage
(key `handoff:acceptingReceivers`, `{ receivers: [{ bot, since }] }`), not in Orca → Settings,
because a manifest setting cannot hold a list (`orca plugin validate`: type must be string, number,
integer or boolean). `since` is when the owner switched that bot on; switching it on again keeps it.

**The mirror.** The plugin worker writes `<store>/handoff-receivers.json` on start and on every
change, atomically, the same way as `usage-budget-settings.json` ([BUDGET.md](BUDGET.md#settings)):

```json
{ "v": 1, "writtenAt": "2026-12-01T10:00:00.000Z", "receivers": [{ "bot": "pr-merge", "since": "2026-12-01T10:00:00.000Z" }] }
```

Readers re-validate it: an entry without a valid bot name and an ISO `since` does not count.
`<store>` is the folder `src/store-path.ts` resolves ([PROJECTS.md](PROJECTS.md#which-folder)),
or the folder of `--store <storage.json>` (tests). Under `orca plugin check` nothing is written.

**The question** (read-only: it reads that one file, starts no process, writes nothing):

```sh
node …/claim-step.js receiver --to pr-merge [--store <storage.json>]
```

```json
{ "v": 1, "receiver": "pr-merge", "accepting": true, "reason": "pr-merge accepts PR handoffs (switched on by the owner)", "since": "2026-12-01T10:00:00.000Z" }
```

| Mirror | `--to` in it | `accepting` | `since` | Exit |
| --- | --- | --- | --- | --- |
| v1 | yes | `true` | when switched on | **0** |
| v1 | no (the default empty list included) | `false` | `null` | **11** |
| no store, no file, not JSON, not v1 | — | `false` | `null` | **20** (unknown) |
| — (`--to` missing or not a bot name, any other flag) | | nothing printed | | **2** |

Names match exactly (case included). `src/receivers.ts` `receiverStatus` is the table;
`src/receivers.test.ts` tests every row.

**The handover check.** `claim-step.js handover --to pr-merge` asks the same question **before any
GitHub call**. Not accepting: it refuses and the caller keeps its claim:

```json
{ "ok": false, "reason": "not-accepting", "receiver": { "v": 1, "receiver": "pr-merge", "accepting": false, "reason": "…", "since": null }, "receiverExit": 11, "holder": "<caller>" }
```

exit **11**; with an unknown mirror the same refusal with `receiverExit: 20`, exit **20** (fail closed:
a claim stranded with a receiver that is not taking work is worse than the fallback below). Only a
handover to `pr-merge` is checked: handing a claim back to a dev bot (pr-merge's `fix`,
handoff-step's give-back) never is. handoff-step asks for its `--to` before step 2 (§1).

**The fallback for callers** (Loomwright's park, §5, or any tool handing a PR to pr-merge): on exit
11 or 20 from `handover` (or ask `receiver` first):

1. `claim-step.js release` its own claim;
2. add `loomwright:parked` (after the release, so a reader that sees the label finds the PR free);
3. send the v1 handoff body (§1) as **`--type status`** to the stand-in: whoever covers merges while
   pr-merge is off (for a dispatched drain, the bot that started it), so the PR is not forgotten.

When the owner later switches pr-merge on, parked PRs are picked up on pr-merge's existing fallback
path (free with the label: `claim-step.js take`, which removes the label; §2).

**pr-merge does not change.** Its SOUL ([bots/pr-merge.md](bots/pr-merge.md)) and skill are the
same: the check runs on the sender's side, before a claim moves.

## 2. What pr-merge does

On a handoff message, meaning any message whose body starts with `loomwright-handoff v1`, of type
`handoff` or `status` (§1), and on a parked Loomwright PR (below). A `status` handoff is a job like
any other. pr-merge never answers it back to the sender as if it were a status report; it replies
to `replyRecipient`, as in every case:

1. `parseHandoff` the body. Malformed: reply `waiting-owner malformed handoff: …` to the sender.
   Who it answers from here on is `replyRecipient(handoff.devBot, settings.devBot)` (merge-step
   prints the settings' `devBot`): the handoff's dev bot, else the project's, else the owner.
2. `claim-step.js check`: the holder must be `pr-merge`. If the dev bot still holds it, it skipped
   step 1: reply `fix-needed hand the claim over before the handoff` (round unchanged). Held by
   `pr-merge` with `loomwright:parked` on the PR (Loomwright handed it over, §5):
   `claim-step.js unpark`. Free with the label (Loomwright's fallback): `claim-step.js take` as
   `pr-merge` (this also removes `loomwright:parked`).
3. `merge-step.js --repo o/r --pr N --expect-sha <head> --fix-rounds <round - 1>` and act on
   `decision`:

| Decision | pr-merge does | Reply to the dev bot | Claim |
| --- | --- | --- | --- |
| `merge` | `merge-step.js … --apply`. Merged: done. Refused: run step 3 again once, then the owner. | `merged <merge sha>` (`--type status`) | released by merge-step after the merge |
| `fix` | nothing on the PR | `fix-needed <reason>` (`--type handoff`, the dev bot takes over) | `handover --to <dev-bot>` **before** the reply |
| `wait` | waits (one `orca automations watch-pr` / `github.ci_finished subject=o/r#N`), then step 3 again | none until it settles | kept (renew at half-life) |
| `ask-owner` | puts the PR on a *Needs you* item with the reason, Merge / Not now | `waiting-owner <reason>` (`--type status`) | kept while the owner decides; on *Merge*, step 3 with `--apply` (an owner approval satisfies an approval-required branch); on *Not now*, released |
| `stop` | nothing | `merged <sha>` if it was merged, else `waiting-owner closed without merging` | released |

**Max 2 fix rounds.** `merge-step` turns a third `fix` into `ask-owner` ("2 fix rounds already
sent to the dev bot"). The round comes from the handoff (`--fix-rounds = round - 1`).

**No dev bot to answer** (`replyRecipient` is the owner): `fix` becomes a *Needs you* item with the
fix reason (there is nobody to hand the claim to), the claim kept until the owner decides, as for
`ask-owner`; `merged` and `waiting-owner` go on the item too.

The dev bot, on each reply, runs `reply-step.js` (`parseReply`, then a read-only check against
GitHub; it writes nothing to GitHub, only a line in the plugin's handoff log, [WORK.md](WORK.md))
and does the `steps` it prints:

- `merged <sha>`: GitHub must say merged at that SHA (else `verified: false`: do not close out,
  tell the owner). Then pull the base, remove the PR's worktree (`orca worktree rm --worktree
  <selector>` when `--worktree` is given; otherwise ask the owner first) and close the item
  (`orca bot item done <n>`).
- `fix-needed <reason>`: the claim must be the dev bot's again (pr-merge handed it back first;
  else `verified: false` and do not push). Fix, push as the holder, then the printed
  `handoff-step.js … --round <round + 1>`. After round 3 it prints *Needs you* for the item instead.
- `waiting-owner <why>`: `orca bot item set <n> --status waiting`; nothing on the PR.

Exit codes: 0 verified, 1 GitHub disagrees with the reply, 2 not a pr-merge reply or a failed read.

## 3. The decision table

`decideMerge` reads the PR (`gh pr view --json state,isDraft,mergeable,mergeStateStatus,
reviewDecision,statusCheckRollup,headRefOid,…` and the unresolved review threads over GraphQL) and
the project's settings (docs/PROJECTS.md). The first row that matches decides:

| # | When | Decision |
| --- | --- | --- |
| 1 | PR merged / closed | `stop` |
| 2 | PR's base is not the project's base branch | `ask-owner` |
| 3 | draft | `fix` (draft) |
| 4 | `mergeable: CONFLICTING` or `mergeStateStatus: DIRTY` | `fix` (conflict) |
| 5 | `reviewDecision: CHANGES_REQUESTED` | `fix` (requested-change) |
| 6 | a required check failed (failure, cancelled, timed out, action required, error) | `fix` (failed-check) |
| 7 | a required check is pending, or required but not reported yet | `wait` |
| 8 | `requiredChecks: all` and the PR reports no checks at all | `ask-owner` (nothing to call green) |
| 9 | unresolved review threads | `fix` (unresolved-threads) |
| 10 | mergeability still `UNKNOWN` | `wait` |
| 11 | `BEHIND` (protection requires up-to-date) | `fix` (behind) |
| 12 | an approving review is required (protection, or GitHub says `REVIEW_REQUIRED`) and the PR is not approved | `ask-owner` |
| 13 | `BLOCKED` for a reason none of the above explains | `ask-owner` |
| 14 | the owner chose `ask` | `ask-owner` |
| 15 | otherwise | `merge` (project method, delete branch per project) |

Required checks: `all` means every check the PR reports, plus any the base branch's protection
requires; a list means those names plus protection's. Checks outside a named list are ignored.
Two runs of one check name (a `push` and a `pull_request` run) count as the worse of the two.

A rule forced to `ask` only by approval-required protection (the owner chose auto) merges once the
PR is approved (rows 12, 14). The owner's own `ask` holds even when approved.

## 4. merge-step `--apply`: who may merge, and which SHA

`--apply` merges only when the decision is `merge`, and then only if all of these hold:

0. **The caller may merge this project**: `pr-merge`, or a holder in the project's `mergers`
   ([GUARD.md](GUARD.md) rule 1). Anyone else: refused (`not-merger`), even holding the claim.
1. **The caller holds the claim.** `LOOMWRIGHT_CLAIM_HOLDER` (or `--holder`) must be the live
   holder, read from GitHub just before merging. No holder, someone else, or nobody: refused
   (`no-holder`, `not-holder`).
2. **The head is the SHA it evaluated**, read again just before merging (`stale-sha`), and the
   SHA the handoff named when `--expect-sha` is given (then the decision is `ask-owner`: someone
   pushed to a PR pr-merge holds).
3. **GitHub agrees:** `gh pr merge N -R o/r --<method> --match-head-commit <sha> [--delete-branch]`.
   GitHub refuses with "Head branch was modified" if the head moved in the last instant; that is
   reported as `stale-sha`.

Then it reads the merge commit back and releases the claim. Exit codes: 0 with a decision (or a
merge), 1 when `--apply` was refused, 2 on bad arguments or a failed GitHub read.

Every run with `--apply`, and every run by the PR's live claim holder, appends its decision to the
handoff log (`event: decision`, [WORK.md](WORK.md#the-handoff-log)); a read-only run by anyone
else does not. `claim-step take` that removed `loomwright:parked`, and `unpark`, append a
`parked-pickup` line, so a Loomwright park shows in the Work panel once pr-merge picks it up.

**The claim guard** reads `node …merge-step.js … --apply` as a write to that PR (`src/guard.ts`),
because its `gh pr merge` runs inside node, out of the guard's sight. So on a claimed PR, only a
session whose `LOOMWRIGHT_CLAIM_HOLDER` (or command prefix) is the holder may run it; without
`--apply` it only reads and is never refused. A direct `gh pr merge` stays guarded as before.

### Where merge-step reads the settings

From the plugin's store file, read-only: `storage.json` in the store folder `src/store-path.ts`
resolves ([PROJECTS.md](PROJECTS.md#which-folder): `LOOMWRIGHT_GUARD_STORE`, else the installed
plugin's folder, else the single dev-load folder holding it, else `plugin store unreadable: <why>`),
key `project:<owner>/<repo>` (the same folder the settings guard protects). There is
no CLI path to an installed plugin's worker: `orca plugin dev request` reaches development
plugins only ("Installed plugins are refused"), and Orca 1.4.277 has no `orca plugin request`. A
repo that is not set up is `ask-owner`, without reading the PR.

`--store <file>` reads another file instead, and the output's `settingsSource` says
`(--store override)`. It exists for tests. Stated plainly: a bot could pass its own file to give
itself an auto rule. The pr-merge SOUL forbids it, and the output names the source, but nothing
enforces it, the same accident-guard-not-sandbox limit as the settings guard.

## 5. Loomwright projects (parked PRs)

Loomwright's drain holds the claim while it reviews and tries its trusted auto-merge. When it parks
instead of merging (agreed with lw-dev, 2026-11-28; the Loomwright side is design piece D):

1. **`handover --to pr-merge`** (its claim to pr-merge, the same no-gap order as §1);
2. **add `loomwright:parked`**;
3. **send the handoff** to `bot:pr-merge` as **`--type status`** (Loomwright's drain runs as a
   dispatched worker, so Orca refuses `--type handoff` from it, §1), with `dev-bot:` the project's
   dev bot if Loomwright knows it, else `dev-bot: none`, plus `holder:` and `reason:` lines.

**Fallback**, when the handover or the send cannot be done (no pr-merge bot, Orca not reachable,
or `handover` refused `not-accepting`, exit 11 or 20: [Receiver readiness](#receiver-readiness)):
release its claim, then add `loomwright:parked` (release first, so a reader that sees the label
finds the PR free), then send the handoff body as `--type status` to the stand-in.

pr-merge removes the label once it holds the claim: `claim-step.js unpark` after a handover (it
refuses unless the caller is the live holder), or `claim-step.js take` on the fallback path (a
take removes it). Then it runs the same table; its replies go to `replyRecipient` (the project's
dev bot when the settings name one, else the owner).

How pr-merge wakes on the fallback's label: Orca offers a `github.labeled label=loomwright:parked`
automation trigger, but it does not fire for labels the owner's own account adds, which is how
Loomwright runs `gh`. Details and the workaround: [bots/pr-merge.md](bots/pr-merge.md#wake-ups-what-orca-offers-checked-2026-11-28-orca-14277).
The handoff message (step 3) is what wakes pr-merge on the main path.

## Verified live

2026-11-28, against `vikashruhilgit/studio-sandbox` (required check `ci`, no review required),
settings built with `settle()` from the repo's real protection read and passed with `--store`:

- **(a) green + auto → merged.** PR #30: `studio-sandbox-dev` took the claim; `pr-merge`'s take was
  refused (`held`); `handover --to pr-merge` moved it (one marker left, holder `pr-merge`).
  `merge-step --apply` as `studio-sandbox-dev` was refused (`not-holder`, exit 1); as `pr-merge`
  with `--expect-sha` it merged (`35b36c3`, squash), deleted `pieceb-a-green` and released the
  claim (label gone).
- **(b) conflict → fix.** PR #31 (same README line as #30): `fix` / `conflict`. Handed to
  `pr-merge` and back to `studio-sandbox-dev` (one marker each time); `--fix-rounds 2` turned it
  into `ask-owner`.
- **(c) pending → wait.** PR #32 (CI sleeping): `wait`, "checks pending: ci (in_progress), ci
  (in_progress)".
- **(d) ask → ask-owner.** PR #33, green: `ask-owner` "merge rule is ask" under the `ask` settings,
  `merge` under the auto ones.
- **(e) stale SHA refused.** PR #33, held by `pr-merge`, a commit pushed after the handoff SHA:
  `merge-step --apply --expect-sha <old>` refused `stale-sha` (exit 1). With CI green on the new
  head, `gh pr merge --match-head-commit <old>` was refused by GitHub: "Head branch was modified".
  The PR stayed open.
- **Guard.** This branch's compiled hook, fed the PreToolUse payload for
  `node …/merge-step.js --repo … --pr 33 --apply` while `pr-merge` held #33: denied with no holder
  and as `studio-sandbox-dev`, allowed as `pr-merge`; the same line without `--apply` allowed.

#31–#33 were closed and their branches deleted.

### Piece C: the dev bot's side (2026-11-28, studio-sandbox PR #34)

Test dev bot `lwo-test-dev` (a holder id only, no bot created); settings built with `settle()` from
the repo's live protection read (`ci` required, no review) and passed with `--store`:

- `claim-step take` as `lwo-test-dev`, then `handoff-step` with the real `orca`: the send was
  refused ("There is no bot named pr-merge on this computer …"), exit 1, `refused: send-failed`,
  `restored: true`; the PR had one marker, `lwo-test-dev`'s (a new one: handed back, not kept).
- `--round 4`: refused before any write ("pr-merge has already sent 2 fix rounds back").
- `reply-step` on `fix-needed required check failed: ci (failure)`: `verified: true` (the claim is
  `lwo-test-dev`'s) and the printed next step `handoff-step.js … --round 2`.
- `handoff-step --round 2` with `LOOMWRIGHT_ORCA_BIN` set to a stand-in that records its argv and
  answers `{"ok":true}`: exit 0, holder `pr-merge` (one marker); the stand-in got exactly
  `orchestration send --to bot:pr-merge --type handoff --subject "handoff …#34" --body <v1 body,
  round: 2> --json`.
- As `pr-merge`: `parseHandoff` of that body, `claim-step check` (holder `pr-merge`), `merge-step
  --expect-sha <head> --fix-rounds 1`: `merge`. The same with `--apply` as `lwo-test-dev` was
  refused by the installed claim-guard hook before it ran; as `pr-merge` it merged (`11ee3df`,
  squash), deleted the branch and released the claim (no comments, no labels left).
- `reply-step` on `merged 11ee3df…`: `verified: true`, steps pull main (run: fast-forwarded to
  `11ee3df`), ask the owner about the worktree (none given), `orca bot item done`. A `merged` with
  another SHA: `verified: false`; a body that is not a reply: exit 2.

### Receiver readiness (2026-12-01, studio-sandbox PR #48)

A throwaway PR (CI `ci` green), a temp store passed with `--store` (the real store untouched), test
holder `lwo-test-dev`:

- `claim-step receiver --to pr-merge` with no mirror: exit 20, `accepting: false`. With an empty
  list: exit 11. With `pr-merge` on: exit 0 and its `since`.
- `take` as `lwo-test-dev`, then `handover --to pr-merge`: refused `not-accepting` with
  `receiverExit` 20 (no mirror), then 11 (empty list), exit 20 / 11; the PR kept exactly one marker,
  `lwo-test-dev`'s.
- The compiled handoff-step core, run in-process with the real `gh`, the temp store's mirror and a
  stand-in send: `refused: not-accepting`, `holder: lwo-test-dev`, no send, one `handoff` line in the
  temp store's log with `refused: not-accepting` and the head SHA.
- `pr-merge` switched on: `handover --to pr-merge` moved the claim (one marker, `pr-merge`). With
  `pr-merge` switched off again, pr-merge's `handover --to lwo-test-dev` still went through (handing
  back is never checked). Released, closed, branch deleted: no comments or labels left.
