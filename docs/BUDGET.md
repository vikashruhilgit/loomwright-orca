# Daily usage budget

A share of the weekly Claude subscription limit per day. Once today's share is used, or the week
reaches its floor, **new unattended work** (bots, workers, `/automate` items, Launch Pad,
automations) stops starting; work already running finishes and pushes; everything starts again
when the next budget day starts (or at the week's reset). The owner's own typed prompts are never
blocked. The requirement, with the owner's decisions D1-D13, is
[docs/requirements/usage-budget.md](requirements/usage-budget.md).

What is built so far:

| Part | Status |
| --- | --- |
| The decision (`src/budget.ts`), history and estimates (`src/budget-history.ts`), the `budget` CLI, the settings | built (this doc) |
| Budget days at the weekly reset's time (D10), flat and adaptive caps (D11), the suggested credit cap (D12) | built (this doc) |
| The probe on the plugin worker's timer, the cache, the settings mirror, `budget.status`, fail-open warnings | built (this doc) |
| Enforcement (Claude Code `UserPromptSubmit` / `PreToolUse`, Orca `agent.launch.before` / `agent.prompt.before` / `agent.tool.before`), `worker` history lines | built (this doc); the prompt gate needs `install.sh` re-run by the owner |
| The Work panel strip, start-what-fits plan lines in `budget.status`, migration from `~/.local/share/usage-budget` | built (this doc) |
| Billing source per bot (D13): the sanctioned bot-home writer, helper test and auto-revert, the panel rows | built ([below](#billing-source-per-bot-d13); S13) |
| The enforced credit cap for bots on the key (S13, Q2-Q4): the transcript estimate, the prompt gate, the panel's spend | built ([below](#the-credit-cap)) |
| The bill from an admin key (S6) | not built: only if an admin key appears (Q5) |

Enforcement reads the cache only: no gate calls `claude` or the API, and no gate stops work that
is already running.

## Terms

| Term | Meaning |
| --- | --- |
| weekly utilization `u` | The subscription's `seven_day` window, 0..1, as the API reports it. |
| budget day | 24 h, counted back from the week's `resetsAt` in whole days: each starts at the reset's time of day (22:30 IST for a 22:30 IST reset) and the last ends exactly at the reset (D10). Only when `resetsAt` is unknown: local midnight in `budgetTimezone`, with a warning. |
| day baseline `d` | `u` at the start of the budget day (the probe keeps it). |
| today's use | `u - d`, a share of the **weekly** limit (0.032 = 3.2% of weekly). |
| flat cap | `budgetDailyPercent` / 100 (default 0.15). |
| adaptive cap | `(1 - d) / budget days left in the week, today included` (D11): unused budget carries forward, and the week cannot run dry before the reset. Unknown (`null`) without `resetsAt`. |
| daily cap `c` | The one `budgetCapMode` picks (`flat` by default; the panel recommends `adaptive`). Today is over when `u - d ≥ c`. |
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
| `u - d ≥ c` | unattended new work `pause`, `binding: daily`, `resumeAt` = the end of today's budget day |
| credit spend | never decides here: the credit cap gates only bots on the API key, in the prompt hook ([The credit cap](#the-credit-cap)); a credit session does not use the weekly limit, and workers, subscription bots and runs are not paused by it |
| any of the three, attended | `warn` with the same reason (D3: the owner is never blocked) |
| any of the three, `kind: 'tool'` | `allow` (running steps finish) |
| `kind: 'status'` | what unattended new work would get (the panel and `budget status`) |

A reading whose baseline (`dayStart.at`) is from before today's budget day began counts as a new
day (today = 0) until the probe re-baselines; one from before the week's `resetsAt` counts as a new
week (`u` and `d` 0). The weekly floor still applies.

The decision also carries both caps and which enforces (`capMode`, `capFlat`, `capAdaptive`, and
`cap` = the enforcing one), today's budget day (`day: {start, end, daysLeft, basis}`, `basis`
`reset` or `midnight`) and the suggested daily credit cap (`creditSuggestion: {usdPerDay, basis,
note}`, D12: `budgetCreditMonthlyLimitUsd` ÷ the days in this month, the billing period taken as
the calendar month, else $5/day "suggested, set your limit"). With bots on the API key it is the
enforced credit cap when `budgetCreditDailyUsd` is unset (Q2; [The credit cap](#the-credit-cap)).

All numbers in the decision (`today`, `cap`, `capFlat`, `capAdaptive`, `weekly`, `floor`,
`remainingToday`, `remainingWeek`) are fractions of the weekly limit; times (`resetsAt`,
`resumeAt`, `day.start`, `day.end`) are epoch ms.

Budget days are exact 24 h steps back from the reset, so a DST change inside the week does not move
them. `budgetTimezone` (empty = this Mac's zone) sets how times are shown and, only without a
reset time, local midnight, computed by bisection on the local date (DST-proof, including zones
where DST skips 00:00). An unknown zone falls back to the Mac's with a warning; the decision never
runs with an invalid zone.

## The probe

The plugin worker reads the weekly utilization on its own timer (D7), every `budgetProbeMinutes`
(default 15), and once at start when the cache has no reading younger than that. The probe never
runs from a hook, a prompt, a request or the CLI; a test checks no other module calls it.

- **The call:** `claude -p 'Reply with the single word: ok' --model haiku --output-format
  stream-json --verbose --max-turns 1 --no-session-persistence`, 90 s timeout, from the temp
  folder, `claude` found on PATH then `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`,
  `/usr/local/bin`. It runs **attended**: `LOOMWRIGHT_UNATTENDED` is removed from its environment
  and `LOOMWRIGHT_BUDGET=off` is set, so the budget can never pause its own probe. Like every CLI
  the plugin host starts (`gh`, `git`, `orca`, Loomwright's scripts; `src/child-env.ts`), it gets
  `USER` and `LOGNAME` set to the login name when missing, and not the host's own
  `ELECTRON_RUN_AS_NODE` / `NODE_CHANNEL_*`. Orca's plugin host has no `USER`, and Claude Code
  reads its macOS Keychain login under it: without it the call exits 1 with the result
  "Not logged in · Please run /login" (verified 2026-11-30; `LOGNAME` alone does not help).
- **The reading:** the last `rate_limit_event`'s `seven_day` window, from
  `rate_limit_info.unifiedWindows.seven_day` or a `rate_limit_info` with `rateLimitType:
  "seven_day"`, whichever has a `utilization` (the unified one first). After the weekly reset only
  `unifiedWindows.seven_day` carries it; the top-level `rate_limit_info` has none
  (`probe-live-2026-11-30-post-reset-unified-only.jsonl`, 0.01). `resetsAt` comes as epoch seconds. The result line's
  `total_cost_usd` adds to `probeCost` (per local date, with a count), about $0.007 a probe, so
  ~96 × $0.007 ≈ $0.67 notional a day at 15 min.
- **No window (D1):** an event without `seven_day` utilization sets
  `error: "no seven_day utilization (below warning threshold?)"`. The last reading is kept and,
  once stale, every gate fails open with that warning.
- **Baseline rules:** (1) no previous baseline: the current `u`; (2) a probe after the previous
  `resetsAt`: 0, a new week; (3) a new budget day (the baseline was taken before today's budget day
  began, D10): the current `u`; with no `resetsAt`, a new local date instead, and a changed zone
  keeps the baseline until midnight in the new zone; (4) `u` below the baseline (an early reset): 0.
- **Failures:** a call that fails, times out or has no window keeps the last good reading, sets
  `ok: false` and `error`, and does not move `lastGoodAt`, so repeated failures turn stale and
  fail open. The timer keeps running.
- **Writes:** `usage-budget.json` is read and rewritten under `<store>/usage-budget.lock`
  (created exclusively; a lock older than two timeouts is taken over), and written atomically
  (a temp file in the same folder, then rename). Two workers on one store (an installed and a
  dev load) cannot interleave: the second skips its probe.
- **Readings:** the last 48 h of good readings stay in the cache (`readings`) for attribution.

`budget.status` (a worker request, read-only) answers the decision for `kind: 'status'` from the
cache and Orca's **live** settings (a changed cap applies at once, no probe needed), with
`probedAt`, `error`, `probeCost`, the worker's last probe attempt, a store error when the store is
ambiguous or absent, and the warnings (fail-open first, then settings clamps and a mirror that
could not be written). It never probes.

**Verified live (2026-11-30 16:37Z):** one probe with the call above returned
`seven_day` utilization 0.83, `resetsAt` 1796058000 (17:00Z), cost $0.0068; the event (ids
removed) is `src/fixtures/budget/probe-live-2026-11-30-above.jsonl`. **D1:** after that reset
(17:11Z) the window was still reported, below the 75% threshold, as
`unifiedWindows.seven_day.utilization: 0` (`probe-live-2026-11-30-after-reset.jsonl`).

A failed call is logged with its exit code or signal and the stream's error `result` line, read
whatever the exit status (or the last stderr / stdout line), and the probe's stdin is closed (an
open stdin makes `claude -p` wait for it). A missing login ("Not logged in", "Invalid API key", an
expired OAuth token) is reported as `auth error: … (hint: …)`. On 2026-11-30 the installed plugin's
probes in Orca failed with only "Command failed: <command>"; the cause was the missing `USER` above
(`probe-live-2026-11-30-not-logged-in.jsonl`).

## Enforcement

Only **new unattended work** is ever refused, and only while the decision says `pause` (the daily
cap or the weekly floor). The owner's own prompts are never blocked (D3); running steps finish (D4).

**Who is unattended.** A session whose start environment has `LOOMWRIGHT_UNATTENDED=<kind>`
(`bot`, `worker`, `automate`, `launch-pad`, `automation`; another value counts as `other`). Until
Orca sets the marker itself, a structured session Orca's orchestration spawned also counts as a
`worker`: `ORCA_STRUCTURED_SESSION=1` with `ORCA_TERMINAL_HANDLE=structworker_<id>` (verified on
Orca 1.4.277 from a dispatched structured worker's own environment; Orca's code tests the same
prefix; the owner's Orca chat does not carry it). Everything else is the owner's.

| Who sets the marker | How |
| --- | --- |
| Loomwright (`/automate` items, Launch Pad, `/supervisor`, `/review-pr` runners) | Sets `LOOMWRIGHT_UNATTENDED=<automate\|launch-pad\|worker>` on every session it spawns, and `LOOMWRIGHT_RUN_ID=<run>` at PICK (lw-dev's side). |
| Orca bots | The owner adds `"LOOMWRIGHT_UNATTENDED": "bot"` to each bot's `~/.orca/bots/<bot>/.claude/settings.local.json` `env`, from a plain terminal (the settings guard refuses agents). |
| Orca structured workers | Recognised by their `structworker_` handle (above). |
| Orca terminal launches | Recognised by their launch prompt (below); a launcher may also pass the marker in the launch env. |

**The gates:**

| Gate | Refuses | Allows |
| --- | --- | --- |
| Claude Code `UserPromptSubmit` (`budget-prompt.js`, every Claude Code session: bots, structured workers, plain `claude`, `claude -p`) | over the cap: **every** prompt to a `bot` session (each wake is new work); the **first** prompt of any other unattended session, unless it started with `LOOMWRIGHT_RUN_ID` (a phase of a picked item). Output: `{"decision":"block","reason":…}` | a later prompt to a worker or run (a reply, a heal round); the owner's prompts, with **one** `systemMessage` warning per session naming the numbers; no fresh reading: allowed, one warning per session |
| Claude Code `PreToolUse` (the claim guard's `main.js`) and the plugin's `agent.tool.before` | over the cap, from an unattended session: a command that starts new work: `claude -p` / `--print` / `--agent`, `orca orchestration worker-start`, `orca automations run`, Loomwright's entry scripts (`automate-lanes.sh`, `automate-wave.sh`, `launch-pad-phase.sh`, `supervisor-next-step.sh`, `dispatch-pr-review.sh`, `dispatch-pr-postmortem.sh`), through `X=… cmd`, `env`, wrappers, `bash -c` and `$(…)` | every other tool call (`git push`, `gh pr create`, tests…); a spawn whose `LOOMWRIGHT_RUN_ID` (prefix or inherited) equals the session's own (lw-dev Q1) |
| Orca `agent.launch.before` | over the cap: a terminal launch whose env carries the marker | every other launch |
| Orca `agent.prompt.before` | over the cap: an orchestration **dispatch** (Orca's worker preamble), and a launch prompt equal to an enabled automation's prompt (`automation.list`) | a reply into a running worker, an issue or task prompt the owner started, `orca terminal send` text |

`LOOMWRIGHT_BUDGET=off` in a session's start environment turns every gate off for that session
(the owner's kill switch); `budgetEnabled = false` turns them all off. The settings guard refuses
an agent line that sets `LOOMWRIGHT_BUDGET`, or unsets, empties or un-exports
`LOOMWRIGHT_UNATTENDED` ([GUARD.md](GUARD.md#settings-files-rule-3)).

**What it costs.** The prompt hook reads two small files (the cache, the settings mirror) and a
per-session note in the temp folder (`<tmp>/loomwright-budget/<session>.json`: prompts seen,
warnings shown); the `PreToolUse` check is pure text unless the command starts work. Neither loads
`child_process`, `http` or `net` (a test follows their compiled `require` graphs). Any error lets
the prompt or command through: the budget fails open.

**Why prompts, not launches, for Orca terminals.** `agent.launch.before` carries no launch source
(its event is `agent, workspaceId, workspaceKind, terminalId, command, env`, verified against
Orca's host typings), and Orca sets no env marking an automation or orchestration launch (none in
its bundle), so a launch cannot be told from the owner's own new tab. The launch prompt can: Orca
never hooks a prompt a person submits, so a hooked dispatch or automation prompt is unattended. It
is refused there, and the agent Orca started idles without work. The plugin needs `automation:read`
(automation prompts) and `agent:read` (the status events for `worker` lines), so Orca asks the
owner to approve the plugin again.

**`worker` history lines (S9).** When a terminal the budget saw a worker dispatch for reaches
`done`, the plugin records one `worker` line from its Claude session (`budget record --kind worker
--session <id> --ok true`, the same code as the CLI). Structured workers are not seen by plugin
hooks (issue #3), so their lines are not written yet.

**Install (owner, from a plain terminal).** The `UserPromptSubmit` entry goes in
`~/.claude/settings.json` with the claim guard's `install.sh`, which now adds both entries (and
`uninstall.sh` removes both):

```sh
hooks/claim-guard/install.sh --dry-run    # shows both entries; changes nothing
hooks/claim-guard/install.sh
```

The added entry is `{"hooks": [{"type": "command", "command": "'<node>'
'<checkout>/hooks/claim-guard/lib/hooks/claim-guard/src/budget-prompt.js' # loomwright-budget-prompt",
"timeout": 10}]}` under `hooks.UserPromptSubmit`, after any prompt hooks already there.

**Verified live (2026-11-30, Claude Code 2.1.332).** (1) A `UserPromptSubmit` command hook printing
`{"decision":"block","reason":…}` in a real `claude -p --settings <temp file>` session gave
`prompt_submit_outcome: blocked_by_hook`, 0 turns, $0: the shape blocks. (2) The compiled
`budget-prompt.js`, installed the same way, in a real `LOOMWRIGHT_UNATTENDED=bot` session read the
installed plugin's live cache (weekly 83%, under the cap) and let the prompt run. The real
`~/.claude/settings.json` was unchanged (sha256 before and after). A live over-the-cap block needs
a store override (`LOOMWRIGHT_GUARD_STORE`), which only the owner may set: the steps are in the
report; the unit tests run the compiled hooks over a temp store.

**Limits.**
- A session that changes its own environment inside a Bash call does not change what the hooks
  read (they read the session's start environment).
- `env -i … claude -p` starts a session without the marker; it is refused over the cap like any
  work start, but under the cap the new session counts as the owner's.
- A structured Orca chat that is not the owner's (a bot) is gated only with the marker in its
  settings; the panel's check for that comes with the Work panel strip.
- Work-start detection reads the command text: a script that spawns `claude` itself is only caught
  when it is one of Loomwright's listed entry scripts.

## The Work panel

A budget strip sits at the top of the Work panel, from `budget.status`:

```
Today 3.2% of weekly (cap 15% flat · adaptive 3.3%, flat enforces) · weekly 80% (floor 95%) · budget day 1 of 7, next starts 22:30 · week resets Sun 06 Dec 22:30 · read 6 min ago (Asia/Kolkata)
Recommended: the adaptive cap (Settings → Loomwright → Daily cap mode) …     ← while flat enforces (D11)
Credit cap: suggested $5.00/day (suggested, set your limit); not enforced until set.   ← D12
Usage probe: 9 today, $0.06 notional.
```

Warnings come first, above the Work panel's own:

- over the cap: *Daily budget reached: new unattended work paused until 22:30 Asia/Kolkata (today
  15.2% of weekly, cap 15%). Your own prompts still run.*
- the weekly floor: *Weekly usage at 96%: new unattended work paused until the week resets (Sun 06
  Dec 22:30).*
- stale, no reading, a probe error, an ambiguous store: the decision's warning, ending *the budget
  is not being enforced*;
- disabled: *Daily budget off.* (a plain line).

Setup notes follow: *Budget prompt gate not installed* (the `UserPromptSubmit` entry is missing
from `~/.claude/settings.json`), *Budget does not gate bot X yet* (its `.claude/settings.local.json`
`env` lacks `LOOMWRIGHT_UNATTENDED`; only the env names are read), the temporary scripts still in
use with their removal command, a double-probe warning, and the plan lines planners wrote today
(`budget plan`, read back from the history: *Queued by run R: items (reason)*).

The strip is read-only: it writes no storage, settings or secrets. Its one action is the owner's
answer to the import offer below.

## Migration from the temporary scripts (S8)

On start and on every `budget.status`, the worker reads (never writes) `~/.local/share/usage-budget/
config` (`DAILY_CAP`) and `state.json`. When the cap differs from `budgetDailyPercent` (or there is a
current baseline and no reading of our own), the strip offers *Import cap 20% and today's baseline
0.76 from the temporary scripts?* **Import** (`budget.import {accept: true}`) sets
`budgetDailyPercent` and, only when the temporary baseline was taken inside today's budget day,
seeds `dayStart` in the cache (under the lock). **Not now** changes nothing. The folder's files are
byte-for-byte unchanged either way (tested on a fixture copy).

**Removal plan** (the owner or Tony, from a plain terminal):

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

## `orca plugin check` and the real store

`orca plugin check` mounts the plugin's real `activate()` on a mock host in the author's own Node
process. Until PR 4 the budget's worker then resolved the machine's **installed** plugin store,
wrote its settings mirror there and spent a probe (it happened on 2026-11-30 at 16:38Z). Now, when
`ORCA_PLUGIN_CHECK_PANELS` is set, the budget gets no store, no probe and no timer
(`isPluginHarness`); a test mounts the real worker that way over a temp installed store and checks
nothing is written there.

## Settings

Global plugin settings (Orca → Settings → Plugins → Loomwright). The worker mirrors the effective
values into `<plugin store>/usage-budget-settings.json` on start and on every settings change, for
the hook and the CLI, which cannot call Orca's settings API; a missing or unreadable mirror means
the defaults, with a warning. The mirror is written atomically and re-validated when read.

| Key | Type | Default | Bounds | Meaning |
| --- | --- | --- | --- | --- |
| `budgetEnabled` | boolean | `true` | | Off: always allow, no warning. |
| `budgetCapMode` | string | `"flat"` | `flat` \| `adaptive` | Which daily cap enforces (D11). Both are always shown. |
| `budgetDailyPercent` | integer | `15` | 1..100 | The flat cap: each budget day's share of the weekly limit. |
| `budgetWeeklyFloorPercent` | integer | `95` | 50..100 | Pause unattended new work at this weekly utilization. 100 = off. |
| `budgetTimezone` | string | `""` | IANA name | How times are shown; the day boundary only when the week's reset is unknown (D10). Empty: the Mac's zone. |
| `budgetProbeMinutes` | integer | `15` | 5..60 | Probe interval. |
| `budgetStaleMinutes` | integer | `30` | 10..1440, ≥ 2 × probe | Older readings fail open. |
| `budgetCreditDailyUsd` | number | `0` | ≥ 0 | Total daily credit cap for bots on the API key, enforced from their transcripts ([The credit cap](#the-credit-cap)); 0 = the suggested cap applies: `budgetCreditMonthlyLimitUsd` ÷ days in the month, else $5/day. |
| `budgetCreditMonthlyLimitUsd` | number | `0` | ≥ 0 | Your monthly credit limit, for the suggested daily cap; 0 = unknown ($5/day suggested). |
| `budgetBotCreditDailyUsd` | number | `0` | ≥ 0 | Daily credit cap for each bot on the API key, enforced like the total cap; 0 = no per-bot cap (only the total). |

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
 "resumeAt":"2026-11-30T17:00:00.000Z","readingAgeMin":6,"stale":false,"confidence":null,
 "reason":"3 of 5 × 1% fit in 3% left today"}
```

- `fits` (exit 0) when `estimate × count ≤ min(remaining today, remaining week)`.
- The room is `min(cap - today, floor - u)` with the enforcing cap (`budgetCapMode`); the daily
  room comes back at the end of the budget day (`resumeAt`), the week's at its reset.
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

## Billing source per bot (D13)

Requirement: S13 in [usage-budget.md](requirements/usage-budget.md#s13-billing-source-per-bot-applied-and-capped-next-d13),
with the owner's answers Q1-Q8 and the safe-by-default addition. Code: `src/billing.ts` (pure rules),
`src/billing-worker.ts` (the writer), `src/billing-node.ts` (Keychain check, helper test),
`src/billing-view.ts` (the panel).

- **Who pays.** A session's folder decides (Q7): a bot home `~/.orca/bots/<bot>` (its chats and
  automations, verified Q8) runs on the API key; everything else (workers, project workspaces, the
  owner's own sessions, a bot working in a project workspace) on the subscription. Settings:
  `billingBotChat` (`api-key` by default, or `subscription`) and `billingBotsOnSubscription` (bot
  folder names that stay on the subscription; unknown names are reported), `billingKeychainService`
  and `billingKeychainAccount` (the login-keychain item with the key; by default the existing
  `loomwright-studio-api-key` / `api-key` entry, owner decision 2026-12-02).
- **A bot's source**, in order: `subscription (no key)` while the Keychain has no such item
  (checked with `security find-generic-password -s <service> -a <account>`, no `-w`: attributes
  only, no dialog); `subscription (override)` when listed; `subscription` when `billingBotChat` says so;
  else `api-key`, but **only once the helper test passed** (`subscription (helper not tested yet)` /
  `(helper test failed)` otherwise).
- **The helper test** (owner addition: safe by default; unattended, failing closed). The worker
  runs the helper's exact argv, `/usr/bin/security find-generic-password -s <service> -a <account>
  -w`, directly (no shell, so the kill reaches `security`) with a **5 s hard timeout** (SIGKILL;
  macOS has no `timeout(1)`), checks that it printed an API key's shape (`sk-ant-<kind>[NN]-<rest>`:
  kind 2-16 lowercase letters, optional two-digit version, rest at least 20 of `[A-Za-z0-9_-]`, at
  most 512 characters; any kind, `api03` or `usr` alike, except an admin key `sk-ant-admin…`), then
  makes one authenticated `GET https://api.anthropic.com/v1/models?limit=1` (`x-api-key`,
  `anthropic-version: 2023-06-01`, 8 s timeout; no tokens, no charge), which is authoritative.
  `passed` (2xx) switches bots. `failed`: a **timeout** (the item was made by
  another app, so macOS shows an *allow* dialog nobody answers), a non-zero exit, empty output, a
  malformed key, HTTP 401/403 (*the key was refused by the API*), or the API unreachable, timed
  out or answering another status (marked `retry`: tested again at the next reconcile, 5 min, not
  after 15); it switches none and **moves every switched bot back**
  (auto-revert), is logged in `billing-writes.jsonl` (`event: helper-test`, once per distinct
  failure, even when nothing is written), and for a timeout or a denied read the panel says
  *Keychain access needs Always Allow once* with the command to run once from a plain Terminal.
  (An older state file's `inconclusive` still keeps bots already switched; the test no longer
  produces it.) It runs
  when the key appears, then at most every 15 min while some bot would be on the key; never without
  a Keychain item. The key exists only in that test's local variable: it is never returned, logged,
  written or shown, and every text the worker shows or logs is also scrubbed of `sk-ant-…`.
- **The write** (the one sanctioned path; [GUARD.md](GUARD.md#settings-files-rule-3) still refuses
  agents). For each folder in `~/.orca/bots` with a `bot.json`, its `.claude/settings.local.json`
  gets: `"apiKeyHelper": "/usr/bin/security find-generic-password -s <service> -a <account> -w"` for
  a credit bot (when no helper is there, or the plugin's own for another item); that exact value removed for a subscription bot (a
  different helper is never set over or removed, only reported); and `env.LOOMWRIGHT_UNATTENDED =
  "bot"` for **every** bot when the name is absent (Q1: so the subscription prompt gate reaches
  bots; another value is left alone and reported). Every other key keeps its value. Unparseable
  JSON, or a top level or `env` that is not an object, is left untouched and reported. Writes are
  atomic (temp + rename) and only when the content changes. Never the user's Claude settings or a
  workspace's.
- **When.** On the worker's start, on any settings change, and every 5 min (which notices the
  Keychain item appearing, which forces a helper test, or going, which moves every bot back). No
  request handler, CLI command or argument runs it: `billing.status` only reads (tests pin both).
  Not under `orca plugin check`.
- **Log and backups** in the store (agents refused): `billing-writes.jsonl`, one line per write
  `{v, at, bot, action: set|remove|marker, actions, beforeSha256, afterSha256, reason, backup}`
  (`reason` says why: the setting, no Keychain item, the override, or `auto-revert: helper test
  failed (…)`); `billing-backups/<bot>.<sha16>.settings.local.json`, the file before the write;
  `billing-state.json`, the last reconcile (each bot's source, helper and warnings, the last helper
  test, recent auto-reverts).
- **What Claude Code does with it.** The helper wins over the subscription login but loses to an
  `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` anywhere in the session's env: the panel warns for
  one in a bot's settings `env`, in Orca's own environment, or in the user's Claude settings `env`
  (names only). Claude Code re-runs the helper every 5 min (the 2.1.333 default) and on a 401; a
  failing helper fails the bot's requests with no fallback, which is why a failed test reverts.
- **Panel.** The Work panel, under the budget strip: an alert for each auto-revert in the last 24 h
  and each warning, and a collapsible *Billing per bot: N of M on the API key* with one row per bot
  (its source label and helper). With no key, the owner step below as a note.
- **Owner step.** The default item already exists (`loomwright-studio-api-key`, account `api-key`,
  login keychain). It was made by another app, so its access list may not include
  `/usr/bin/security`: if the panel says *Keychain access needs Always Allow once*, run
  `/usr/bin/security find-generic-password -s loomwright-studio-api-key -a api-key -w >/dev/null`
  once from a plain Terminal and click **Always Allow**; the next reconcile (within 5 min, or a
  settings change) re-tests. Another item is chosen in Settings. Deleting the item moves every bot
  back to the subscription within 5 min.
- **Credit cap.** [Below](#the-credit-cap).
- **Proof after merge (live check).** A bot-home session's init event shows `apiKeySource:
  "apiKeyHelper"`; a worker's shows `"none"`.

### The credit cap

Code: `src/billing-credit.ts` (pure: prices, the estimate, the cap, the gate, who typed a prompt),
`estimateCredit` in `src/billing-worker.ts`, `creditBotGate` in
`hooks/claim-guard/src/budget-prompt-core.ts`.

- **The estimate** (`source: "token-estimate"`; no admin key, Q5). For each bot that was on the key
  at some time today (its `set` and `remove` lines in `billing-writes.jsonl` give the spans), the
  worker reads `~/.claude/projects/<slug of the bot home>/*.jsonl` and each session's
  `subagents/*.jsonl` (files modified since the first span began; a file is reparsed only when its
  mtime changes), takes each assistant message's `usage` once per message id (the last line wins:
  it carries the final output count), keeps messages timestamped inside a span, and prices them:

  | Model (USD per million tokens) | Input | Output | Cache read | Note |
  | --- | --- | --- | --- | --- |
  | Fable / Mythos 5.2 | 8 | 40 | 0.20 | |
  | Fable / Mythos 5, 5.1 | 10 | 50 | 1.00 | |
  | Opus 5.5 | 4 | 20 | 0.20 | |
  | other Opus | 5 | 25 | 0.50 | |
  | Sonnet 5.5 | 2 | 10 | 0.10 | |
  | Sonnet 5 | 2 | 10 | 0.20 | |
  | other Sonnet | 3 | 15 | 0.30 | |
  | Haiku 5.5 | 0.10 | 0.50 | 0.01 | over 100K prompt tokens: 0.50 / 2.50 |
  | other Haiku | 1 | 5 | 0.10 | |
  | unknown | 10 | 50 | 1.00 | the top price, so the cap errs safe |

  Cache writes cost 1.25 × input (5 min) or 2 × input (1 h, from `usage.cache_creation`); fast mode
  doubles. The day is the local date in `budgetTimezone` (credit is billed by calendar day). It runs
  after every reconcile and every 60 s while a bot is (or was today) on the key, into
  `billing-state.json` `credit: {date, at, timezone, totalUsd, perBot: {<bot>: {usd, since, files}},
  source, errors}`.
- **The cap** is one total across credit bots (Q3): `budgetCreditDailyUsd` when set, else D12's
  suggestion, which enforces (Q2: $5/day, or `budgetCreditMonthlyLimitUsd` ÷ the days in the
  month). `budgetBotCreditDailyUsd`, when set, also pauses one bot on its own.
- **The gate** is the `UserPromptSubmit` hook. A session whose payload `cwd` is under
  `~/.orca/bots/<bot>` (Q7) and whose bot is `api-key` in `billing-state.json` gets the credit gate
  **instead of** the subscription one. At or over the cap: Orca mail (`──── From: …`), Orca's notes
  and runs (`[Orca: …]` with nothing after it, `Orca: you were just created…`, `Look around: …`,
  `<task-notification>`) and an enabled automation's prompt (matched after Orca's `[Orca: …]` and
  `<<< … >>>` preamble by sha256 of its whitespace-folded text, in full or its first 160 characters;
  the worker writes the hashes from `automation.list`) are **blocked** with `{"decision":"block",
  "reason":"Loomwright budget (binding: credit): …"}` until local midnight. Anything else counts as
  the owner's typing and is **warned once per session, never blocked** (Q4): a guess never blocks
  the owner. The running turn and its tool calls finish (the gate only sees new prompts).
  `LOOMWRIGHT_BUDGET=off` and `budgetEnabled = false` turn it off. An estimate older than 10 min
  still enforces when it is over (spend only grows within a day) and warns once when under; with no
  estimate for today the bot runs, with one warning.
- **Not affected:** subscription bots (the override, or no key), workers and the owner's own
  sessions keep the subscription gates as built; a credit bot is no longer paused by the
  subscription's daily cap or floor (it does not use them). A credit bot's PreToolUse work starts
  (`claude -p`, `orca orchestration worker-start`) still meet the subscription gate: what they start
  runs on the subscription.
- **Panel.** The billing section's note: *Credit today $x of $cap (set in Settings | suggested …)
  · token estimate, N min old*; each credit bot's row adds *credit today $x (estimate)*. Over the
  cap, a danger alert: *Daily credit cap reached: … paused until 00:00 …; running steps finish and
  your own prompts to them still run.*
- **Limits.** The estimate is list price × tokens Claude Code recorded; it is not the bill (S6 would
  read the bill with an admin key). A session started in a bot home by hand counts as that bot. A
  prompt Orca sends in a shape not listed above counts as the owner's (warned, not blocked).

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
