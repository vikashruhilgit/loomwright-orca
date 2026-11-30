# PR claim contract (v1)

A claim says "one automation is working this PR; everyone else keep off". It lives on GitHub, so
any tool can honour it without Orca: this plugin (Orca bots), and Loomwright drains
(`/review-pr`, `/automate`). This file is the contract; `src/claim.ts` is the reference
implementation and `src/claim.test.ts` its executable spec.

## Where a claim lives

- **Source of truth: one issue comment on the PR** whose body contains the marker below. Edited in
  place on renew, deleted on release.
- **Label `loomwright:claimed`**: for humans and search only. Never decide from the label alone.
  Tools find candidate PRs with the label (this plugin lists open PRs carrying it), then read the
  comments. A PR with a marker but no label is still claimed for anyone who reads its comments.

## The parked label

**`loomwright:parked`** says "Loomwright's trusted auto-merge parked this PR instead of merging
it; the `pr-merge` bot should pick it up" ([HANDOFF.md](HANDOFF.md#5-loomwright-projects-parked-prs)).

- **Loomwright adds it** on a trusted-auto-merge park, after handing its claim over to `pr-merge`
  (`handover --to pr-merge`, then the label, then the handoff message:
  [HANDOFF.md §5](HANDOFF.md#5-loomwright-projects-parked-prs)). When it cannot hand over, it
  releases its claim and then adds the label: release first, so a reader that sees the label
  finds the PR free.
- **`pr-merge` removes it** once it holds the claim: `claim-step.js unpark` when the claim was
  handed to it (refused unless the caller is the live holder), or `claim-step.js take`, which
  removes it after every successful take.
- **Loomwright removes it too** if it re-takes the claim itself (a new drain round).

Like `loomwright:claimed`, it is a signal for finding PRs, never a claim: a parked PR is taken
through the marker protocol like any other.

## Marker format

Exactly one line, anywhere in the comment body (this plugin writes it as the first line):

```
<!-- loomwright-claim v1 holder=<id> kind=<orca-bot|loomwright> lease_until=<ISO> -->
```

| Field         | Rule                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `v1`          | Literal. Any other version is not a v1 marker and is ignored.                                  |
| `holder`      | 1–100 chars of `A-Z a-z 0-9 . _ : @ / + -` (no spaces). Stable per holder, e.g. `orca-bot@my-mac`, `loomwright@ci-runner-3`. |
| `kind`        | `orca-bot` or `loomwright`. Anything else: the marker is ignored.                              |
| `lease_until` | ISO-8601 UTC, second precision, `Z` suffix, e.g. `2026-11-28T12:30:00Z`: exactly `^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$` and a real calendar date and time (not `2026-02-30`, `24:00:00` or `:60`). Anything else, including fractions, offsets (even `+00:00`), a lowercase `z` or a missing `Z`, is ignored: the marker does not count and is never live. Write it only in this form. |

Single spaces between fields, fields in this order. Regex (first match in the body wins):

```
<!-- loomwright-claim v1 holder=(\S+) kind=(\S+) lease_until=(\S+) -->
```

The plugin follows the marker with one human-readable line (`🔒 Claimed by … until …`); readers
must ignore everything except the marker.

### Who can claim

Only comments whose REST `author_association` is `OWNER`, `MEMBER` or `COLLABORATOR` count. On a
public repo anyone can comment; without this rule any passer-by could lock a PR. Comments from
other associations are ignored even when the marker is well-formed.

## Liveness

A marker is **live** while `now < lease_until`, and **expired** from `lease_until` on. An expired
marker counts as free. Compare in UTC; keep clocks NTP-synced (skew eats into the lease).

## The holder

Order every counting marker by comment `created_at`, ties broken by the lower comment `id`. The
**holder** is the first *live* one. No live marker: the PR is free.

## Operations

All of them start by reading every comment on the PR (`GET /repos/{o}/{r}/issues/{n}/comments`,
paginated).

**check** → the holder (`holder`, `kind`, `lease_until`, comment id), or `free` (plus any
expired markers).

**take(holder, kind, lease)**
1. A live holder that is someone else → refuse, naming that holder. Write nothing.
2. The live holder is you → this is a renew (one marker, edited in place).
3. Free → delete expired markers (best effort; they no longer count either way), then post a new
   comment with your marker, `lease_until = now + lease`.
4. **Race check:** read the comments again. If the holder is not your new comment, delete your
   comment and refuse (`lost-race`), naming the winner. Otherwise add the label; you hold it.

**renew(holder, lease)** — only a *live* marker of yours: edit that comment in place with a new
`lease_until`, and delete any duplicate markers of yours. Someone else live → refuse. Yours has
expired → refuse (`expired`); take again instead, so a late renew can never beat someone who
took the PR while it was free.

**unpark(holder)** — the live holder removes `loomwright:parked` (it got the claim by handover, so
no take removed it). Not the holder → refuse (`not-held` / `held`), label left.

**handover(from, to, lease)** — the live holder `from` moves the claim to `to` with no gap and
never two holders: post `to`'s marker (`from`'s, older, still wins), re-read (`from` must still
hold it and `to`'s marker must be the next live one, else delete it and refuse `lost-race`),
delete `from`'s markers, re-read (`to` now holds it). Not the holder → refuse (`not-held` /
`held`). Used for the dev bot → `pr-merge` handoff and back ([HANDOFF.md](HANDOFF.md)).
In `claim-step.js`, a handover **to `pr-merge`** first asks whether pr-merge accepts PR handoffs
(the owner's switch, [HANDOFF.md](HANDOFF.md#receiver-readiness)); when it does not, it refuses
`not-accepting` before any GitHub call (exit 11; exit 20 when that cannot be read), and the caller
keeps its claim. Handovers to anyone else are not checked.

**release(holder)** — delete every marker comment of yours. If no other live marker remains,
remove the label (a 404 means it was already gone).

## Behaviour expected of a holder

- Renew well before `lease_until` (this plugin defaults to 30-minute leases; renew at half-life).
- **Soft lease cap: 120 minutes.** Take and renew for at most 120 minutes at a time, so a crashed
  holder blocks a PR for at most two hours. It is soft: readers do not enforce it (a marker with a
  longer lease still counts), but `claim-step.js` refuses `--lease-minutes` above 120. Work that
  runs longer renews.
- Re-check before each destructive step (push, merge, review). Resolution is recomputed by every
  reader on every read, so if two takers both briefly believed they won (eventual consistency),
  the loser finds out on its next check or renew.
- Release when done, including on failure paths. A crashed holder is freed by expiry.

## Enforcement in Orca

The same hooks also apply each set-up project's merge and push policy, and protect settings files
([GUARD.md](GUARD.md)). This section is about claims.


This plugin's worker refuses an Orca agent's command when it would write to a PR another holder
has live:

- **`agent.tool.before`** (Claude Code waits for the answer): Bash tool calls.
- **`terminal.send`**: text Orca, the CLI or a plugin sends to a terminal (not a person typing).

It recognises `gh pr merge|close|reopen|edit|comment|review|ready|lock|unlock|update-branch`,
`gh api` non-GET calls to `repos/{o}/{r}/pulls|issues/{n}…`, `git push` (the destination
branch, or the workspace's current branch, mapped to its PR), and
`node …/merge-step.js --repo o/r --pr N --apply` (the `pr-merge` bot's merge, whose `gh pr merge`
runs inside node; [HANDOFF.md](HANDOFF.md#4-merge-step---apply-who-may-merge-and-which-sha)). It lets a command through when the
live holder is this Orca's own holder id, or when the command declares the holder with an env
prefix:

```sh
LOOMWRIGHT_CLAIM_HOLDER=loomwright@ci-runner-3 gh pr comment 42 -b "…"
```

A Loomwright drain running inside an Orca terminal should prefix its direct `gh`/`git push`
calls this way so its own claim does not block it.

Limits, stated plainly:

- It reads the command text only. A script that calls `gh` or `git push` internally
  (`bash scripts/x.sh`) is not seen.
- It decides from an in-memory index (hooks must not await GitHub): a claim taken elsewhere is
  enforced up to `refreshSeconds` (default 60 s) later. Claims taken through this worker are
  indexed at once.
- It indexes open PRs carrying the label, in the repos of this machine's local worktrees and any
  repo opened in the panel (at most 20).
- Failure passes (`onError: pass`): if the worker is down or slow, commands run.
- Agents on SSH/WSL hosts are not hooked by Orca yet; other agents than Claude Code only report
  tool calls, so their Bash calls cannot be refused (their `terminal.send` input still can).
- Only agents in Orca **terminals** are hooked. An Orca chat / structured worker session
  (`ORCA_STRUCTURED_SESSION=1`), bots included, fires no plugin hook (probed: only
  `agent.status.changed`), so the plugin cannot refuse its commands. The Claude Code hook below
  covers those sessions, and the Orca-side fix is tracked in
  [#3](https://github.com/vikashruhilgit/loomwright-orca/issues/3).
- Repos opened only in the panel are watched until the worker restarts; the repos of this
  machine's local worktrees are always watched.

Verified in a real Orca (1.4.277, dev-loaded, against vikashruhilgit/studio-sandbox): a terminal
Claude Code agent's `gh pr comment` and `git -C <clone> push origin <branch>` were refused with
`PreToolUse:Bash hook error: local.loomwright-orca: Loomwright claim: …` while another holder's
claim was live, and both went through after release; `orca terminal send` of the same comment was
refused with `terminal.send denied by plugin local.loomwright-orca: …`. The hook's `workspaceId`
is Orca's worktree id `<repoId>::<path>`, not a `workspace.list` id; the worker matches it by
path.

## Enforcement in any Claude Code session

[`hooks/claim-guard`](../hooks/claim-guard/README.md) is a Claude Code `PreToolUse` hook on `Bash`
that applies the same rules (it runs `src/guard.ts`, compiled) in every Claude Code session it is
installed for, Orca structured sessions and bots included. It reads claims from GitHub itself,
reusing them for at most 15 s. It guards only repos whose owner is in `LOOMWRIGHT_CLAIM_OWNERS`
(default `vikashruhilgit`). A write to any other repo, or to one it cannot resolve, is allowed
without a GitHub call. Within that scope it **fails closed**: a PR write whose claims cannot be
read is refused. A session names itself with `LOOMWRIGHT_CLAIM_HOLDER` in its environment, or the
command declares it with the env prefix above.

## Conformance

[`docs/claim-vectors/lease-until-vectors.json`](claim-vectors/lease-until-vectors.json) is the v1
conformance list for `lease_until`, shared with Loomwright (provenance in
[`claim-vectors/README.md`](claim-vectors/README.md)). Any implementation of this contract must
accept every `accept` vector, reject every `reject` vector, and use `accept_re` plus the round
trip in `rule`; here `src/claim-vectors.test.ts` enforces it against `parseLeaseUntil`. A change to
the list goes through both repos (loomwright-orca and Loomwright), keeping the two copies
identical; a vector one side fails is a contract bug, not a local exception.

## Live test

`live/claim-live.test.ts` runs take → check → refused take → renew → rival marker → release
against a real PR in `vikashruhilgit/studio-sandbox` (the repo is hard-coded):

```sh
LOOMWRIGHT_LIVE_PR=<throwaway PR number> orca plugin test .
```

Without `LOOMWRIGHT_LIVE_PR` it skips.
