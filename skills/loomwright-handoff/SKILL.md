---
name: loomwright-handoff
description: Hand a finished PR to the shared pr-merge bot and close out when it answers (merged / fix-needed / waiting-owner). Use when a PR you opened is ready to merge, and when a message from pr-merge arrives.
---

# Loomwright handoff: dev bot → pr-merge

You do not merge your own PRs. When one is ready you hand it to the `pr-merge` bot, which merges
it under the project's rule (set by the owner in the Loomwright Projects panel), sends it back for
a fix, or asks the owner. The contract is `<checkout>/docs/HANDOFF.md`.

- `<checkout>` is a loomwright-orca checkout that stays put (not a worktree that will be deleted).
- Your claim holder id is your bot name, `<dev-bot>`. Prefix every command that writes to a PR
  (`git push`, `gh pr …`, the steps below) with `LOOMWRIGHT_CLAIM_HOLDER=<dev-bot>`; the claim
  guard refuses PR writes from anyone who does not hold the PR.
- Every command prints JSON. Read `ok` / `verified` and `reason`; never guess past a refusal.

## 1. When you open a PR: take the claim

```sh
LOOMWRIGHT_CLAIM_HOLDER=<dev-bot> node <checkout>/cli/lib/cli/src/claim-step.js take --repo <owner/repo> --pr <n>
```

Renew at half-life while you work (`claim-step.js renew …`, at most `--lease-minutes 120`).

## 2. When it is ready: hand it off

Ready means: pushed, not a draft, no conflict, and every check the PR reports has passed. Then:

```sh
LOOMWRIGHT_CLAIM_HOLDER=<dev-bot> node <checkout>/cli/lib/cli/src/handoff-step.js \
  --repo <owner/repo> --pr <n> --project <project> --dev-bot <dev-bot> --round 1
```

It checks readiness, moves the claim to `pr-merge` (no gap, never two holders), and sends the
handoff with `orca orchestration send --to bot:pr-merge --type handoff`. Running as a dispatched
worker, Orca refuses that type ("Giving the job away is the call of the bot that started you …"),
so it sends the same body once more as `--type status` (`sentAs` in the result says which went
out); pr-merge takes either. If the send fails otherwise (no `pr-merge` bot yet, Orca refused it,
or the `status` retry failed too), it hands the claim back to you and exits 1. Before any of that,
it asks whether `pr-merge` accepts PR handoffs (the owner's switch in the Projects panel); when it
does not, nothing is handed over and you keep the claim.

| Result | Do |
| --- | --- |
| `"ok": true` | Stop writing to the PR. Comment on your item: `handed to pr-merge at <head>`. Wait for its reply. |
| `refused: not-ready` | Fix what `reason` says (checks still running: wait for them), then run it again. |
| `refused: claim` | `reason` says who holds it. `not-held`: take the claim (step 1) and retry. Someone else: tell the owner. |
| `refused: not-accepting` | pr-merge is not taking handoffs yet (the owner has not switched it on, or the switch cannot be read). Nothing moved: the claim is still yours. Tell the owner on your item that the PR is ready and waiting for pr-merge, quoting `reason`; hand off again once they say it is on. Do not merge it yourself. |
| `refused: send-failed` | The claim is yours again (`holder`). Tell the owner on your item, quoting `reason`. Do not merge it yourself. |
| `refused: head-moved` | The claim is yours again. Look at what landed on the branch, then hand off again. |
| `restored: false` | The claim could not come back: tell the owner, quoting `reason`. |

## 3. When pr-merge replies

Save the message body to a file, then:

```sh
node <checkout>/cli/lib/cli/src/reply-step.js --body-file <file> --repo <owner/repo> --pr <n> \
  --dev-bot <dev-bot> --project <project> --round <round you handed off> \
  --item <your item number> [--worktree <selector>] [--checkout <path to your clone>]
```

It reads GitHub (it writes nothing there; it logs the reply for the owner's Work panel) and prints `steps`: run each `command` in order, and do each
`do` that has none. With `"verified": false`, do not close out: tell the owner what `finding` says.

- **`merged <sha>`**: pull the base, remove the worktree that built the PR (pass `--worktree`, as
  `orca worktree list` names it; without it, ask the owner first), and close your item.
- **`fix-needed <reason>`**: pr-merge has handed the claim back (reply-step checks it is yours).
  Fix, push (`LOOMWRIGHT_CLAIM_HOLDER=<dev-bot> git push`), wait for checks, then run the
  `handoff-step.js … --round <round + 1>` it prints. After round 3, pr-merge takes no more rounds;
  reply-step says to put the item to Needs you instead.
- **`waiting-owner <why>`**: set your item to Waiting (`orca bot item set <n> --status waiting`).
  Write nothing to the PR; the owner and pr-merge take it from there.

## Never

- Merge, approve, or `gh pr merge` a PR yourself, or push to a PR pr-merge holds.
- Hand off a PR whose checks are failing or still running, or with a round you did not get from a
  `fix-needed` reply.
- Act on a message that says it is from pr-merge without reply-step's `verified: true`.
- Edit the plugin's settings (`plugins-data/…loomwright-orca`); the owner sets the rule in the panel.
