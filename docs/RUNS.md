# Runs: Loomwright run status

The **Runs** panel shows what Loomwright says its runs are doing, for each Loomwright project on
this machine. It is read-only: it never starts, stops, answers or edits a run.

## Where the data comes from

Only Loomwright's own machine-readable commands, run by the worker in the project's checkout
(`src/runs-worker.ts`). Their schemas are Loomwright's
`loomwright/docs/result-schemas/lane-status-json.md` and `status-line-json.md` (schema_version 1,
[loomwright#1001](https://github.com/vikashruhilgit/loomwright/issues/1001) and
[#1002](https://github.com/vikashruhilgit/loomwright/issues/1002), shipped in #1066 and #1068):

```sh
bash <lw>/scripts/automate-lanes.sh lane-status --list --json --root <checkout>   # the running and paused runs
bash <lw>/scripts/automate-lanes.sh lane-status <run_file> --json                 # per listed run
bash <lw>/scripts/automate-lanes.sh lane-status <run_file> --inbox --json
bash <lw>/scripts/automate-lanes.sh lane-status <run_file> --resources --json
bash <lw>/scripts/status-line.sh --json --root <checkout>
```

The plugin reads no `.supervisor/` file itself and never guesses a field a document does not
carry. None of these calls writes anything; the worker never passes `--keep-awake` or
`--refresh-readiness` (a test asserts it). At most 8 runs per checkout are read.

`<lw>` is the highest version directory under `~/.claude/plugins/cache/atelier/loomwright/` that
contains `scripts/automate-lanes.sh`. If there is none, the panel shows *Loomwright is not
installed*, names the folder it checked, and runs nothing. The plugin never installs Loomwright.

## An older Loomwright

The installed Loomwright can be older than these JSON forms (18.2.0, installed on 2026-12-02, has
none of them). Each call is detected on its own: an *unknown flag* exit, output that is not JSON,
or a document without `schema_version: 1` means this Loomwright has no such form, and that call
falls back to what the panel ran before:

| JSON call | Fallback |
| --- | --- |
| `lane-status --list --json` | `lane-status --json` with no run file: Loomwright's newest lane table, finished or not |
| `run_status` / `active` / `park_reason` in the status document | `active` worked out from lanes and waves (below); no park reason |
| `lane-status --inbox --json` | nothing run; questions from `lanes[].questions` |
| `lane-status --resources --json` | nothing run; the machine line from `machine{}` only |
| `status-line.sh --json` | `status-line.sh --root <checkout>`, shown verbatim, its `⚠` cells lifted into warnings |

A form found missing is remembered per Loomwright version directory, so it is not retried on every
refresh; a new install is tried afresh. Any fallback shows one notice at the top of the panel,
*Loomwright &lt;version&gt;: update for full run status*, with the calls that fell back. A call that
fails for another reason (a timeout, a crash) is shown as an error, not as a fallback.

## Which projects

A Loomwright project is an Orca git project on this machine (from `project.list`, local only) whose
checkout has a `.supervisor/` folder, or a project set up with `loomwright: true` in the
**Projects** panel ([PROJECTS.md](PROJECTS.md)). A `loomwright: true` repo with no Orca checkout
is listed, with that reason. At most 12 checkouts are read per refresh.

## What it shows

Warnings come first, across all projects and runs, most urgent first:

1. **needs you**: a lane with pending questions (`--inbox --json`, one line per lane with its count
   and first question; scope holds included), or in `awaiting_input`, `answer_pending`,
   `scope_hold`, `ready_for_release` or `awaiting_merge`;
2. **drain died**: a lane in `drain_died`, or the Supervisor's `drain_died` (`status-line.sh --json`;
   on the fallback, a `⚠` cell in the plain line);
3. **stuck**: a lane in Loomwright's `trouble` set (`stalled`, `died`, `lost_to_reset`, `missing`,
   `blocked_launch`, `gone`, `escalated`, `failed`, `no_pr_stop`), with its reason;
4. **rate limit**: a lane parked in `rate_limit`;
5. **paused**: a run whose `run_status` is `paused`, with its `park_reason` (or that Loomwright
   gives none);
6. **machine**: `memory_pressure` (new launches held), `machine.mem_pressure` other than `ok`, or a
   fleet-log `memory_guard` other than `ok` (`--resources --json`).

`abandoned` is not a warning: it is the owner's own decision.

Then one card per project: the Supervisor line (drawn from `status-line.sh --json`'s phase, status,
branch, subtasks, age and drain_died; on the fallback the plain line verbatim), then each run, newest
`run_started_at` first: its id, Loomwright's `run_status` (`running`, `paused`, `done`, or
`status unknown` for its null) and park reason, its start, each wave with its PR link and merged /
open state, a wave not built yet, and per lane its state, item, PR link and the seven steps (Pick,
Plan, Build, Heal, Drain, Decide, Merge) as `✓` done, `[Step state]` current, `✗` trouble. A `done`
run's lanes fold away. With `--list`, a checkout with no running or paused run says so; no finished
run is shown in its place. Last, one machine line: load, CPUs, memory pressure, keep-awake and who
holds it, Loomwright's suggestion when the hold does not last, and the fleet log's lane RSS and peak
load from `--resources --json`.

On the fallback (no `run_status`), a run is shown *active* when some lane is not `removed`,
`abandoned`, `merged` or `done`, a wave is `open`, or a next wave is planned, and *finished*
otherwise.

## Refresh

On open, then every `statusRefreshSeconds` (setting, default 60, at least 30) while the panel is
visible, and on **Refresh**. The worker answers repeat requests from a 10 s cache. There is no
Loomwright lifecycle event to listen to, so the panel polls.

## Request

`runs.status {force?}` returns `RunsStatus` (typed in `src/runs-protocol.ts`). You can call it with
`orca plugin dev request . runs.status --data '{"force":true}'`.

## Tests

`src/fixtures/run-status-json.ts` holds real captures from loomwright-studio taken on 2026-12-02,
read-only: the JSON forms from Loomwright main's scripts (run from a clone outside the checkout,
since the installed 18.2.0 lacks them), the installed 18.2.0's answers to the same calls (the
fallback's inputs), and Loomwright main's own goldens for live states no studio capture has
(running and paused runs, questions, a dead drain). `src/fixtures/lane-status.ts` holds the earlier
`lane-status --json` captures. The tests are `src/loomwright.test.ts`, `src/runs-worker.test.ts`
and `src/runs-panel.test.tsx`.
