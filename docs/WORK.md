# Work: who is working what

The **Work** panel shows, for each project set up in the **Projects** panel ([PROJECTS.md](PROJECTS.md)),
who is on it right now. It is read-only: it never takes, releases or hands over a claim, and the
only file anything here writes is the handoff log below, written by the bot CLIs.

## What it shows

At the top, the daily usage budget's strip: today's share of the weekly limit, both caps and which
enforces, the week, the budget day, reading age, the probe's cost, the suggested credit cap, and
the budget's warnings (paused, stale) first, then its setup notes and today's queued plan lines.
[BUDGET.md](BUDGET.md#the-work-panel).

Warnings first, across all projects, most urgent first:

1. **handed off, no pr-merge bot**: pr-merge holds the PR's claim (or the handoff log has a sent
   handoff with no reply after it), and `orca bot list` has no `pr-merge`. Nobody will merge or
   answer it.
2. **parked, nobody holding**: the PR carries `loomwright:parked` and no live claim. pr-merge has
   not picked it up ([HANDOFF.md §5](HANDOFF.md#5-loomwright-projects-parked-prs)).
3. **round at max**: the last handoff or reply is at round 3 (`MAX_FIX_ROUNDS + 1`) and the PR
   was not merged. No more fix rounds, so the owner decides.
4. **expired lease, still marked**: the newest marker's lease has ended but the marker (and
   usually `loomwright:claimed`) is still on the PR. The PR counts as free ([CLAIM.md](CLAIM.md#liveness)).
   A `loomwright:claimed` label with no marker at all is reported here too.

Then one card per project:

- **Dev bot**: the project's `devBot` setting, else a bot whose `orca bot list` description names
  the repo (the same rule as setup, `botsServing`). It is marked *exists*, *not in bot list*, or
  *unknown* when the list could not be read.
- **Merge bot**: whether `pr-merge` is in `orca bot list`.
- **Each open PR** (newest first, at most 30): link and title, *draft*; the claim as
  `holder (kind) · 12m left` or `· expired 5m ago`, or *unclaimed*; *handed to pr-merge* when
  pr-merge is the live holder; *loomwright:parked*; and from the handoff log
  `round 2 of 3 handed off 12m ago · last decision pr-merge: fix: … 5m ago · last reply fix-needed: … 45m ago`,
  or for a Loomwright park with no dev-bot handoff
  `round 1 of 3 (no dev-bot handoff logged) · parked PR picked up by pr-merge (take) 20m ago · last decision pr-merge: wait: … 15m ago`.
  The round is the last successful handoff's, else the last decision's. *waiting for pr-merge*
  shows while a sent handoff has nothing after it that answers it: a reply, or a decision that
  settles pr-merge's part (`fix`, `ask-owner`, `stop`, or a merge it applied; `wait` and a merge
  not applied yet keep it with pr-merge).
  PRs with neither label and no log entry fold away under *other open PRs, no claim label*.

## Where the data comes from

The worker (`src/work-worker.ts`) reads, per refresh, all GET:

| Read | For |
| --- | --- |
| `orca bot list --json` (once) | the dev bot and pr-merge exist (`src/orca-cli.ts`, the setup's own read) |
| `GET repos/{o}/{r}/pulls?state=open` | open PRs, their labels and draft state (the REST list, not search: its label index lags) |
| `GET repos/{o}/{r}/issues/{n}/comments` | the claim markers ([CLAIM.md](CLAIM.md)), only for PRs carrying `loomwright:claimed` or `loomwright:parked`, or known to the handoff log (at most 20 per repo) |
| the handoff log | rounds and replies |

A PR with a marker but neither label (and no log entry) is not read, so its claim is not shown:
the label is how tools find claims ([CLAIM.md](CLAIM.md#where-a-claim-lives)).

## The handoff log

Orca keeps the handoff and pr-merge's replies as orchestration messages, and
`orca orchestration inbox` can list them, but they cannot be tied back to a PR reliably:
pr-merge's replies are `merged <sha>` / `fix-needed <reason>` / `waiting-owner <why>` with no
repo or PR in them, and the round is only in the handoff's body. GitHub has neither. So the bot
CLIs append one JSON line each time they act to

```
<Orca user data>/plugins-data/<plugin key>/handoff-log.jsonl
```

beside `storage.json`, in the store folder every reader and writer resolves the same way
([PROJECTS.md](PROJECTS.md#which-folder): the installed plugin's folder when one is installed):

- `handoff-step.js`: every attempt that got past the readiness check (a claim write may have
  happened): `{"v":1,"at":…,"event":"handoff","repo","pr","round","devBot","to","head","ok","refused"?,"sentAs"?,"reason"}`.
  `sentAs` (`handoff` or `status`) is the type the handoff went out as, set when it was sent:
  `status` when Orca refused `handoff` from a dispatched worker ([HANDOFF.md](HANDOFF.md) §1).
  A `not-ready` refusal writes nothing to GitHub and is not logged.
- `reply-step.js`: every reply it parsed, after its GitHub check:
  `{"v":1,"at":…,"event":"reply","repo","pr","round","devBot","reply","detail","verified"}`.
- `merge-step.js`: every decision it evaluated **with `--apply`, or as the PR's live claim holder**
  (`LOOMWRIGHT_CLAIM_HOLDER` / `--holder`, checked with one claim read):
  `{"v":1,"at":…,"event":"decision","repo","pr","head","decision","reason","round","holder","applied","refused"?,"mergeSha"}`.
  `decision` is `merge|ask-owner|fix|wait|stop`; `round` is `--fix-rounds` + 1; `applied` is true
  when `--apply` merged; `refused` is `applied.refused` when `--apply` did not merge (`not-merge`,
  `no-holder`, `not-merger`, `not-holder`, `stale-sha`, `merge-failed`); `mergeSha` the merge
  commit read back. `head` is null when the repo is not set up (the PR was not read). A read-only
  evaluation by anyone else (no `--apply`, not the holder) writes nothing; its output's `log` says
  why.
- `claim-step.js`: a `take` that removed `loomwright:parked` (the label was on the PR: GitHub's
  label DELETE answered, not 404), and every successful `unpark`, so Loomwright parks show:
  `{"v":1,"at":…,"event":"parked-pickup","repo","pr","holder","via":"take"|"unpark"}`. A take on an
  unparked PR, a renewal, a refused take or unpark, check, release and handover write nothing.

Each CLI's JSON output has `log: {written, file | note}` when it logged or decided not to
(merge-step), absent otherwise. `merge-step --store <file>` and `claim-step --store <file>` (tests)
write the log beside that file instead, and only when that file exists; the live check below uses
it with a temp store. When the store is the installed
plugin's and Orca has not made its folder yet, the CLI makes it (mode 700; Orca writes
`storage.json` into it later). When the store is ambiguous or there is none, nothing is written and
`log.note` says why: never into a guessed folder, so never into a stale `local.` store while an
install is recorded. Text fields are flattened to one line and cut at 300 characters.

**Who may write it.** Agents append only by running the CLIs. The settings guard
([PROJECTS.md](PROJECTS.md#the-guard)) refuses any agent tool call that writes into the store folder,
and that covers this file: `echo … >> …/handoff-log.jsonl`, `sed -i`, Write / Edit on it are
refused (tested in `src/handoff-log.test.ts`); reading it is allowed. The CLIs' own command lines
do not name the folder, so the guard lets them run; a `--store` that points into the real store
folder names it, and is refused like any other write there. Nothing rewrites or deletes a line.

Limits, stated plainly:

- It is a record of what the dev bot's CLIs did, not proof. reply-step logs `verified` (whether
  GitHub agreed), and the panel marks a reply GitHub disagreed with. A bot could run reply-step
  with a made-up body; the line would say so only through `verified`. The guard is an accident
  guard, not a sandbox (the same limit as the settings guard).
- pr-merge's decisions are logged only as merge-step runs them. Its replies themselves are not:
  when pr-merge answers the owner instead of a dev bot (no dev bot known), there is no reply line,
  only its decision line. A decision pr-merge reaches without running merge-step (a malformed
  handoff, the dev bot still holding the claim, §2 step 1-2) is not logged.
- A handoff done by hand (Loomwright's park, §5, or a bare `orca orchestration send`) has no
  handoff line. A Loomwright park appears once pr-merge picks it up through `claim-step take` or
  `unpark` (a `parked-pickup` line) and evaluates it (a `decision` line, which gives the round);
  before that the panel shows the claim (*handed to pr-merge*) and the label, without a round.
- The round in a decision line is what pr-merge passed as `--fix-rounds` (+1); a pr-merge that
  leaves the flag out logs round 1.
- The reader reads the last 512 KB (about 1500 entries); the file is never trimmed.

## Refresh

On open, then every `statusRefreshSeconds` while the panel is visible but never more often than
every 60 s, and on **Refresh**. The worker answers repeat requests from a 30 s cache.

## Request

`work.status {force?}` returns `WorkStatus` (`src/work-protocol.ts`).

## Tests

`src/fixtures/work.ts` (REST pulls shaped like a real studio-sandbox capture, marker comments in
the exact format `src/claim.ts` writes, a log with three rounds), `src/work.test.ts` (the view and
every warning), `src/handoff-log.test.ts` (the format, the reader, the guard), `src/work-worker.test.ts`
(what is read and what is not, the cache, no storage writes), `src/work-panel.test.tsx`, and the
log lines in `cli/src/handoff-step.test.ts` (and the `--store` log location), `cli/src/reply-step.test.ts`,
`cli/src/merge-step.test.ts` (logged with `--apply` or as the holder, every refusal, not logged
otherwise) and `cli/src/claim-step.test.ts` (parked pickups by take and unpark, nothing else). The
fixture `PR_MERGE_LOG` (a Loomwright park picked up and evaluated, a decision after a handoff)
drives the row text in `src/work.test.ts` and `src/work-panel.test.tsx`.

## Verified live

2026-11-28, `vikashruhilgit/studio-sandbox` PR #35 (throwaway, closed and its branch deleted after),
test dev bot `lwo-test-dev` (a holder id only; no bot created, no project saved):

- `claim-step take` as `lwo-test-dev`; `handoff-step` round 1 with a stand-in `orca` that records
  its argv and answers `{"ok":true}`: holder `pr-merge`, `log.written: true`.
  `claim-step handover` pr-merge → `lwo-test-dev`; `reply-step` on `fix-needed required check
  failed: ci (failure)`: `verified: true`, logged; `handoff-step --round 2`: logged. The log held
  exactly those three lines.
- `LOOMWRIGHT_LIVE_WORK=1 orca plugin test .` (`live/work-live.test.ts`: the real reads, rendered by
  the real panel): warning first, *#35 is handed to pr-merge (it holds the claim, 60m left), but
  there is no pr-merge bot*; the row `pr-merge (orca-bot) · 60m left` and `round 2 of 3 handed off 1m
  ago · last reply fix-needed: required check failed: ci (failure) 1m ago · waiting for pr-merge`.
  After releasing the claim and adding `loomwright:parked`: both *handed off, no pr-merge bot (per
  the handoff log)* and *parked and nobody holds it*, the row *unclaimed*.
- A direct `echo … >> …/handoff-log.jsonl` from this Claude Code session was refused by the
  installed claim-guard hook's settings guard.
- Dev-loaded in Orca 1.4.277: `orca plugin dev request . work.status` from the real worker read
  the bot list and the log (3 entries); no project is set up on this machine, so no card. Unloaded
  after. `orca plugin shot` was not taken: the live-panel shot opens the panel in the owner's
  sidebar, and `--scenario` refuses while Orca's window is on screen.

2026-11-29, decision and parked-pickup lines, `vikashruhilgit/studio-sandbox` PR #38 (throwaway,
closed and its branch deleted after), with a temp store only (`--store`, a scratch `storage.json`
with the sandbox set up, rule `ask`; the real store and settings were not touched):

- `loomwright:parked` added; `claim-step take` as `pr-merge` with `--store`: `wasParked: true`,
  label removed, a `parked-pickup` line (`via: take`) in the temp log.
- `merge-step --holder lwo-test-other` (not the holder): `not logged: a read-only evaluation by
  lwo-test-other, who does not hold the claim`. `merge-step` as `pr-merge` (the holder): `ask-owner`
  (*merge rule is ask*), a `decision` line with the real head, round 1, `applied: false`. Nothing merged.
- `LOOMWRIGHT_LIVE_WORK=1 LOOMWRIGHT_LIVE_STORE=<temp storage.json> orca plugin test .`: the row
  `pr-merge (orca-bot) · 30m left` and `round 1 of 3 (no dev-bot handoff logged) · parked PR picked
  up by pr-merge (take) 1m ago · last decision pr-merge: ask-owner: merge rule is ask: the owner
  approves every merge 1m ago`; *Handoff log: 2 entries* (the temp file).
- Claim released, PR closed, branch deleted, temp store removed.
