# Daily usage budget

A share of the weekly Claude subscription limit per day. Once today's share is used, or the week
reaches its floor, **new unattended work** (bots, workers, `/automate` items, Launch Pad,
automations) stops starting; work already running finishes and pushes; everything starts again
after local midnight (or the week's reset). The owner's own typed prompts are never blocked.
The requirement, with the owner's decisions D1-D9, is
[docs/requirements/usage-budget.md](requirements/usage-budget.md).

What is built so far:

| Part | Status |
| --- | --- |
| The decision (`src/budget.ts`), history and estimates (`src/budget-history.ts`), the `budget` CLI, the settings | built (this doc) |
| The probe on the plugin worker's timer, the cache, the settings mirror, fail-open warnings | next PR |
| Enforcement (Claude Code `UserPromptSubmit` / `PreToolUse`, Orca `agent.launch.before` / `agent.prompt.before`) | later PR |
| The Work panel strip, start-what-fits plan lines in the panel, migration from `~/.local/share/usage-budget` | later PR |

Until the probe ships, nothing writes `usage-budget.json`, so every answer below is `unknown` /
`allow-stale` (fail open).

## Terms

| Term | Meaning |
| --- | --- |
| weekly utilization `u` | The subscription's `seven_day` window, 0..1, as the API reports it. |
| day baseline `d` | `u` at the start of the local day (the probe keeps it). |
| today's use | `u - d`, a share of the **weekly** limit (0.032 = 3.2% of weekly). |
| daily cap `c` | `budgetDailyPercent` / 100 (default 0.15). Today is over when `u - d ≥ c`. |
| weekly floor `f` | `budgetWeeklyFloorPercent` / 100 (default 0.95; 100 = off). The week is over when `u ≥ f`. |
| remaining today | `min(c - (u - d), f - u)`, never below 0. |

"Reached" uses a 1e-9 tolerance: `u - d` within 1e-9 of `c` counts as reached (the temporary
`usage-ok.sh` treats `(u - d + 1e-9) < c` as under); the same for `u` against `f`.

## The decision

`decide({ now, state, settings, kind, attended })` in `src/budget.ts` is pure and synchronous,
imports nothing from Node or Orca, and is compiled into `cli/lib` (and, with enforcement, into
`hooks/claim-guard/lib`). It never calls `claude` or the API: its only reading is the cache.

| Case | Verdict |
| --- | --- |
| `budgetEnabled` false | `allow`, no warning |
| no cache, unreadable cache, no store, no good reading yet, or the last good reading older than `budgetStaleMinutes` | `allow-stale`, `warning` set (fail open) |
| `u ≥ f` | unattended new work `pause`, `binding: weekly-floor`, `resumeAt` = the week's reset |
| `u - d ≥ c` | unattended new work `pause`, `binding: daily`, `resumeAt` = next local 00:00 |
| a credit cap set, a credit reading for today, and spend ≥ cap | unattended new work `pause`, `binding: credit` (no credit source exists yet: Later) |
| any of the three, attended | `warn` with the same reason (D3: the owner is never blocked) |
| any of the three, `kind: 'tool'` | `allow` (running steps finish) |
| `kind: 'status'` | what unattended new work would get (the panel and `budget status`) |

A reading whose `dayStart.date` is not today (in the configured zone) counts as a new day
(today = 0) until the probe re-baselines; one from before the week's `resetsAt` counts as a new
week. The weekly floor still applies.

All numbers in the decision (`today`, `cap`, `weekly`, `floor`, `remainingToday`,
`remainingWeek`) are fractions of the weekly limit; times (`resetsAt`, `resumeAt`) are epoch ms.

Midnight is computed in the configured IANA zone (`budgetTimezone`, empty = this Mac's zone) by
bisection on the local date, so DST days, including zones where DST skips 00:00, are right. An
unknown zone falls back to the Mac's with a warning; the decision never runs with an invalid zone.

## Settings

Global plugin settings (Orca → Settings → Plugins → Loomwright). The worker mirrors the effective
values into `<plugin store>/usage-budget-settings.json` for the hook and the CLI, which cannot
call Orca's settings API; a missing or unreadable mirror means the defaults, with a warning.

| Key | Type | Default | Bounds | Meaning |
| --- | --- | --- | --- | --- |
| `budgetEnabled` | boolean | `true` | | Off: always allow, no warning. |
| `budgetDailyPercent` | integer | `15` | 1..100 | Daily share of the weekly limit. |
| `budgetWeeklyFloorPercent` | integer | `95` | 50..100 | Pause unattended new work at this weekly utilization. 100 = off. |
| `budgetTimezone` | string | `""` | IANA name | Local midnight for the day boundary. Empty: the Mac's zone. |
| `budgetProbeMinutes` | integer | `15` | 5..60 | Probe interval. |
| `budgetStaleMinutes` | integer | `30` | 10..1440, ≥ 2 × probe | Older readings fail open. |
| `budgetCreditDailyUsd` | number | `0` | ≥ 0 | Daily credit cap across keys; 0 = no cap (Later: needs an admin key). |
| `budgetBotCreditDailyUsd` | number | `0` | ≥ 0 | Per-bot credit cap for credit bots; 0 = no cap (Later). |

Out-of-bounds values are clamped (`budgetSettingsFrom`) and the clamp is reported. Keys never go
in settings, the cache or logs.

## Files in the plugin store

All three sit beside `storage.json` in the folder `src/store-path.ts` resolves. Agents may read
them; writes are refused by the settings guard, which covers the whole store folder
([GUARD.md](GUARD.md#settings-files-rule-3)).

| File | Written by | Format |
| --- | --- | --- |
| `usage-budget.json` | the plugin worker's probe | `v: 1`, below |
| `usage-budget-settings.json` | the plugin worker | `{ v: 1, writtenAt, settings, problems }` |
| `usage-history.jsonl` | the plugin worker, `budget record`, `budget plan` | one JSON object per line, append-only |

`usage-budget.json` v1:

```json
{
  "v": 1,
  "probedAt": "2026-11-30T16:30:00Z",
  "ok": true,
  "utilization": 0.81,
  "resetsAt": "2026-12-07T17:00:00Z",
  "window": "seven_day",
  "dayStart": { "date": "2026-11-30", "timezone": "Asia/Kolkata", "utilization": 0.76, "at": "2026-11-29T18:30:12Z", "why": "new local day" },
  "lastGoodAt": "2026-11-30T16:30:00Z",
  "error": null,
  "credit": null,
  "readings": [{ "at": "2026-11-30T16:15:00Z", "u": 0.80 }, { "at": "2026-11-30T16:30:00Z", "u": 0.81 }]
}
```

`readings` (recent good readings, oldest first) is what `budget record` uses to read how much of
the weekly limit was used over a unit's span.

## The `budget` CLI (v1 contract)

```sh
node <checkout>/cli/lib/cli/src/budget.js <command> [flags]
```

Loomwright finds `<checkout>` exactly as it does for `claim-step.js` (its
`LOOMWRIGHT_ORCA_CHECKOUT`, else the checkout the claim-guard entry in `~/.claude/settings.json`
runs from); with neither there is no CLI, which a planner treats as `unknown`. One JSON object on stdout; human text only on stderr. The CLI reads
the cache, the settings mirror and the history; it never probes, never calls `claude` or the API,
spawns nothing (a test follows its compiled `require` graph), and writes nothing except
`record` / `plan` (one line each to the history). `LOOMWRIGHT_GUARD_STORE` points it at another
store (tests, the owner).

**Exit codes, every command:** `0` fits / allow / success · `10` does-not-fit / paused · `20`
unknown (stale or missing reading, disabled, no estimate) · `2` bad input (caller misuse: a usage
line on stderr, nothing on stdout, nothing written). Any other code is a crash; a planner treats it
as `unknown`. Not `1`, which node uses for an uncaught error.

A breaking change to any shape below bumps `v`.

### `budget fit --estimate <pct|auto> [--kind <k> --size <S|M|L>] [--repo o/r] [--count <n>]`

`--estimate` is a share of the **weekly** limit in percent (0.6 = 0.6%), `0` to ask "may I start
anything?", or `auto` to use `budget estimate` for `--kind` / `--size` (both required then).
`--count` defaults to 1.

```json
{"v":1,"verdict":"does-not-fit","estimatePct":1,"count":5,"fitCount":3,
 "remainingTodayPct":3,"remainingWeekPct":15,"binding":"daily",
 "resumeAt":"2026-11-30T18:30:00.000Z","readingAgeMin":6,"stale":false,"confidence":null,
 "reason":"3 of 5 × 1% fit in 3% left today"}
```

- `fits` (exit 0) when `estimate × count ≤ min(remaining today, remaining week)`.
- `does-not-fit` (exit 10) when even `count` do not fit, or the budget is already paused
  (`fitCount: 0`, the pause's `binding` and `resumeAt`). `fitCount` = `floor(room / estimate)`,
  capped at `count`. `binding` says what runs out first: `daily` or `weekly-floor`.
- `unknown` (exit 20) when the reading is stale or missing, `auto` has no history, or the budget
  is disabled; `reason` says which. Recommended planner policy: start at most one unit, then ask
  again.
- `confidence` is the estimate's (for `auto`), else null.

### `budget estimate --kind <k> --size <S|M|L> [--repo o/r]`

```json
{"v":1,"kind":"automate-item","size":"M","repo":null,"basis":"last 30 days, all repos",
 "estimatePct":0.6,"p50Pct":0.6,"p90Pct":1.4,"samples":12,"confidence":"medium"}
```

History lines of that kind and size from the last 30 days, this repo's own first when it has at
least 5. Nearest-rank percentiles. `estimatePct` is p90 when `confidence` is `low`, else p50,
rounded up to 0.1. `confidence`: `none` (0 samples, `estimatePct` null), `low` (1-4 samples, or
most samples `low`), `medium` (5-19), `high` (≥ 20, mostly `high`/`medium`). Exit 0, even for
`none`. Needs no fresh reading.

### `budget status`

The decision for `kind: 'status'` (fields as in [The decision](#the-decision)) plus `v`,
`probedAt` and `error`. Exit 0 allow, 10 paused, 20 unknown (stale, missing, disabled).

### `budget record --kind <k> --ok true|false [--repo o/r] [--run <id>] [--session <id>]... [--files <n>] [--phases <n>] [--started <iso>] [--ended <iso>]`

Writes one finished unit. Kinds: `automate-item`, `worker`, `drain-round`, `launch-pad`.
Loomwright records only its own top-level units (`automate-item`, `launch-pad`, `drain-round`);
Orca orchestration workers are recorded by the plugin (`worker`). `--session` (repeatable, or
several ids after one flag) takes top-level Claude Code session ids, the transcript basenames
under `~/.claude/projects/<slug>/`; each session's `<id>/subagents/*.jsonl` are included.
`--started` / `--ended` default to the first / last transcript timestamp.

```json
{"v":1,"at":"…","kind":"automate-item","repo":"o/r","runId":"…",
 "size":{"files":7,"phases":3,"bucket":"M"},"startedAt":"…","endedAt":"…","ok":true,
 "tokens":{"input":…,"output":…,"cacheRead":…,"cacheWrite":…,"byModel":{"claude-opus-…":{…}}},
 "costWeight":1.84,"pct":0.6,"confidence":"medium","overlap":1,"sessions":["<id>"]}
```

Size buckets: `S` ≤ 3 files, `M` 4-10, `L` > 10.

**Attribution, honestly.** The weekly utilization moves in coarse steps and only every probe, and
several units often run at once, so a unit's own share cannot be read directly. Instead:

1. `costWeight` = the unit's transcript tokens priced with a notional price table (per model
   family and token type, counted once per message id). It is a share key, not a bill.
2. `W` = the priced tokens of **every** Claude Code session on this machine over the unit's span
   (the owner's chats included), from transcripts modified since it started.
3. `Δu` = weekly utilization used over the span, from the probe's `readings`.
4. `pct = costWeight / W × Δu` (in percent).
5. `confidence`: `high` when it ran alone and everything was read; `medium` when other recorded
   units overlapped it (`overlap` = the most at once); `low` when a transcript was missing, the
   span had no bracketing readings or a stale stretch, or a reset fell inside it (then `pct` may be
   null). The line is written either way.

This assumes the weekly limit counts priced tokens proportionally, which Anthropic does not
document: it is why every estimate carries a confidence.

### `budget plan --run <id> --queued <item>... --reason <text>`

A planner says what it queued: `{"v":1,"event":"plan","at":"…","runId":"…","queued":["…"],"reason":"…"}`.

## Planning within the budget (S11)

The rule every planner follows (Loomwright's `/automate` batch sizing is lw-dev's to build):

1. Before a batch, ask `budget fit --estimate auto --kind <k> --size <s> --count <n>` for the
   items in priority order (or one `fit` per item with its own estimate).
2. Start the first `fitCount` items in priority order; queue the rest with reason
   `budget: <binding>, resumes <resumeAt>`, and say so with `budget plan`.
3. A unit already started is a running step and is never cut off by an estimate: its phase and
   wave spawns carry the run's `LOOMWRIGHT_RUN_ID` and are not new work. If real use overshoots,
   the gate stops the next start, not the running one.
4. Queued items start after `resumeAt`, still in priority order, after a fresh `fit`.
5. Exit 2 is the caller's bug: log it loudly and treat that boundary as `unknown`.
