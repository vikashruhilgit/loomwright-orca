# Requirement: daily usage budget

Status: the MVP is built ([BUDGET.md](../BUDGET.md)); **S13 is built, pending the live check** (the owner answered Q1-Q8,
[below](#owner-answers-to-q1-q8-2026-12-02-via-tony-binding)); S6 waits for an admin key (Q5).
Written 2026-11-30 with Loomwright's `/product-owner`;
revised the same day with the owner's answers (decisions D1-D9) and new stories S9-S13, and again
with D10-D12 (budget days at the weekly reset's time, an adaptive cap, a suggested credit cap).
Revised 2026-12-02 with D13 (billing source per bot: bot chats on an API key, work on the
subscription, credit cap enforced): S13 rewritten and promoted from Later to next, S6 and D12 adjusted.
Evidence: the investigation `usage-budget-report-2026-11-30.md` (orca-plugin-dev bot memory) and the
temporary scripts live in `~/.local/share/usage-budget/` (read, not run or changed).

## Problem

The owner runs bots, `/automate` loops, Launch Pad, supervised workers and chats on one Claude
subscription (Max 20x). Nothing stops that work from using most of the **weekly** limit in one day,
which leaves later days of the week with nothing. On 2026-11-30 the weekly window was at 81% with a
week reset still hours away. API credits (`ANTHROPIC_API_KEY` spend) are not capped either.

Today a temporary version runs from `~/.local/share/usage-budget/`: a Haiku probe every ~15 min, an
Orca automation `--precheck` gate (`usage-ok.sh`) and a status line. It gates only the automations
that carry the precheck; it does not reach bot chats, workers, Launch Pad or plain `claude`, it has
no settings UI, and its timezone (Asia/Kolkata) is hard-coded.

**Success:** on a normal day, unattended work is **planned** to fit today's budget (only what fits
starts, the rest waits for tomorrow), new unattended work stops starting once today's share of the
weekly limit reaches the cap, work already running finishes and pushes, and everything resumes on
its own when the next budget day starts (D10). The owner's own typed prompts are never blocked. The owner sees
today's numbers and plan in the Work panel and changes the cap in Settings.

## Context read

- Repo: `vikashruhilgit/loomwright-orca`, base `main`. No `CLAUDE.md`, no `.agent/product.json`
  (no product context store: audience and framing below come from the task and the repo's docs),
  no `.agent/rules/` (no house rules apply). No prior requirement files: this is the first.
- Existing seams this builds on:
  - **One pure decision, two callers** is already the pattern: `src/guard.ts`, `src/policy.ts`,
    `src/settings-guard.ts` are pure and run in the plugin worker and, compiled to
    `hooks/claim-guard/lib/`, in the Claude Code `PreToolUse` hook ([GUARD.md](../GUARD.md)).
  - **Plugin store** resolution: `src/store-path.ts` (`resolveStore`), used by worker, CLIs and hook
    ([PROJECTS.md](../PROJECTS.md#which-folder)). Agents may read the store, never write it.
  - **Append-only logs written only by the plugin's CLIs**: the handoff log ([WORK.md](../WORK.md#the-handoff-log)).
    The usage history (S9) follows the same pattern.
  - **Global plugin settings** live in `orca-plugin.json` `contributes.settings`; secrets in the
    plugin's encrypted secrets file (`secrets.get/set`).
  - **Work panel** ([WORK.md](../WORK.md)): warnings first, then per-project cards; read-only.
  - **Orca host hooks** (from `orca plugin types`, host API): `agent.launch.before` (deny or add
    `env` to an agent CLI start in a terminal from any launcher), `agent.prompt.before` (deny a prompt
    Orca submits to a terminal agent; a prompt a person types is never hooked), `agent.tool.before`
    (already used), and `automation.list` / `automation.update`. **None of them fires for Orca's
    structured sessions** (chat, structured workers, bots): issue
    [#3](https://github.com/vikashruhilgit/loomwright-orca/issues/3), still open, re-checked by the
    owner through Orca 1.4.284 (D2).

### Assumption check

- [x] Verified: the subscription reading exists (`rate_limit_event.rate_limit_info` from a headless
  `claude -p … --output-format stream-json`: `seven_day` `utilization` 0.81, `resetsAt`), the
  shared-pure-code pattern, the store resolver, plugin settings and secrets, the Orca hooks above,
  per-bot session working folders and transcripts (S13 evidence).
- [!] Prerequisites, now owner decisions or verification steps: below-threshold readings (D1, a
  verification AC in S2); structured sessions not hooked by the plugin (D2, the Claude Code hook
  covers them); the unattended marker must be set by launchers (D3, S3).
- [!] Architecture conflicts: none. Resolved tension: a `PreToolUse` block would stop **running**
  work, so `PreToolUse` refuses only commands that *start* new work.
- [!] House-rule conflicts: none (no rules in this repo).
- [!] Missing proof / contract changes / unproven defects: none. New contracts (`budget.status`
  request, `budget` CLI, settings keys, usage history format) are stated in their ACs.

## Owner decisions (2026-11-30; D13 2026-12-02)

| # | Question | Decision |
| --- | --- | --- |
| D1 | Does the probe report `seven_day` below its 75% warning threshold? | Verify after the weekly reset (Mon 22:30 IST). If it is not reported, the probe fails open with a visible warning. Kept as a verification AC in S2. |
| D2 | Do `agent.launch.before` / `agent.prompt.before` fire in structured sessions? | **No** (issue #3, re-checked through Orca 1.4.284). The Claude Code hook gates bots and structured workers; the plugin hooks gate terminal agents. |
| D3 | Block the owner's own typed prompts? | **Never.** Only unattended work (bots, workers, `/automate`) is paused. A session marks itself unattended through an env var set by Orca and Loomwright launches (S3). Typed prompts over the cap get a warning, not a block. |
| D4 | Continuations: new work or running step? | A reply or a heal round inside a running run is a **running step** (allowed). A new `/automate` queue item, a new worker or a new Launch Pad is **new work** (paused). |
| D5 | Flat daily cap or scaled to what is left of the week? | Flat daily cap (default 15% of weekly) **plus a weekly floor**: also pause new work when weekly utilization ≥ 95%. |
| D6 | Credit source with only a plain API key? | MVP leaves plain-API-key spend uncapped, with a panel note; real credit caps need an admin key (S6). **Superseded by D13:** credit bots are capped from a token × price estimate, and the Admin API refines it when an admin key is present. |
| D7 | Probe host? | The **plugin worker's timer**. When Orca is closed the cache goes stale, and plain `claude` fails open with a warning. |
| D8 | Finding the temp scripts' prechecks? | Listing the three known temp automations (Hourly sweep, sys-keeper-watch, PR #1060's) is enough. |
| D9 | Default timezone? | The Mac's zone; configurable. **For the day boundary, superseded by D10**: the zone now only sets how times are shown, and the boundary when the week's reset is unknown. |
| D10 | Where does a budget day start? | At the **weekly reset's time of day**, not midnight. The week (from the probe's `resetsAt`) is 7 budget days of 24 h counted back from `resetsAt`: each starts at the reset's time of day (22:30 IST here) and the last ends exactly at the reset. The baseline is re-taken at each boundary; at the reset the new week starts at 0. Fallback when `resetsAt` is unknown: local midnight in the configured zone, flagged in the warning. |
| D11 | Flat or adaptive daily cap? | Both. Keep the flat setting (default 15%) and add **adaptive**: cap today = (100% − weekly used at the start of today) / budget days left in the week, today included, so unused budget carries forward and the week cannot run dry before the reset. `budgetCapMode: flat \| adaptive` picks which enforces (default `flat`; the panel recommends adaptive). The Work panel and `budget status` show **both** caps and which one enforces. The weekly floor (D5) applies in both modes. |
| D12 | Credit cap default? | Configurable. When the credit limit is known (an admin key, or a monthly limit the owner enters in Settings), **suggest** limit ÷ days in the billing period; otherwise suggest a conservative **$5/day**, shown as "suggested, set your limit". **Changed by D13:** the credit cap is **enforced** once any bot runs on the key (S13): `budgetCreditDailyUsd` when set, else the suggestion (to confirm: Q2). |
| D13 (2026-12-02, via Tony) | Which billing source does each session use? | **Bot chats** (sessions whose cwd is `~/.orca/bots/<bot>`, their automations included) run on an **API key**; **work** (orchestration workers, other sessions in project workspaces, the owner's own sessions) stays on the **subscription**. Per-bot override: a bot can stay on the subscription. With no key configured, everything stays on the subscription. The key lives in the macOS Keychain (service `anthropic-api-key`, added by the owner). The **plugin worker** (not an agent) writes or removes `apiKeyHelper` in each bot home's `.claude/settings.local.json`, merged with what is there, and never touches `~/.claude/settings.json`; `apiKeyHelper`, not `ANTHROPIC_API_KEY`, so no unattended bot meets a key-approval prompt. At the credit cap new bot work pauses and running steps finish (as at the subscription cap). Subscription caps stay as built, now counting work sessions only (S13). |

## Terms

| Term | Meaning |
| --- | --- |
| weekly utilization `u` | The subscription's `seven_day` window, 0..1, as the API reports it. |
| budget day | 24 h ending at a boundary counted back from the week's `resetsAt` in whole days, so it starts at the reset's time of day (D10). Local midnight only when `resetsAt` is unknown. |
| day baseline `d` | `u` at the start of the budget day (see S2's baseline rules). |
| today's use | `u - d`, a share of the **weekly** limit (0.032 = 3.2% of weekly). |
| daily cap `c` | The enforcing cap: the flat setting (default 0.15) or the adaptive one, per `budgetCapMode` (D11). Today is over when `u - d >= c`. |
| adaptive cap | `(1 - d) / budget days left in the week, today included` (D11). |
| weekly floor `f` | Setting, default 0.95. The week is over when `u >= f` (D5). |
| remaining today | `min(c - (u - d), f - u)`, never below 0. |
| credit spend | API-key dollars spent in the local day. Only when a key is configured (S6, S13). |
| bot chat / work | A session whose cwd is `~/.orca/bots/<bot>` (its automations included) is a **bot chat**; every other session is **work** (D13). |
| billing source | `api-key` or `subscription`, per role with per-bot overrides (D13, S13). |
| credit bot | A bot whose effective billing source is `api-key` while a key is configured. |
| unattended session | A session whose environment has `LOOMWRIGHT_UNATTENDED` set (S3). Everything else counts as the owner's. |
| new work | Starting unattended work: a new `/automate` run or queue item, Launch Pad, an orchestration worker, an automation run, a new bot prompt, a new unattended `claude -p`. |
| running step | A turn already in progress, or a reply / heal round inside a running run (D4). Never cut off by the budget or by an estimate. |
| unit of work | One `/automate` item, one worker, one drain (heal) round, one Launch Pad (S9). |

---

## User stories

### S1: One pure budget decision (MVP)

**As** the plugin and the Claude Code hook, **I want** one pure function that turns the cached
reading, the settings and the clock into allow / pause, **so that** every enforcement point agrees
and none of them calls `claude` or the API.

**Decision function** (pure, synchronous, no I/O; lives in `src/` and is compiled into the hook's
`lib/` and the CLI's `lib/`, like `src/guard.ts`):

Inputs:

| Input | Type | From |
| --- | --- | --- |
| `now` | epoch ms | caller's clock |
| `state` | `BudgetState \| null` (S2), or a parse error string | the cache file |
| `settings` | `BudgetSettings` (S5) | plugin settings, mirrored for the hook and CLI (S5 AC) |
| `kind` | `'new-work' \| 'tool' \| 'status'` | caller: launch / prompt / work-starting command, an ordinary tool call, a panel or CLI read |
| `attended` | boolean | caller: `true` unless the session is unattended (S3) |
| `estimatePct` | number \| null | only from `budget fit` (S10) |

Output (`BudgetDecision`):

| Field | Meaning |
| --- | --- |
| `verdict` | `allow`, `pause`, `warn` (over, but attended: D3), or `allow-stale` (fail-open) |
| `binding` | what paused or warned: `daily`, `weekly-floor`, `credit`, or null |
| `reason` | one line, shown to the agent or owner, e.g. `daily budget reached: today 15.2% of weekly used, cap 15% (weekly 84%); new unattended work resumes 00:00 Asia/Kolkata` |
| `today`, `cap`, `weekly`, `floor`, `remainingToday`, `remainingWeek`, `resetsAt` | numbers for the panel and CLI (null when unknown) |
| `credit` | `{ spentUsd, capUsd, source }` or null when no key is configured |
| `resumeAt` | the end of today's budget day (D10; epoch ms) when paused by `daily`; the week's `resetsAt` when paused by `weekly-floor`; the next local midnight when paused by `credit` (billed by calendar day) |
| `cap`, `capMode`, `capFlat`, `capAdaptive`, `day` | the enforcing cap and both candidates (D11), and today's budget day `{start, end, daysLeft, basis}` (D10) |
| `creditSuggestion` | `{usdPerDay, basis, note}`: the suggested daily credit cap (D12), display only |
| `warning` | set when fail-open or a probe error: `no fresh usage reading (last 47 min ago): budget not enforced` |
| `stale` | boolean |

#### Acceptance criteria
- [ ] Given `u=0.90, d=0.76, c=0.15, f=0.95`, when decided for unattended `new-work`, then `allow` (today 14%).
- [ ] Given `u=0.91, d=0.76`, when decided for unattended `new-work`, then `pause`, `binding: daily`,
  `resumeAt` = the end of today's budget day (the weekly reset's time of day, D10), and the reason names
  today %, cap %, weekly % and the resume time.
- [ ] (D10) Given `resetsAt`, the budget days are 7 × 24 h counted back from it: a boundary instant starts the
  next day, the last day ends exactly at the reset, a reset already past rolls forward a week, and a DST
  change inside the week does not move the boundary. Given no `resetsAt`, the day is local midnight in the
  configured zone and the decision's warning says so.
- [ ] (D11) The decision carries both caps (`capFlat`, `capAdaptive`) and which enforces (`capMode`, `cap`);
  flat by default. Adaptive = `(1 - d) / days left including today`: a quiet week raises each later day's
  cap; on the last budget day it is all that is left of the week; with weekly ≥ 95% the floor pauses in
  both modes; with no `resetsAt` adaptive falls back to flat with a warning.
- [ ] (D12) `creditSuggestion` is `budgetCreditMonthlyLimitUsd` ÷ days in the month (the billing period is
  taken as the calendar month), else $5/day "suggested, set your limit"; it never pauses anything.
- [ ] Given `u=0.95, d=0.90` (today 5%, under the daily cap), when decided for unattended `new-work`,
  then `pause`, `binding: weekly-floor`, `resumeAt = resetsAt` (D5).
- [ ] Given any over state, when decided with `attended: true`, then `warn` (never `pause`) with the
  same reason (D3).
- [ ] Given an over state, when decided for `kind: 'tool'`, then `allow` (running steps finish).
- [ ] Given `state` is null, unparseable, or its last good reading is older than the staleness limit
  (S2), when decided for any kind, then `allow-stale` with `warning` set (fail-open, S7).
- [ ] Given the credit cap is configured and `spentUsd >= capUsd`, when decided for unattended
  `new-work`, then `pause`, `binding: credit`; given no key configured, then `credit` is null and never pauses.
- [ ] Given `settings.enabled === false`, then always `allow` with no warning.
- [ ] Floating-point edge: `u - d` equal to `c` within 1e-9 counts as reached (the temporary
  `usage-ok.sh` uses `(u - d + 1e-9) < c` for "under"); same for `u` vs `f`.
- [ ] The function imports nothing from Node or Orca (checked like `src/claim.ts`), and the compiled
  copies cannot drift (`hooks/claim-guard/build.sh --check`, `cli/build.sh --check`).

#### Non-goals
- Measuring usage per project or per model. Pausing work already running.

---

### S2: A probe that refreshes the cached reading (MVP)

**As** the owner, **I want** the plugin worker to read the subscription's weekly utilization on a
timer and write it to a cache in the plugin's store, **so that** the decision has a fresh number
without any per-call API cost.

**Probe host (D7):** the plugin worker's timer. While Orca is closed nothing probes, the reading
turns stale, and every gate (the hook in plain `claude` included) fails open with a warning.

**Cache file:** `<plugin store>/usage-budget.json` (folder from `resolveStore`, beside
`storage.json`; agents may read it and are refused writes by the settings guard, which already
covers the whole store folder). Written atomically (temp file + rename). Format `v:1`:

```json
{
  "v": 1,
  "probedAt": "2026-11-30T16:30:00Z",
  "ok": true,
  "utilization": 0.81,
  "resetsAt": "2026-11-30T17:00:00Z",
  "window": "seven_day",
  "dayStart": { "date": "2026-11-30", "timezone": "Asia/Kolkata", "utilization": 0.76, "at": "2026-11-29T18:30:12Z", "why": "new local day" },
  "lastGoodAt": "2026-11-30T16:30:00Z",
  "error": null,
  "credit": { "date": "2026-11-30", "spentUsd": 0, "source": "admin-api" | "token-estimate" | null, "readAt": "…", "error": null }
}
```

**Baseline rules** (carried from `usage-probe.sh`, timezone now a setting):
1. No previous baseline: `dayStart.utilization = u`.
2. A probe after the previous `resetsAt`: baseline 0 (new week).
3. A probe in a new budget day (D10: the baseline was taken before the current budget day's start,
   which is the weekly reset's time of day): baseline = current `u`. With no `resetsAt` known: a new
   local date in the configured timezone.
4. `u` lower than the baseline (an early or unannounced reset): baseline 0.
5. The timezone setting changed: with `resetsAt` known nothing changes (the zone only sets display,
   D10); without it, the baseline is kept until the next local midnight in the new zone.

**Staleness rule:** a reading is fresh when `now - lastGoodAt <= budgetStaleMinutes` (default 30, at
least 2 × probe interval). A failed probe keeps the last good reading, sets `ok:false` and `error`,
and does **not** move `lastGoodAt`, so repeated failures turn stale and the decision fails open (S7).

#### Acceptance criteria
- [ ] Given a stream-json fixture with `rate_limit_event` `seven_day` utilization 0.81, when the probe
  parses it, then the cache holds `utilization: 0.81` and `resetsAt` as ISO time. Fixtures cover both
  shapes the temp script accepts (`unifiedWindows.seven_day` and `rateLimitType: "seven_day"`).
- [ ] **Verification (D1):** after the weekly reset (first run: Mon 2026-11-30 22:30 IST), a live
  probe is run while weekly utilization is under 75%, and the result (reported or not, raw event
  kept as a fixture) is recorded in this doc. If `seven_day` is not reported below the threshold, the
  probe sets `error: "no seven_day utilization (below warning threshold?)"`, the gates fail open, and
  the panel shows that warning; a fixture without the window pins this.
- [ ] Given each baseline rule 1-5, when the probe runs at the matching clock, then `dayStart` is as
  stated, with `why`. Midnight is computed in the configured IANA timezone, DST included.
- [ ] Given the probe call fails, times out (90 s) or has no `seven_day` utilization, then the previous
  reading is kept, `ok:false`, `error` set, `lastGoodAt` unchanged, and the timer keeps running.
- [ ] The probe runs only from the worker's timer (default every 15 min, `budgetProbeMinutes`, 5..60),
  never from a tool call, a prompt or a CLI call (`budget fit` reads the cache only).
- [ ] Two probes at once cannot interleave writes (lock or rename-wins; a test runs two).
- [ ] Each probe is the minimal call (Haiku, `--max-turns 1`, `--no-session-persistence`), runs as an
  attended session (it is not paused), and the panel shows the probe's own cost per day (~96 × ~$0.007
  notional at 15 min).

#### Non-goals
- Reading the status line's `rate_limits` (interactive TUI only); see Later L2.

---

### S3: Pause new unattended work at the cap, let running work finish (MVP)

**As** the owner, **I want** new unattended work refused once today's budget or the weekly floor is
reached, while running steps finish and push and my own prompts are never blocked, **so that** the
rest of the week keeps its share without losing work in flight or locking me out.

**The unattended marker (D3).** A session is unattended when its environment, as the session was
started, has `LOOMWRIGHT_UNATTENDED=<kind>` (`bot`, `worker`, `automate`, `launch-pad`, `automation`).
Proposed name; the value says what kind of work it is. Who sets it:

| Launcher | How it gets the marker |
| --- | --- |
| Orca automations, orchestration workers, CLI launches in a **terminal** | The plugin's `agent.launch.before` adds it with `next.env` (the hook may add env), from the launch's `inputKind` / source. |
| Orca **bots** (structured sessions, no plugin hook: D2) | The bot's `.claude/settings.local.json` `env` (loaded for bot sessions: S13 evidence). The owner adds it once per bot from a plain terminal (the settings guard refuses agents); the panel lists bots without it. Until Orca sets it itself (Orca-side request, below). |
| Orca **structured workers** (`ORCA_STRUCTURED_SESSION=1` spawned by orchestration) | Orca-side request: Orca sets the marker for sessions it starts unattended. Until then: `ORCA_STRUCTURED_SESSION=1` **plus** an orchestration task env (whatever Orca exposes; to verify at build) counts as unattended; the owner's own Orca chat must not match. |
| Loomwright launches (`/automate` item sessions, Launch Pad, `/supervisor`, `/review-pr` runners) | Loomwright sets it when it spawns a session. That is lw-dev's requirement; this doc only names the variable. |

A session that sets it inside a Bash call does not change its own state (the hook reads the session's
start environment, as for `LOOMWRIGHT_CLAIM_HOLDER`). An agent **unsetting** it on a line is refused
like `LOOMWRIGHT_CLAIM_GUARD`.

**What counts as new work (D4)** at each point:

| Point | Covers | New work | Running step (allowed) | Over the cap |
| --- | --- | --- | --- | --- |
| Plugin `agent.launch.before` | any agent start in an Orca **terminal** | every unattended launch | — | `{ deny: reason }`; an attended launch is allowed and Orca shows the warning |
| Plugin `agent.prompt.before` | prompts Orca submits to a **terminal** agent | the launch prompt / dispatch that starts a worker or automation | an orchestration reply into a running worker | `{ deny: reason }` |
| Claude Code `UserPromptSubmit` hook | every Claude Code session: bots, structured workers, plain `claude`, `claude -p` | an unattended session's **first** prompt; **every** new prompt to a bot (each bot wake is new work) | a later prompt in a worker / `automate` / `launch-pad` session (a reply, a heal round) | `{"decision":"block","reason":…}` (the documented command-hook shape; `{ok:false}` blocks nothing); attended: allowed, warning as `systemMessage` |
| Claude Code `PreToolUse` (claim-guard entry) and plugin `agent.tool.before` | commands that **start** new work, run by an unattended session: `orca orchestration worker-start`, `orca automations run`, `claude -p …` / `claude --agent …` spawns, Loomwright's `/automate` / `/launch-pad` / `/autonomous` / `/supervisor` entry scripts | those commands | every other tool call | deny with reason |

#### Acceptance criteria
- [ ] Given over the cap, when an automation or `orca orchestration worker-start` starts an agent in a
  terminal, then `agent.launch.before` denies it with the reason.
- [ ] Given over the cap, when a bot session (marker `bot`) receives a new prompt, then the
  `UserPromptSubmit` hook blocks it with `decision: block` and the reason; verified on a real session
  as GUARD.md's live table does.
- [ ] Given over the cap, when a running worker (marker `worker`) receives a coordinator reply, or an
  `automate` session starts its next heal round, then it is allowed (D4).
- [ ] Given over the cap, when an unattended session runs a work-starting command (table), then it is
  refused; when it runs `git push`, `gh pr create`, tests or any other tool, then it is allowed.
- [ ] Given over the cap, when the owner types a prompt in Orca chat or plain `claude` (no marker), then
  it is **not** blocked, and the session gets one warning naming the numbers (D3).
- [ ] Given `u >= 0.95` and today under the daily cap, then unattended new work is paused with
  `binding: weekly-floor` and resumes at the week's reset (D5).
- [ ] Given under the cap, nothing above is refused and no hook adds more than a file read (no network,
  no `claude` call; a test asserts the hook does not spawn).
- [ ] Given a budget-day boundary (D10) passes, when new work starts before the probe has
  re-baselined, then a reading whose `dayStart.date` is not today counts as a new day (today = 0), not
  as over; the weekly floor still applies.
- [ ] A line that unsets `LOOMWRIGHT_UNATTENDED` or sets `LOOMWRIGHT_BUDGET=off` is refused; the kill
  switches are `budgetEnabled = false` and an owner-set `LOOMWRIGHT_BUDGET=off` at session start.
- [ ] The Work panel lists bots whose settings lack the marker (read-only check of each bot's
  `.claude/settings.local.json` env **names**): *budget does not gate bot X yet*.

#### Non-goals
- Stopping or killing running sessions or workers.
- Blocking text or thinking inside a turn already started.
- Blocking the owner's own prompts (D3).

#### Orca-side request (to file on the Orca side, not built here)
- Fire `agent.launch.before` / `agent.prompt.before` / `agent.tool.before` for structured sessions (issue #3).
- Set an unattended marker on sessions Orca starts without a person (bots, orchestration workers, automations).

---

### S4: See the budget in the Work panel (MVP)

**As** the owner, **I want** today's numbers at the top of the Work panel, **so that** I know where
the day stands and why work is paused.

**Display** (a budget strip above the warnings, from a new read-only request `budget.status`):

```
Today 3.2% of weekly (cap 15% flat · adaptive 3.4%, flat enforces) · weekly 84% (floor 95%) · day 1 of 7, next 22:30 IST · week resets Sun 06 Dec 22:30 IST · read 6 min ago
Credits today $0.00 of $5.00 (Admin API)                   ← only when a key is configured (S6/S13)
Credit cap: suggested $5.00/day (suggested, set your limit) ← D12, when no cap is set
API-key spend outside bots is not capped (no admin key)     ← D6 note, when a key is seen but no admin key
```

- Over the cap: the first warning: *Daily budget reached: new unattended work paused until 00:00
  Asia/Kolkata (today 15.2% of weekly, cap 15%). Your own prompts still run.*
- Weekly floor: *Weekly usage at 95%: new unattended work paused until the week resets (Mon 22:30).*
- Stale / probe failing / Orca was closed: *No fresh usage reading (last 47 min ago, probe error: …):
  the budget is not being enforced.*
- Disabled: *Daily budget off.*

#### Acceptance criteria
- [ ] Given a fresh under-cap cache, the strip shows today %, cap %, weekly %, floor %, week reset (in
  the configured timezone) and reading age, matching the cache to one decimal.
- [ ] Given over-cap, weekly-floor, stale, probe-error, disabled and no-cache states, the panel shows
  the matching line above, the over and stale ones in the warnings list, first.
- [ ] `budget.status` returns the S1 `BudgetDecision` (kind `status`) plus the cache's `probedAt` and
  `error`, and S12's plan; typed in a protocol file like `src/work-protocol.ts`. It never runs the probe.
- [ ] The panel stays read-only: it writes nothing (the existing "no storage writes" test extended).

---

### S5: Set the cap, floor, timezone and credit limit in Settings (MVP)

**As** the owner, **I want** the budget's numbers in the plugin's global Settings, **so that** I
change them without editing files, and agents cannot change them.

**Settings schema** (new keys in `orca-plugin.json` `contributes.settings`; global, not per project):

| Key | Type | Default | Bounds | Meaning |
| --- | --- | --- | --- | --- |
| `budgetEnabled` | boolean | `true` | | Off: always allow, no warning. |
| `budgetDailyPercent` | integer | `15` | 1..100 | Daily share of the weekly subscription limit. |
| `budgetWeeklyFloorPercent` | integer | `95` | 50..100 | Pause unattended new work at this weekly utilization (D5). 100 = off. |
| `budgetCapMode` | string | `"flat"` | `flat` \| `adaptive` | Which daily cap enforces (D11). |
| `budgetTimezone` | string | `""` | IANA name | How times are shown; the day boundary only when the week's reset is unknown (D10). Empty: the Mac's zone (D9). |
| `budgetProbeMinutes` | integer | `15` | 5..60 | Probe interval. |
| `budgetStaleMinutes` | integer | `30` | ≥ 2 × probe | Older readings fail open. |
| `budgetCreditDailyUsd` | number | `0` | ≥ 0 | Daily credit cap across all credit bots (S13); 0 = not set: D12's suggestion enforces (D13). |
| `budgetCreditMonthlyLimitUsd` | number | `0` | ≥ 0 | The owner's monthly credit limit, for D12's suggestion; 0 = unknown. |
| `budgetBotCreditDailyUsd` | number | `0` | ≥ 0 | Optional cap for each credit bot on its own (S13), inside the total; 0 = none. |

The billing-source settings (`billingBotChat`, `billingBotsOnSubscription`) are S13's.

Keys (`anthropicAdminKey`) go in the plugin's **secrets**, never in settings, the cache or logs.

#### Acceptance criteria
- [ ] Given a value out of bounds or an unknown timezone, Settings refuses it (or the worker clamps it
  and the panel says so); the decision never runs with an invalid timezone (falls back to the Mac's
  zone with a warning).
- [ ] Given the owner changes the cap or floor, then the next decision uses it with no probe needed
  (read from settings, not copied into the cache as the temp script does).
- [ ] The hook and the CLI cannot call Orca's settings API, so the worker mirrors the effective budget
  settings into `<plugin store>/usage-budget-settings.json` on start and on every change. Missing or
  unreadable mirror: defaults, with the panel warning.
- [ ] Agents are refused writes to every new store file (`usage-budget.json`,
  `usage-budget-settings.json`, `usage-history.jsonl`) and to Orca's settings (already true: the store
  folder is protected by rule 3, [GUARD.md](../GUARD.md#settings-files-rule-3)); a test pins each.

---

### S6: The real bill refines the credit estimate (next, with S13; only when an admin key is present)

**As** the owner, **I want** today's credit spend taken from Anthropic's bill when an admin key is
configured, **so that** the enforced credit cap (D13) matches what is charged.

**Credit spend source** (S13 always computes the estimate; this story only refines it):
- **Admin key** (`sk-ant-admin…`) in the plugin's secrets: the worker reads today's cost from the
  Usage & Cost Admin API and writes `credit.spentUsd`, `source: "admin-api"`, used when it is **higher**
  than S13's estimate (the bill lags; the estimate is never lowered by a late bill). Endpoint, per-key
  split, bucket granularity and lag: verify at build (Q5).
- **No admin key:** S13's token × price estimate alone (`source: "token-estimate"`).
- **No API key configured:** `credit` is null; no credit line, no credit read.

#### Acceptance criteria
- [ ] Given no API key in the Keychain, then no credit line, no credit pause, and no credit read.
- [ ] Given an admin key, the cap at $5 and the bill reporting $5.01 today (estimate $4.80), then new
  work of **credit bots** pauses with `binding: credit`; workers, subscription bots, tool calls and
  running steps are not affected.
- [ ] Given the Admin API read fails or is stale, then the estimate alone enforces (no fail-open for
  credit while the estimate is readable), and the panel says *bill unavailable, estimate in use*.
- [ ] Neither key ever appears in the cache, logs, panel or a reason string (test greps for `sk-ant-`).

---

### S7: Fail open, visibly (MVP)

**As** the owner, **I want** the budget to allow work when it has no fresh reading, and to say so,
**so that** a broken probe or a closed Orca never stops all work silently, and never hides that the cap is off.

#### Acceptance criteria
- [ ] Given no cache, an unparseable cache, an ambiguous or missing plugin store, or a reading older
  than `budgetStaleMinutes` (Orca closed included, D7), then every point allows, the decision has
  `warning`, and the Work panel shows it first.
- [ ] Given fail-open in the hook, the hook allows with no block, and writes its warning at most once
  per session (as `systemMessage`, not as a block).
- [ ] Given the hook crashes or node is missing, Claude Code runs the command (infrastructure fails
  open, the same as claim-guard).
- [ ] `budget fit` (S10) answers `unknown` when stale; it never answers `fits` from a stale reading.
- [ ] The fail-open rule is the opposite of the claim guard's fail-closed PR writes on purpose; GUARD.md
  states both side by side.

---

### S8: Replace the temporary scripts (MVP: import and plan; removal is the owner's or Tony's)

**As** the owner, **I want** the shipped budget to take over from `~/.local/share/usage-budget/`
with no gap and no double probing, **so that** the temporary scripts can be removed safely.

**Migration:**
1. On first start, the worker reads (read-only) `~/.local/share/usage-budget/config` (`DAILY_CAP`) and
   `state.json` and, when present, offers in the panel: *Import cap 15% and today's baseline 0.76 from
   the temporary scripts?* Importing sets `budgetDailyPercent` and seeds `dayStart` only when the temp
   `day_start_ts` is today in the configured timezone. The worker never writes to that folder.
2. The panel lists the three known automations that use the temp scripts (D8): **Hourly sweep**,
   **sys-keeper-watch**, and **PR #1060's** automation (their `--precheck …/usage-ok.sh`), plus the
   probe automation `usage-budget-watch` if `automation.list` shows it, matched by name.
3. **Removal plan** (owner or Tony, from a plain terminal, after the new probe has had a fresh reading
   and the panel strip has shown for a full day):
   - remove `--precheck …/usage-ok.sh` from each of the three automations (`orca automations edit <id>`);
   - disable, then delete, the `usage-budget-watch` probe automation;
   - remove any `UserPromptSubmit` hook entry that calls the temp scripts from `~/.claude/settings.json`;
   - delete `~/.local/share/usage-budget/` (or `touch …/DISABLED` first and wait a day).
   Until then both probes may run; the panel warns *temporary usage-budget probe still scheduled
   (double probe cost)*.

#### Acceptance criteria
- [ ] Given the temp folder with `DAILY_CAP=0.20`, when the owner accepts the import, then
  `budgetDailyPercent = 20`; declining changes nothing; the temp folder's sha256s are unchanged after
  either (test on a fixture copy).
- [ ] Given no temp folder, no import offer is shown.
- [ ] Given `automation.list` returns automations named Hourly sweep, sys-keeper-watch and PR #1060's,
  the panel lists them under "temporary scripts still in use" with the exact removal command, and runs nothing.
- [ ] The README and GUARD.md document the removal steps; nothing in the plugin deletes the folder or
  edits those automations.

---

### S9: Record what each unit of work cost (MVP)

**As** a planner (and the owner), **I want** every finished unit of work recorded with how much of
the weekly limit it used, **so that** estimates come from this machine's own history.

**What is recorded**, one JSON line per finished unit in `<plugin store>/usage-history.jsonl`
(append-only, written only by the plugin worker and the `budget record` CLI, like the handoff log):

```json
{"v":1,"at":"…","kind":"automate-item"|"worker"|"drain-round"|"launch-pad","repo":"o/r","runId":"…",
 "size":{"files":7,"phases":3,"bucket":"M"},"startedAt":"…","endedAt":"…","ok":true,
 "tokens":{"input":…,"output":…,"cacheRead":…,"cacheWrite":…,"byModel":{"claude-opus-…":{…}}},
 "costWeight":1.84,"pct":0.6,"confidence":"high"|"medium"|"low","overlap":2,"sessions":["<id>"]}
```

**Size buckets:** `S` ≤ 3 files touched, `M` 4-10, `L` > 10; `phases` = the run's phases or steps
completed (from the caller). The caller passes what it knows; missing parts are null.

**Tokens** come from the session transcripts (`~/.claude/projects/<cwd slug>/<session>.jsonl`,
`message.usage` on each assistant line), read-only, for the sessions the unit ran.
`costWeight` = those tokens priced with a price table (notional dollars, per model and token type);
it is the share key below, not a bill.

**Attribution (honest).** The weekly utilization moves in coarse steps (seen as two decimals, 0.81;
1% of weekly; finer resolution unverified) and only every probe, and several units often run at
once. So a unit's own `Δu` cannot be read directly. Instead:
1. Per day, `Δu_day` = utilization used that day (S2), and `W_day` = the sum of `costWeight` of
   **every** Claude session on the machine that day (all transcripts, the owner's chats included).
2. A unit's `pct = costWeight_unit / W_day × Δu_day`, recomputed at day end (and provisionally from the
   probe intervals the unit spanned, while the day runs).
3. `confidence`: `high` when the unit ran alone for most of its span and its transcripts were all
   found; `medium` when it overlapped other work (shares by token weight); `low` when transcripts were
   missing, the day had a stale stretch, or a reset fell inside it. `overlap` = the most other units
   running at once.
This splits shared usage by token share, which assumes the weekly limit counts priced tokens
proportionally. That is an assumption, not documented by Anthropic: it is why `low`/`medium` exist,
and S10 shows the confidence with every estimate.

#### Acceptance criteria
- [ ] Given a finished orchestration worker the plugin can see (worker_done / status change), then a
  `worker` line is written with its tokens from its transcript(s).
- [ ] Given `budget record --kind automate-item --repo o/r --run <id> --session <id>… --files 7 --phases 3`
  (called by Loomwright at item end; lw-dev's side), then one line is written; malformed input exits 2
  and writes nothing.
- [ ] Given a fixture day with two overlapping units of `costWeight` 1 and 3, `W_day = 8`,
  `Δu_day = 0.04`, then their `pct` are 0.5% and 1.5%, `confidence: medium`, `overlap: 1`.
- [ ] Given a unit whose transcript is missing, then `tokens` null, `pct` null, `confidence: low`, and
  the line is still written.
- [ ] An agent's direct write to the file is refused (the store folder is protected); the CLI's own
  command line does not name the folder, so it runs.

#### Non-goals
- Exact per-unit usage (not available from the API); per-unit dollars on the subscription.

---

### S10: A budget query contract for planners (MVP)

**As** a planner (Loomwright's `/automate` batch sizing, lw-dev's requirement; any bot), **I want** a
CLI that answers "does this fit today?" and "what does this kind of work usually cost?", **so that**
I start only what fits.

`node <checkout>/cli/lib/cli/src/budget.js <command> [flags]` (compiled like `merge-step.js`; JSON on
stdout, one object; human text only on stderr). It reads the cache, the settings mirror and the
history; it never probes, never calls `claude` or the API, and writes nothing (except `record`, S9).

**`budget fit --estimate <pct> [--kind <k> --size <S|M|L>] [--count <n>]`**

| Input | Meaning |
| --- | --- |
| `--estimate <pct>` | Estimated share of the **weekly** limit, in percent (0.6 = 0.6%). Or `auto` to use `estimate` for `--kind/--size`. |
| `--count <n>` | How many such units; default 1. The answer also says how many fit. |

Output:

```json
{"v":1,"verdict":"fits"|"does-not-fit"|"unknown","estimatePct":0.6,"count":3,"fitCount":2,
 "remainingTodayPct":1.4,"remainingWeekPct":11.0,"binding":"daily"|"weekly-floor"|"credit"|null,
 "resumeAt":"…","readingAgeMin":6,"stale":false,"confidence":"medium"|null,"reason":"…"}
```

- `fits` when `estimate × count ≤ min(remainingToday, remainingWeek)`; `fitCount` = how many of
  `count` fit (`floor(min(...) / estimate)`, capped at `count`).
- `does-not-fit` when even one does not fit, or the budget is already paused.
- `unknown` when the reading is stale or missing, the estimate is `auto` with no history, or the
  budget is disabled (then `reason` says so). A planner treats `unknown` as its own policy decision
  (lw-dev's requirement); the recommended one is: start at most one unit, then ask again.

**`budget estimate --kind <k> --size <S|M|L> [--repo o/r]`**

```json
{"v":1,"kind":"automate-item","size":"M","repo":null,"estimatePct":0.8,"p50Pct":0.7,"p90Pct":1.4,
 "samples":12,"confidence":"high"|"medium"|"low"|"none","basis":"last 30 days, this repo first, else all repos"}
```

- Uses S9 lines of that kind and size from the last 30 days, the repo's own first when ≥ 5 exist.
- `estimatePct` = p90 when `confidence` is `low`, else p50 rounded up (a planner over-estimates when unsure).
- `confidence`: `none` (0 samples, `estimatePct` null), `low` (1-4 samples, or most samples `low`),
  `medium` (5-19), `high` (≥ 20 and mostly `high`/`medium` samples).

**`budget status`**: the S1 decision as JSON (kind `status`).

**`budget record …`**: S9.

**Exit codes** (all commands): `0` fits / success; `10` does-not-fit; `20` unknown; `2` bad input; any
other code is a crash and a planner treats it as `unknown`. (Not `1`, which node uses for an uncaught error.)

**Staleness:** `fit` and `status` follow S2's rule (stale ⇒ `unknown` / `allow-stale`); `estimate` does
not need a fresh reading (history only).

#### Acceptance criteria
- [ ] Given today 12% used, cap 15%, weekly 80%, floor 95%, when `fit --estimate 1 --count 5`, then
  `verdict: does-not-fit`, `fitCount: 3`, `remainingTodayPct: 3`, exit 10. With `--count 3`: `fits`, exit 0.
- [ ] Given a stale reading, when `fit`, then `unknown`, exit 20, `stale: true`, and `reason` names the age.
- [ ] Given no history for the kind, when `estimate`, then `confidence: none`, `estimatePct: null`, exit
  0; `fit --estimate auto` then answers `unknown`, exit 20.
- [ ] Given 12 `automate-item` / `M` samples, when `estimate`, then p50 and p90 match the fixture and
  `confidence: medium`.
- [ ] Bad flags exit 2 with a usage line on stderr and nothing on stdout.
- [ ] A test asserts `fit`, `estimate` and `status` spawn nothing and write nothing.
- [ ] The JSON shape is pinned in a test and documented in a new `docs/BUDGET.md` as `v:1`, so lw-dev
  can build against it; a breaking change bumps `v`.

---

### S11: Plan within the budget: start what fits, queue the rest (MVP contract; planners build it)

**As** the owner, **I want** planners to start only the units that fit today, in priority order, and
queue the rest for the next day, **so that** the budget shapes the day's work instead of cutting it off.

The rule every planner follows (this doc states the rule and the contract; the `/automate` batch sizing
itself is lw-dev's requirement and is not specified here):
1. Before starting a batch, ask `budget fit --estimate auto --kind <k> --size <s> --count <n>` for the
   items in priority order (or one `fit` per item with its own estimate).
2. Start the first `fitCount` items in priority order; queue the rest with reason
   `budget: <binding>, resumes <resumeAt>`.
3. A run already in progress is **never** cut off because of an estimate: the estimate only decides
   what starts. If the real usage overshoots, S3's gate stops the next start, not the running one.
4. Queued items start the next day (after `resumeAt`), still in priority order, after a fresh `fit`.
5. A planner tells the plugin what it queued with `budget plan --run <id> --queued <item>…
   --reason <text>` (writes one line to `usage-history.jsonl` with `event: "plan"`), so the panel can show it.

#### Acceptance criteria
- [ ] Given `fit` answers `fitCount: 2` for 5 items, a planner following the rule starts items 1-2 and
  queues 3-5 with the reason; shown with a fake planner script in a test (lw-dev's real one is theirs).
- [ ] Given a running item whose real usage passes the cap, then it finishes (S3 running step) and only
  the next start is refused.
- [ ] `budget plan` lines are written and read back by `budget.status`; malformed input exits 2.

---

### S12: Today's plan in the Work panel (Later)

**As** the owner, **I want** the Work panel to show today's plan, **so that** I see what is running,
what is queued for later, and why.

Display under the budget strip: **Running** (units started today and not finished: kind, repo, its
estimate and confidence), **Queued for later** (from `plan` lines: item, run, reason, resumes at), and
**Done today** (S9 lines: kind, size, `pct` with confidence).

#### Acceptance criteria
- [ ] Given S9 and S11 fixture lines, the panel shows the three groups with the numbers and reasons.
- [ ] Given thin history, each estimate shows its confidence (`low`/`none`), never a bare number.

#### Priority: Later
**Rationale:** the query contract (S10) and recording (S9) are what planners need first; the panel
view of the queue is useful once a planner (lw-dev's `/automate` sizing) writes `plan` lines.

---

### S13: Billing source per bot, applied and capped (next; D13)

**As** the owner, **I want** bot chats on an API key and work on my subscription, set per bot in the
plugin's settings, applied by the plugin and held to an enforced daily credit cap, **so that** bots
stop eating the weekly limit without running up an unbounded bill.

**Today (read-only, 2026-12-02, Orca 1.4.285, Claude Code 2.1.333):** everything runs on the
subscription. The seven bot homes (`ad-hoc`, `lw-dev`, `orca-plugin-dev`, `pr-merge`, `studio-dev`,
`sys-keeper`, `tony`) each have a `.claude/settings.local.json` whose only key is `env` with
`OTEL_RESOURCE_ATTRIBUTES` (key names read, not values). `~/.claude/settings.json` and
`settings.local.json` name none of `apiKeyHelper`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
`CLAUDE_CODE_OAUTH_TOKEN`. Running bot sessions have the bot home as cwd and carry none of
`ANTHROPIC_*`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CONFIG_DIR` in their environment (`ps -E`, names
only). The 2026-11-30 finding stands: Orca has no per-bot auth; a bot's own Claude settings are
loaded for its sessions (the investigation table is in this file's history, commit 7f3a39a).

**How Claude Code runs `apiKeyHelper`** ([iam](https://code.claude.com/docs/en/iam),
[errors](https://code.claude.com/docs/en/errors), [settings](https://code.claude.com/docs/en/settings)):
- **Precedence:** cloud-provider env > `ANTHROPIC_AUTH_TOKEN` > `ANTHROPIC_API_KEY` > `apiKeyHelper` >
  `CLAUDE_CODE_OAUTH_TOKEN` > profile credentials > the subscription `/login`. The helper beats the
  login, but **either env var overrides it**, whether in the process env or in any settings `env`.
- **Contract:** prints only the key on stdout, exit 0. Re-run after a TTL and on a 401/403. The TTL
  is **5 min by default** (`300000` in the 2.1.333 binary; the docs do not state it), changed by
  `CLAUDE_CODE_API_KEY_HELPER_TTL_MS`. Settings edits are picked up without a restart.
- **Failure:** a non-zero exit, empty output or a timeout fails requests with *Your apiKeyHelper
  script is failing* after three attempts. **No fallback to the subscription** while the setting is
  present. Over 10 s shows a warning; the docs give no timeout value.
- **Approval prompt:** the docs say `ANTHROPIC_API_KEY` is approved once in interactive mode and
  always used with `-p`; they say nothing about one for `apiKeyHelper`, so the live check below
  proves none appears.
- **`apiKeySource` in the init event** (Agent SDK 0.3.284 `ApiKeySource`): `ANTHROPIC_API_KEY`,
  `apiKeyHelper`, `/login managed key`, `none`, `user`, `project`, `org`, `temporary`, `oauth`.

**Orca's bot launcher (read-only, `claude-stream-json-connection-*.js`, `bot-launch-tools-*.js`):**
it starts bot sessions with Orca's inherited env plus a per-launch env and `settingSources: user,
project, local`; it keeps an `ANTHROPIC_API_KEY` found there unless the key is rejected in Claude
Code's `customApiKeyResponses`; it reads `apiKeySource` only to report *not signed in* (when it and
`tokenSource` are both `none`). A managed account may set `CLAUDE_CONFIG_DIR`, which moves the
*user* settings, not the bot home's local file. Nothing found that sets an auth variable for bots;
the risk is an `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` reaching Orca's env or a settings `env`,
which would silently win over the helper (AC below).

**Settings** (global plugin settings, mirrored like S5's):

| Key | Type | Default | Values | Meaning |
| --- | --- | --- | --- | --- |
| `billingBotChat` | string | `"api-key"` | `api-key` \| `subscription` | Billing source for bot chats once a key exists. |
| `billingBotsOnSubscription` | string | `""` | comma-separated bot folder names | Bots that stay on the subscription (the override). Unknown names are reported. |

Work has no setting in this build: it is always the subscription (Non-goals). A bot's **effective
source** is `subscription` while the Keychain has no `anthropic-api-key` item (existence checked with
`security find-generic-password -s anthropic-api-key`, no `-w`: the worker never reads the key),
else `subscription` if listed in `billingBotsOnSubscription`, else `billingBotChat`.

**Applying it: one sanctioned, logged write path.** The helper value is exactly:

```
/usr/bin/security find-generic-password -s anthropic-api-key -w
```

(absolute path: no `PATH` lookup; `-w` prints only the password). The plugin **worker** reconciles
on start, on a billing-setting change, and when the Keychain item appears or goes (checked on the
probe timer). For each folder `~/.orca/bots/<bot>/` with a `bot.json`:
- **credit bot:** set `apiKeyHelper` to that exact value in `.claude/settings.local.json` (create the
  file if absent), keeping every other key as it is (the `env` blocks).
- **subscription bot:** remove `apiKeyHelper` only when it equals that exact value; a different
  helper is left alone and reported.
- Write atomically (temp file + rename), only when the result differs; unparseable JSON is left
  untouched and reported. Never `env`, never `~/.claude/settings*.json`, never a workspace's settings.
- Append one line per write to `<plugin store>/billing-writes.jsonl`: `{at, bot, action: set|remove,
  beforeSha256, afterSha256}`.

It is sanctioned the way `update.sh` is: a fixed piece of code with a fixed effect, reachable from no
agent. There is no request handler, CLI command or argument that triggers it; only the owner's
settings and the Keychain item do. The settings guard does not change: agents stay refused editing
any `.claude/settings*.json` and the store folder (the log included). The worker is not an agent, so
the guard never sees its write.

**Credit caps (enforced, D12 changed by D13):**
- **Spend estimate:** per credit bot, the assistant turns' `message.usage` (input, output, cache read,
  cache write) in `~/.claude/projects/<the bot home's folder>/*.jsonl`, from the later of the local
  day's start and the bot's last `set` in the log, × the price table (S9) per model,
  `source: "token-estimate"`. S6 refines it with the bill when an admin key is present.
- **Enforced cap:** the total over credit bots against `budgetCreditDailyUsd`, or D12's suggestion
  when unset; at or over it, **every credit bot's** new work pauses (`binding: credit`, resumes at the
  next local midnight). `budgetBotCreditDailyUsd`, when set, pauses one bot on its own.
- **The gate:** the built `UserPromptSubmit` hook knows a credit bot from the payload's `cwd` (under
  `~/.orca/bots/<bot>`) and the mirrored effective source, so it does not need the `bot` marker.
  Over the cap it blocks each new prompt to that bot (S3's bot rule); the running turn finishes.
- **Subscription caps** stay as built and now count only subscription sessions: a credit session does
  not move `u`. The probe stays on the subscription because it runs `claude -p` with `cwd` = the temp
  folder (`src/worker.ts`), no bot home's settings. **Limit:** `u` is one account-wide number; it
  cannot be split by session, so subscription bots (overrides) and the owner's own sessions count with
  work. S9's attribution splits today's use by session cwd (work vs subscription bots) as a
  token-share estimate, shown as such.

**Work panel**, one row per bot: its source (`api-key`, `subscription`, `subscription (override)`,
`subscription (no key)`), today's credit spend vs the cap (*estimate* or *bill*) for credit bots,
and its share of today's subscription use vs the daily cap for subscription bots. Warnings: a foreign
`apiKeyHelper`, an `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` in a bot's settings `env` or in Orca's
environment, an unparseable settings file, an unknown override name.

#### Acceptance criteria
- [ ] Given no Keychain item, then every bot's effective source is `subscription`, no bot settings
  file has the helper (any the plugin set is removed), and no credit line or pause exists.
- [ ] Given the item and defaults, then each bot's `settings.local.json` gains exactly
  `"apiKeyHelper": "/usr/bin/security find-generic-password -s anthropic-api-key -w"` and every other
  key keeps its value (fixture: lw-dev's `env` block); a second reconcile writes
  nothing.
- [ ] Given `billingBotsOnSubscription = "tony"`, then tony's helper is removed and the others keep
  theirs; a helper with a different value is never removed and is reported.
- [ ] Every write appends one `billing-writes.jsonl` line; `~/.claude/settings.json`,
  `~/.claude/settings.local.json` and every workspace's settings are unchanged (sha256 before/after).
- [ ] The worker runs `security … -w` only inside the helper test (owner addition); the key never
  appears in the store, logs, panel or a reason (test greps for `sk-ant-`).
- [ ] Agents are still refused editing a bot's `.claude/settings.local.json` and the log; no request
  handler or CLI command triggers the write (tests pin both).
- [ ] Given a credit bot transcript fixture with known usage, the estimate equals tokens × price per
  model, counting only turns after the day's start and after the bot's `set`.
- [ ] Given credit bots at $5.00 total and no cap set, when a credit bot gets a new prompt, then the
  hook blocks it with `binding: credit`; a subscription bot, a worker and the owner's own sessions
  are not affected; a running turn finishes.
- [ ] Given `ANTHROPIC_API_KEY` in a bot's settings `env` or in Orca's environment, the panel warns
  that the helper is overridden.

#### Non-goals
- Work on an API key (no worker, workspace or `~/.claude/settings.json` change).
- Reading, storing or rotating the key; adding it to the Keychain (the owner does).
- Changing Orca (no per-bot auth field exists; issue #3 still open).

#### Owner decisions
D13 (2026-12-02, via Tony); D12 changed by it.

#### Owner steps
Add the key once from a plain terminal: `security add-generic-password -U -s anthropic-api-key -a
"$USER" -w` (prompts for the value, so it stays out of shell history). Remove it with
`security delete-generic-password -s anthropic-api-key`; the next reconcile moves every bot back to
the subscription.

#### Priority: next
**Rationale:** the owner decided it (D13); every input it needs is on this Mac today.

#### Validation (must pass before merge)
1. **Static:** the repo's CI (`orca plugin validate/check/test`, `tsc`, `build.sh --check`) with the
   tests above, over a fixture bot tree and a temp store.
2. **Running system, in the build PR:** in a bot-home session (`claude -p … --output-format
   stream-json --verbose`, cwd `~/.orca/bots/<a credit bot>`) the init event shows
   `"apiKeySource": "apiKeyHelper"`; in an orchestration worker it shows `"apiKeySource": "none"`
   (subscription). Both init lines are pasted, with the key absent from both. No key-approval prompt
   appears in the bot session.

---

## Hook install (applies to S3, S7, S13)

The `UserPromptSubmit` entry is new in `~/.claude/settings.json`, and the unattended marker for bots
goes in each bot's `.claude/settings.local.json`. The settings guard refuses agents writing either, so
**the owner installs them from a plain terminal**: the claim-guard `install.sh` (extended to add the
prompt entry, with `--dry-run`), and a documented one-line `env` addition per bot. `update.sh` then
keeps the hook's `lib/` current. The panel shows *budget prompt gate not installed* when the entry is
missing (read-only check). S13's `apiKeyHelper` is the one exception: the plugin worker writes it
(a sanctioned, logged path; agents stay refused).

## Scope

### MVP
| Story | Why |
| --- | --- |
| S1 decision (daily cap + weekly floor + attended rule) | Everything else calls it. |
| S2 probe + cache (worker timer, D1 verification) | Without a fresh reading the budget is always fail-open. |
| S3 pause new unattended work | The owner's ask. |
| S4 Work panel strip | The owner must see why work stopped. |
| S5 settings | User-settable cap, floor, timezone; stable schema incl. credit keys (default off). |
| S7 fail-open | Safety of the whole design. |
| S8 migration (import + three automations + removal plan) | Replaces the temp version without a gap. |
| S9 recording deltas | Estimates need history; recording must start before anyone plans with it. |
| S10 query contract (`budget fit` / `estimate` / `status` / `record`) | What lw-dev builds `/automate` batch sizing against. |
| S11 the planning rule + `budget plan` lines | So planners start what fits and say what they queued. |

MVP status: built ([BUDGET.md](../BUDGET.md)).

### Next (D13)
| Story | Why |
| --- | --- |
| S13 billing source per bot: setting, sanctioned `apiKeyHelper` write, enforced credit cap, panel | The owner decided bots move to an API key (D13). |
| S6 the bill refines the estimate | Only when an admin key is present; the estimate enforces without it. |

### Later
| Item | Why later | Trigger |
| --- | --- | --- |
| S12 today's plan / next-day queue in the Work panel | Useful once a planner writes `plan` lines. | lw-dev's batch sizing ships. |
| L1 five-hour window | The probe may not report it below threshold (unverified). | The owner wants a short-window cap. |
| L2 free readings from the interactive status line | TUI only; reduces probe calls. | Probe cost matters. |
| L3 notification at 80% of the cap | Not asked. | The owner asks. |

### Trade-offs
- `PreToolUse` refuses only work-starting commands: running steps finish, at the cost of a session
  already mid-turn running past the cap.
- Fail open over fail closed: a broken probe or a closed Orca never stops work, at the cost of an
  unenforced cap until someone reads the panel warning.
- Per-unit usage is attributed by token share, not measured: estimates carry a confidence instead of
  pretending to be exact.
- The owner is never blocked (D3): the budget can be overrun by the owner's own sessions; it only
  stops unattended work.

## Validation (must pass before merge)

1. **Static — `orca plugin validate . && orca plugin check . && orca plugin test .`, `tsc -p .`,
   `hooks/claim-guard/build.sh --check`, `cli/build.sh --check`** (the repo's CI,
   `.github/workflows/ci.yml`): unit tests for S1 (every AC row, DST midnight, weekly floor, attended),
   S2 (fixtures incl. the no-window one, baseline rules, failed probe, two writers), S4/S5 (panel
   states, settings bounds, mirror file), S7, S8 (import on a fixture copy), S9 (attribution fixture),
   S10 (every exit code and the pinned JSON), S11 (fake planner), S13 (reconcile over a fixture bot
   tree, the write log, the estimate, the credit gate, the key never read), S6 (bill vs estimate).
2. **Running system — the gate refuses and allows live:** on this Mac, with a temp store
   (`LOOMWRIGHT_GUARD_STORE`) and a cache file set over the cap: an Orca automation run and an
   `orca orchestration worker-start` are denied; a `claude -p` session started with
   `LOOMWRIGHT_UNATTENDED=bot` has its prompt blocked by `UserPromptSubmit` (`hook_blocking_error` in
   the session log); the same session without the marker is warned, not blocked; a running worker's
   reply and `git push` still go through; with the cache made stale, all of them run and the panel
   shows the warning. The real `~/.claude/settings.json` and the temp scripts' folder are unchanged
   (sha256 before/after), as in GUARD.md's live table.
3. **Running system — the probe reads the real window:** one live probe writes `utilization` matching
   `claude -p … stream-json`'s `rate_limit_event`, the panel strip shows it, and the D1 check after the
   weekly reset is recorded.
4. **Running system — the planner contract:** `budget fit` / `estimate` run against the live cache
   and history answer as S10 states, with no process spawned.
5. **Running system — billing source (S13):** a bot-home session's init event shows
   `"apiKeySource": "apiKeyHelper"`, an orchestration worker's shows `"none"`; both lines in the
   build PR.

## Owner answers to Q1-Q8 (2026-12-02, via Tony; binding)

| # | Question | Answer |
| --- | --- | --- |
| Q1 | Should the same sanctioned write also add `"LOOMWRIGHT_UNATTENDED": "bot"` to each bot's `env`? | **Yes**, merged, for **every** bot (credit or subscription), so S3's subscription gate reaches bots. |
| Q2 | With no `budgetCreditDailyUsd` set, does D12's suggestion **enforce**? | **Yes**: $5/day, or the monthly limit ÷ days in the month. |
| Q3 | One total cap across credit bots, or per bot only? | **One total** daily credit cap across credit bots (the optional per-bot cap stays). |
| Q4 | Over the credit cap, are the owner's own messages to a credit bot paused too? | **No**: never block the owner's typed prompts to a credit bot; warn only. |
| Q5 | Admin key? | **Not for now**: the transcript estimate is the source; the Admin API path (S6) only "if a key appears". |
| Q6 | How is the key added? | `security add-generic-password -a "$USER" -s anthropic-api-key -T /usr/bin/security -w` (the owner). |
| Q7 | A bot working in a project workspace counts as work? | **Yes**: the session's folder decides (bot home = credit, project workspace = subscription). |
| Q8 | Is a bot automation's session always in the bot home? | Verified at build (2026-12-02): `Hourly sweep` run 84 (bot tony, `runsIn: new`) has `cwd` `~/.orca/bots/tony` on all 147 transcript lines, `entrypoint: orca`; live bot sessions (`lsof -d cwd`) sit in their bot homes. |

**Owner addition (same day): switching is safe by default.** A bot is switched to the key only after
a **helper test** passes: the worker runs the exact helper command, checks the printed key's shape
(`sk-ant-<kind>[NN]-…`, any kind but admin; never logged or kept) and makes one tiny authenticated API call (`GET /v1/models?limit=1`,
no tokens). If a switched bot's helper test later fails, the worker removes that bot's `apiKeyHelper`
(back to the subscription), logs it in `billing-writes.jsonl` and shows it in the panel. Never leave
a bot failing. This replaces S13's "the worker never runs `security … -w`": the worker runs it only
inside the helper test, and the key never leaves that test.

**Owner decision (same day, later): the Keychain item is a setting.** Not a new `anthropic-api-key`
entry: `billingKeychainService` / `billingKeychainAccount`, defaulting to the existing login-keychain
entry `loomwright-studio-api-key` / `api-key`. The helper is `/usr/bin/security find-generic-password
-s <service> -a <account> -w`. That entry was made by another app, so its access list may not include
`/usr/bin/security` and macOS may show an allow dialog: the helper test runs unattended with a short
hard timeout (the child killed; macOS has no `timeout(1)`), and a timeout, a non-zero exit, empty
output or a malformed key is **failed**: the bot stays on (or reverts to) the subscription, the
failure is logged in `billing-writes.jsonl`, and the panel says *Keychain access needs Always Allow
once*. This supersedes Q6 and the Owner steps' `add-generic-password` line.

One verification step remains, written as an AC: S13's live `apiKeySource` check.

**D1, verified 2026-11-30 17:11Z** (after the weekly reset at 17:00Z): the probe's
`rate_limit_event` still reports the window below the 75% warning threshold, as
`unifiedWindows.seven_day.utilization: 0` with `status: "allowed"` and the new `resetsAt`
(1796662800, Mon 07 Dec 17:00Z); the top-level `utilization` is absent then, so the parser reads the
`unifiedWindows` form. Kept as `src/fixtures/budget/probe-live-2026-11-30-after-reset.jsonl`; the
no-window error and fail-open stay for an event without the window. Above the threshold (16:37Z,
weekly 83%) both forms were present (`probe-live-2026-11-30-above.jsonl`).

## Touches (expected, for the build)

```
src/budget.ts                       (new: the pure decision, S1)
src/budget-probe.ts                 (new: parse + baseline, S2)
src/budget-history.ts               (new: history format, attribution, estimates, S9-S10)
src/worker.ts                       (hooks, probe timer, budget.status, settings mirror, worker records)
src/work-panel.tsx, src/work-protocol.ts
src/settings-guard.ts               (protected paths test; refuse unsetting the marker)
cli/src/budget.ts, cli/lib/         (new: fit / estimate / status / record / plan, S10-S11)
hooks/claim-guard/src/              (UserPromptSubmit entry point; PreToolUse work-start check)
hooks/claim-guard/install.sh, lib/
orca-plugin.json                    (settings, agent.launch.before / agent.prompt.before hooks)
docs/BUDGET.md (new), docs/GUARD.md, docs/WORK.md, docs/PROJECTS.md, README.md
```

S13 and S6 (next):

```
src/billing.ts                      (new: effective source, reconcile plan, pure)
src/budget-credit.ts                (new: transcript estimate, Admin API read, S6)
src/worker.ts, src/budget-worker.ts (reconcile trigger, Keychain presence, settings mirror)
src/budget.ts, src/budget-gate.ts   (credit binding for credit bots by cwd)
src/work-panel.tsx, src/budget-view.ts
src/settings-guard.ts               (tests: bot settings and billing-writes.jsonl stay refused)
hooks/claim-guard/src/budget-prompt-core.ts (a credit bot known by cwd)
orca-plugin.json                    (billingBotChat, billingBotsOnSubscription)
docs/BUDGET.md, docs/GUARD.md
```
