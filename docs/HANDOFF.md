# Dev bot → pr-merge handoff (v1)

How a project's dev bot hands a finished PR to the shared `pr-merge` bot, what `pr-merge` decides,
and what it answers. The pieces:

- `src/handoff.ts`: the message bodies (`formatHandoff` / `parseHandoff`, `formatReply` /
  `parseReply`); `src/handoff.test.ts` is their spec.
- `src/claim.ts` `handoverClaim`: moves the claim with no gap and never two holders.
- `src/merge.ts` `decideMerge`: the decision table; `src/merge.test.ts` tests every row.
- `cli/`: the two commands a bot runs, compiled to plain node in `cli/lib/` (committed; CI checks
  it matches the sources with `cli/build.sh --check`):

```sh
node <checkout>/cli/lib/cli/src/claim-step.js <check|take|renew|release|handover> --repo o/r --pr N [--to <holder>] [--lease-minutes M]
node <checkout>/cli/lib/cli/src/merge-step.js --repo o/r --pr N [--expect-sha <sha>] [--fix-rounds N] [--apply]
```

Both act as `LOOMWRIGHT_CLAIM_HOLDER` (or `--holder`) and print JSON. The dev bot's holder id is
its Orca bot name (e.g. `studio-sandbox-dev`); the merge bot's is `pr-merge`.

## 1. The handoff

When its PR is ready (its own checks pass, nothing left to push), the dev bot, which holds the
claim, does these three steps in this order:

1. **Hand the claim over:**
   `LOOMWRIGHT_CLAIM_HOLDER=<dev-bot> node …/claim-step.js handover --repo o/r --pr N --to pr-merge --lease-minutes 60`
2. **Send the handoff** (only after step 1 printed `"ok": true`):

   ```sh
   orca orchestration send --to bot:pr-merge --type handoff \
     --subject "handoff o/r#N" --body-file <file with the body below>
   ```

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
3. **Stop writing to the PR.** From step 1 on, the claim guard refuses the dev bot's pushes and
   PR writes there.

If step 1 is refused, the dev bot does not send the handoff: `not-held` (its lease ran out: take
the claim again first), `held` (someone else has it: tell the owner), `lost-race` (retry once).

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

## 2. What pr-merge does

On a handoff message (and on a parked Loomwright PR, below):

1. `parseHandoff` the body. Malformed: reply `waiting-owner malformed handoff: …` to the sender.
2. `claim-step.js check`: the holder must be `pr-merge`. If the dev bot still holds it, it skipped
   step 1: reply `fix-needed hand the claim over before the handoff` (round unchanged). Free
   (a parked Loomwright PR): `claim-step.js take` as `pr-merge` (this also removes
   `loomwright:parked`).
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

The dev bot, on each reply (`parseReply`):

- `merged <sha>`: close out (item done, worktree cleanup, pull the base) and carry on.
- `fix-needed <reason>`: it holds the claim again (pr-merge handed it back first). Fix, push, then
  hand off again with `round` + 1.
- `waiting-owner <why>`: nothing; the owner and pr-merge take it from there.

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

**The claim guard** reads `node …merge-step.js … --apply` as a write to that PR (`src/guard.ts`),
because its `gh pr merge` runs inside node, out of the guard's sight. So on a claimed PR, only a
session whose `LOOMWRIGHT_CLAIM_HOLDER` (or command prefix) is the holder may run it; without
`--apply` it only reads and is never refused. A direct `gh pr merge` stays guarded as before.

### Where merge-step reads the settings

From the plugin's store file, read-only: `storage.json` in Orca's plugins-data folder, key
`project:<owner>/<repo>` (docs/PROJECTS.md; the same folder the settings guard protects). There is
no CLI path to an installed plugin's worker: `orca plugin dev request` reaches development
plugins only ("Installed plugins are refused"), and Orca 1.4.277 has no `orca plugin request`. A
repo that is not set up is `ask-owner`, without reading the PR.

`--store <file>` reads another file instead, and the output's `settingsSource` says
`(--store override)`. It exists for tests. Stated plainly: a bot could pass its own file to give
itself an auto rule. The pr-merge SOUL forbids it, and the output names the source, but nothing
enforces it, the same accident-guard-not-sandbox limit as the settings guard.

## 5. Loomwright projects (parked PRs)

Loomwright's drain holds the claim while it reviews and tries its trusted auto-merge. When it parks
instead of merging, it releases its claim and then adds `loomwright:parked` (docs/CLAIM.md). That
PR has no dev-bot handoff: pr-merge picks it up by the label, takes the claim (which removes the
label), and runs the same table. Its replies go to the project's dev bot when the settings name
one, else to the owner. Making Loomwright add the label is a Loomwright change (design piece D).

How pr-merge wakes on the label: Orca offers a `github.labeled label=loomwright:parked` automation
trigger, but it does not fire for labels the owner's own account adds, which is how Loomwright
runs `gh`. Details and the workaround: [bots/pr-merge.md](bots/pr-merge.md#wake-ups-what-orca-offers-checked-2026-11-28-orca-14277).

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
