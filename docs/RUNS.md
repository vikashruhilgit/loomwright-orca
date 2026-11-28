# Runs: Loomwright run status

The **Runs** panel shows what Loomwright says its runs are doing, for each Loomwright project on
this machine. It is read-only: it never starts, stops, answers or edits a run.

## Where the data comes from

Only Loomwright's own commands, run by the worker in the project's checkout (`src/runs-worker.ts`):

```sh
bash <lw>/scripts/automate-lanes.sh lane-status --json   # cwd: the checkout
bash <lw>/scripts/status-line.sh --root <checkout>
```

The plugin reads no `.supervisor/` file itself. `lane-status` with no run file reads the
checkout's newest lane table (Loomwright's own choice). Without `--keep-awake` or
`--refresh-readiness` it writes nothing; the worker never passes those flags (a test asserts it).

`<lw>` is the highest version directory under `~/.claude/plugins/cache/atelier/loomwright/` that
contains `scripts/automate-lanes.sh` (18.1.2 on 2026-11-28). If there is none, the panel shows
*Loomwright is not installed*, names the folder it checked, and runs nothing. The plugin never
installs Loomwright.

## Which projects

A Loomwright project is an Orca git project on this machine (from `project.list`, local only) whose
checkout has a `.supervisor/` folder, or a project set up with `loomwright: true` in the
**Projects** panel ([PROJECTS.md](PROJECTS.md)). A `loomwright: true` repo with no Orca checkout
is listed, with that reason. At most 12 checkouts are read per refresh.

## What it shows

Warnings come first, across all projects, most urgent first:

1. **needs you**: a lane with pending questions (`questions[]`), or in `awaiting_input`,
   `answer_pending`, `scope_hold`, `ready_for_release` or `awaiting_merge`;
2. **drain died**: a lane in `drain_died`, or a `⚠` cell in the status line;
3. **stuck**: a lane in Loomwright's `trouble` set (`stalled`, `died`, `lost_to_reset`, `missing`,
   `blocked_launch`, `gone`, `escalated`, `failed`, `no_pr_stop`), with its reason;
4. **rate limit**: a lane parked in `rate_limit`;
5. **machine**: `memory_pressure` (new launches held), or `machine.mem_pressure` other than `ok`.

`abandoned` is not a warning: it is the owner's own decision.

Then one card per project: the Supervisor status line (verbatim), the run id and start, each wave
with its PR link and merged / open state, a wave not built yet, and per lane its state, item, PR
link and the seven steps (Pick, Plan, Build, Heal, Drain, Decide, Merge) as `✓` done,
`[Step state]` current, `✗` trouble. A finished run's lanes fold away. Last, one machine line:
load, CPUs, memory pressure, keep-awake and who holds it, and Loomwright's suggestion when the
hold does not last.

A run is *active* when some lane is not `removed`, `abandoned`, `merged` or `done`, a wave is
`open`, or a next wave is planned.

## Refresh

On open, then every `statusRefreshSeconds` (setting, default 60, at least 30) while the panel is
visible, and on **Refresh**. The worker answers repeat requests from a 10 s cache.

There is no Loomwright lifecycle event to listen to. The Orca adapter,
`scripts/adapters/orca/orca-mirror.sh`, has no caller in Loomwright 18.1.2, and it runs
`orca --workspace-status <s>`, which is not an Orca CLI form (Orca has
`orca worktree set --worktree <sel> --workspace-status <id>`). lw-dev confirmed both and filed
[loomwright#1001](https://github.com/vikashruhilgit/loomwright/issues/1001).

## Limits

These are gaps in what Loomwright reports today. They are filed as
[loomwright#1002](https://github.com/vikashruhilgit/loomwright/issues/1002). The panel shows what
exists and does not work around them:

- `lane-status --json` has no run-level status, so *active* is worked out from lane and wave states.
- Only the newest lane table per checkout is shown. There is no read-only way to list every active
  parent run.
- `--inbox` and `--resources` have no `--json` form, so the panel uses `lanes[].questions` and
  `machine{}` from `--json` instead.
- `status-line.sh` prints one line of text. The panel shows it verbatim and only lifts its `⚠`
  cells into warnings.

## Request

`runs.status {force?}` returns `RunsStatus` (typed in `src/runs-protocol.ts`). You can call it with
`orca plugin dev request . runs.status --data '{"force":true}'`.

## Tests

`src/fixtures/lane-status.ts` holds real `lane-status --json` captures from loomwright-studio
(scrubbed), plus Loomwright's own renderer-golden input for live lanes. The tests are
`src/loomwright.test.ts`, `src/runs-worker.test.ts` and `src/runs-panel.test.tsx`.
