# Requirement: daily usage budget

Status: **requirement only**. No code yet. Written 2026-11-30 with Loomwright's `/product-owner`.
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

**Success:** on a normal day, new agent work stops starting once today's share of the weekly limit
reaches the cap, work already running finishes and pushes, and everything resumes on its own after
local midnight. The owner sees today's numbers in the Work panel and changes the cap in Settings.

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
  - **Global plugin settings** live in `orca-plugin.json` `contributes.settings` (`holderId`,
    `leaseMinutes`, …); secrets in the plugin's encrypted secrets file (`secrets.get/set`).
  - **Work panel** ([WORK.md](../WORK.md)): warnings first, then per-project cards; read-only.
  - **Orca host hooks** (from `orca plugin types`, host API): `agent.launch.before` (deny an agent
    CLI start in a terminal from any launcher: new tab, workspace create, CLI, automation,
    orchestration), `agent.prompt.before` (deny a prompt Orca submits: launch prompt, orchestration
    dispatch, `orca terminal send`; a prompt a person types is never hooked), `agent.tool.before`
    (already used), and `automation.list` / `automation.update` (enable/disable, needs consent for
    automations the plugin did not create).

### Assumption check

- [x] Verified: the subscription reading exists (`rate_limit_event.rate_limit_info` from a headless
  `claude -p … --output-format stream-json`: `seven_day` `utilization` 0.81, `resetsAt`), the
  shared-pure-code pattern, the store resolver, plugin settings and secrets, the Orca hooks above.
- [!] Prerequisites (carried as open questions, not invented): whether the probe still returns
  `seven_day` utilization when usage is **below** its warning threshold (Q1); whether
  `agent.launch.before` / `agent.prompt.before` reach Orca **structured** sessions (chat, structured
  workers, bots) or only terminal agents (Q2); the credit source when only a plain API key exists (Q6).
- [!] Architecture conflicts: none. One tension, resolved by S3's ACs: a `PreToolUse` block would
  stop **running** work, which the owner wants to finish; so `PreToolUse` refuses only commands that
  *start* new work, never ordinary tool calls.
- [!] House-rule conflicts: none (no rules in this repo).
- [!] Missing proof / contract changes / unproven defects: none. Every story names a proof below;
  the only contract change (new `budget.status` request, new settings keys) is stated in its AC.

The product-owner soft gate could not be put to the owner here (this ran as a dispatched worker with
no question tool). The coordinator's task asked for the requirement with open questions listed
explicitly, so the flags above are recorded as **Open questions**, not answered.

## Terms

| Term | Meaning |
| --- | --- |
| weekly utilization `u` | The subscription's `seven_day` window, 0..1, as the API reports it. |
| day baseline `d` | `u` at the start of the local day (see staleness and baseline rules). |
| today's use | `u - d`, a share of the **weekly** limit (0.032 = 3.2% of weekly). |
| daily cap `c` | Setting, default 0.15. Today is over when `u - d >= c`. |
| credit spend | API-key dollars spent in the local day. Only when a key is configured (S6). |
| new work | Starting an agent: a new `/automate` run or item session, Launch Pad, an orchestration worker, an automation run, an Orca-submitted agent prompt, a new unattended `claude -p`. |
| running step | A turn or tool sequence already in progress; it is never cut off by the budget. |

---

## User stories

### S1: One pure budget decision (MVP)

**As** the plugin and the Claude Code hook, **I want** one pure function that turns the cached
reading, the settings and the clock into allow / pause, **so that** every enforcement point agrees
and none of them calls `claude` or the API.

**Decision function** (pure, synchronous, no I/O; lives in `src/` and is compiled into the hook's
`lib/` like `src/guard.ts`):

Inputs:

| Input | Type | From |
| --- | --- | --- |
| `now` | epoch ms | caller's clock |
| `state` | `BudgetState \| null` (below), or a parse error string | the cache file |
| `settings` | `BudgetSettings` (S5) | plugin settings, mirrored for the hook (S5 AC) |
| `kind` | `'new-work' \| 'tool' \| 'status'` | caller: launch / prompt / work-starting command, an ordinary tool call, a panel read |

Output (`BudgetDecision`):

| Field | Meaning |
| --- | --- |
| `verdict` | `allow`, `pause`, or `allow-stale` (fail-open) |
| `reason` | one line, shown to the agent or owner, e.g. `daily budget reached: today 15.2% of weekly used, cap 15% (weekly 84%); new work resumes 00:00 Asia/Kolkata` |
| `today`, `cap`, `weekly`, `resetsAt` | numbers for the panel (null when unknown) |
| `credit` | `{ spentUsd, capUsd, source }` or null when no key is configured |
| `resumeAt` | next local midnight in `settings.timezone` (epoch ms), when paused |
| `warning` | set when fail-open or a probe error: `no fresh usage reading (last 47 min ago): budget not enforced` |
| `stale` | boolean |

#### Acceptance criteria
- [ ] Given `u=0.90, d=0.76, c=0.15`, when decided for `new-work`, then `allow` (today 14%).
- [ ] Given `u=0.91, d=0.76, c=0.15`, when decided for `new-work`, then `pause` with `resumeAt` = next
  00:00 in the configured timezone, and the reason names today %, cap %, weekly % and the resume time.
- [ ] Given an over-cap state, when decided for `kind: 'tool'`, then `allow` (running steps finish).
- [ ] Given `state` is null, unparseable, or its last good reading is older than the staleness limit
  (S2), when decided for any kind, then `allow-stale` with `warning` set (fail-open, S7).
- [ ] Given the credit cap is configured and `spentUsd >= capUsd`, when decided for `new-work`, then
  `pause` with a reason naming the credit numbers; given no key configured, then `credit` is null and
  never pauses.
- [ ] Given `settings.enabled === false`, then always `allow` with no warning.
- [ ] Floating-point edge: `u - d` equal to `c` within 1e-9 counts as reached (the temporary
  `usage-ok.sh` uses `(u - d + 1e-9) < c` for "under").
- [ ] The function imports nothing from Node or Orca (checked like `src/claim.ts`), and the hook's
  compiled copy cannot drift (`hooks/claim-guard/build.sh --check` covers it).

#### Non-goals
- Measuring usage per project, per bot or per model. Pausing work already running.

---

### S2: A probe that refreshes the cached reading (MVP)

**As** the owner, **I want** a scheduled probe to read the subscription's weekly utilization and
write it to a cache in the plugin's store, **so that** the decision has a fresh number without any
per-call API cost.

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
  "credit": { "date": "2026-11-30", "spentUsd": 0, "source": "admin-api" | "local-usage" | null, "readAt": "…", "error": null }
}
```

**Baseline rules** (carried from `usage-probe.sh`, timezone now a setting):
1. No previous baseline: `dayStart.utilization = u`.
2. A probe after the previous `resetsAt`: baseline 0 (new week).
3. A probe on a new local date in `settings.timezone`: baseline = current `u`.
4. `u` lower than the baseline (an early or unannounced reset): baseline 0.
5. The timezone setting changed: the baseline is kept until the next local midnight in the new zone.

**Staleness rule:** a reading is fresh when `now - lastGoodAt <= staleAfterMinutes` (setting, default
30, at least 2 × probe interval). A failed probe keeps the last good reading, sets `ok:false`,
`error`, and does **not** move `lastGoodAt`, so repeated failures turn stale and the decision fails
open (S7).

#### Acceptance criteria
- [ ] Given a stream-json fixture with `rate_limit_event` `seven_day` utilization 0.81, when the probe
  parses it, then the cache holds `utilization: 0.81` and `resetsAt` as ISO time. Fixtures cover both
  shapes the temp script accepts (`unifiedWindows.seven_day` and `rateLimitType: "seven_day"`).
- [ ] Given each baseline rule 1-5, when the probe runs at the matching clock, then `dayStart` is as
  stated, with `why`. Midnight is computed in the configured IANA timezone, DST included.
- [ ] Given the probe call fails, times out (90 s) or has no `seven_day` utilization, then the previous
  reading is kept, `ok:false`, `error` set, `lastGoodAt` unchanged; the probe never exits non-zero
  in a way that disables its schedule.
- [ ] The probe runs on its own schedule (default every 15 min, setting `probeMinutes`, 5..60), from
  the plugin worker or an Orca automation the plugin creates, never from a tool call or a prompt.
- [ ] Two probes at once cannot interleave writes (lock or rename-wins; a test runs two).
- [ ] Each probe is the minimal call (Haiku, `--max-turns 1`, `--no-session-persistence`), and the
  panel shows its cost per day (~96 × ~$0.007 notional at 15 min).
- [ ] The probe's own call is not refused by the budget (it is not `new-work`).

#### Non-goals
- Reading the status line's `rate_limits` (interactive TUI only); see Later L2.

---

### S3: Pause new work at the cap, let running work finish (MVP)

**As** the owner, **I want** new agent work refused once today's budget is reached, while running
steps finish and push, **so that** the rest of the week keeps its share without losing work in flight.

**Enforcement points:**

| Point | Covers | `kind` | On `pause` |
| --- | --- | --- | --- |
| Plugin `agent.launch.before` | any agent CLI start in an Orca terminal: new tab, workspace create, CLI, automation, orchestration worker | `new-work` | `{ deny: reason }` |
| Plugin `agent.prompt.before` | prompts Orca submits: launch prompts, orchestration dispatches, `orca terminal send` | `new-work` | `{ deny: reason }` |
| Claude Code `UserPromptSubmit` hook (same installed hook checkout as claim-guard) | every Claude Code session on the Mac: Orca chat / structured workers, bots, plain `claude`, `claude -p` | `new-work` | `{"decision":"block","reason":…}` (the documented command-hook shape, not `{ok:false}`) |
| Claude Code `PreToolUse` (existing claim-guard entry) and plugin `agent.tool.before` | only commands that **start** new work: `orca orchestration worker-start`, `orca automations run`, `claude -p …` / `claude --agent …` spawns, Loomwright `/automate`, `/autonomous`, `/launch-pad`, `/supervisor` launches through their runner scripts | `new-work` for those commands, `tool` for everything else | deny with reason |
| Orca automations (scheduled) | covered by `agent.launch.before`; the plugin may additionally disable its own probe-listed automations | — | skipped run |

#### Acceptance criteria
- [ ] Given today is over the cap, when an automation, Launch Pad or `orca orchestration worker-start`
  tries to start an agent in a terminal, then `agent.launch.before` denies it with the reason, and
  Orca shows that reason.
- [ ] Given over the cap, when Orca dispatches a prompt to an agent, then `agent.prompt.before`
  denies it with the reason.
- [ ] Given over the cap, when a bot or a `claude -p` session receives a new prompt, then the
  `UserPromptSubmit` hook blocks it with `decision: block` and the reason; verified on a real
  session as GUARD.md's live table does (the `ok:false` shape is known to block nothing).
- [ ] Given over the cap, when an agent mid-turn runs `git push`, `gh pr create`, tests or any other
  tool, then it is **allowed** (running steps finish and push).
- [ ] Given over the cap, when an agent runs a work-starting command (table above), then it is refused.
- [ ] Given under the cap, nothing above is refused and no hook adds more than a file read (no network,
  no `claude` call; a test asserts the hook does not spawn).
- [ ] Given local midnight in the configured timezone passes and the probe has re-baselined, when new
  work starts, then it is allowed with no owner action. Before the probe runs after midnight, the
  decision uses `resumeAt`: a reading whose `dayStart.date` is not today in that timezone is treated as
  a new day (today = 0), not as over.
- [ ] Given over the cap, the owner's own typed prompt in an Orca chat is handled per Q3 (open).
- [ ] The kill switch: `settings.enabled = false`, or an owner-only env `LOOMWRIGHT_BUDGET=off` at
  session start (a line that sets it is refused, as for `LOOMWRIGHT_CLAIM_GUARD`).

#### Non-goals
- Stopping or killing running sessions or workers (the temp report's `worker-stop` idea is dropped).
- Blocking text or thinking inside a turn already started.

---

### S4: See the budget in the Work panel (MVP)

**As** the owner, **I want** today's numbers at the top of the Work panel, **so that** I know where
the day stands and why work is paused.

**Display** (a budget strip above the warnings, from a new read-only request `budget.status`):

```
Today 3.2% of weekly (cap 15%) · weekly 84% · week resets Mon 07 Dec 22:30 IST · read 6 min ago
Credits today $0.00 of $5.00 (Admin API)                     ← only when a key is configured
```

- Over the cap: the strip turns into the panel's first warning: *Daily budget reached: new work
  paused until 00:00 Asia/Kolkata (today 15.2% of weekly, cap 15%).*
- Stale / probe failing: a warning *No fresh usage reading (last 47 min ago, probe error: …): the
  budget is not being enforced.*
- Disabled: *Daily budget off.*

#### Acceptance criteria
- [ ] Given a fresh under-cap cache, the strip shows today %, cap %, weekly %, week reset (in the
  configured timezone) and reading age, matching the cache to one decimal.
- [ ] Given over-cap, stale, probe-error, disabled and no-cache states, the panel shows the matching
  line above, the over-cap and stale ones in the warnings list, first.
- [ ] `budget.status` returns the S1 `BudgetDecision` (kind `status`) plus the cache's `probedAt` and
  `error`; typed in a protocol file like `src/work-protocol.ts`. It never runs the probe.
- [ ] The panel stays read-only: it writes nothing (the existing "no storage writes" test extended).

---

### S5: Set the cap, timezone and credit limit in Settings (MVP; credit fields with S6)

**As** the owner, **I want** the budget's numbers in the plugin's global Settings, **so that** I
change them without editing files, and agents cannot change them.

**Settings schema** (new keys in `orca-plugin.json` `contributes.settings`; global, not per project):

| Key | Type | Default | Bounds | Meaning |
| --- | --- | --- | --- | --- |
| `budgetEnabled` | boolean | `true` | | Off: always allow, no warning. |
| `budgetDailyPercent` | integer | `15` | 1..100 | Daily share of the weekly subscription limit. |
| `budgetTimezone` | string | `""` | IANA name | Local midnight for the day boundary. Empty: the Mac's zone. |
| `budgetProbeMinutes` | integer | `15` | 5..60 | Probe interval. |
| `budgetStaleMinutes` | integer | `30` | ≥ 2 × probe | Older readings fail open. |
| `budgetCreditDailyUsd` | number | `0` | ≥ 0 | Daily credit cap; 0 = no credit cap. Applies only with a key (S6). |

Keys (`anthropicAdminKey`, optionally `anthropicApiKey`) go in the plugin's **secrets**, never in
settings or the cache.

#### Acceptance criteria
- [ ] Given a value out of bounds or an unknown timezone, Settings refuses it (or the worker clamps it
  and the panel says so); the decision never runs with an invalid timezone (falls back to the Mac's
  zone with a warning).
- [ ] Given the owner changes the cap, then the next decision uses it with no probe needed (the cap is
  read from settings, not copied into the cache as the temp script does).
- [ ] The hook cannot call Orca's settings API, so the worker mirrors the effective budget settings
  into `<plugin store>/usage-budget-settings.json` on start and on every change; the hook reads that.
  Missing or unreadable mirror: defaults, with the panel warning.
- [ ] Agents are refused writes to both files and to Orca's settings (already true: the store folder
  and Orca's profile DB are protected by rule 3, [GUARD.md](../GUARD.md#settings-files-rule-3)); a test
  pins `usage-budget.json` and `usage-budget-settings.json` as protected paths.

---

### S6: Daily credit cap for API-key spend (Later, behind its source)

**As** the owner, **I want** a daily dollar cap on API credit spend when a key is configured, **so
that** API-key work cannot run up an unbounded bill.

**Credit-cap source:**
- With a **Console admin key** (`sk-ant-admin…`) in the plugin's secrets: the probe reads today's
  cost from Anthropic's Usage & Cost Admin API (exact endpoint, bucket granularity and lag to be
  verified at build) and writes `credit.spentUsd`, `source: "admin-api"`.
- With only an **API key**: source per Q6 (open).
- With neither: `credit` is null; the credit cap never applies and the panel shows no credit line.
- Today, on the subscription, org overage is disabled (`overageStatus: rejected`), so Claude Code
  sessions on the subscription spend no credits.

#### Acceptance criteria
- [ ] Given no key in secrets, then no credit line, no credit pause, and no credit read is attempted.
- [ ] Given an admin key and `budgetCreditDailyUsd = 5`, when the read reports $5.01 today, then
  `new-work` pauses with the credit reason; tool calls are allowed.
- [ ] Given the credit read fails or is stale, then the credit part fails open with its own warning,
  independent of the subscription part.
- [ ] The key never appears in the cache, logs, panel or a reason string (test greps for `sk-ant-`).

#### Priority: Later
**Rationale:** no credits are spent by Claude Code sessions today, and which bots, CI or scripts use
an API key is unverified (report §2). The setting ships in MVP disabled (0) so the schema is stable.

---

### S7: Fail open, visibly (MVP)

**As** the owner, **I want** the budget to allow work when it has no fresh reading, and to say so,
**so that** a broken probe never stops all work silently, and never hides that the cap is off.

#### Acceptance criteria
- [ ] Given no cache, an unparseable cache, an ambiguous or missing plugin store, or a reading older
  than `budgetStaleMinutes`, then every point allows, the decision has `warning`, and the Work panel
  shows it first.
- [ ] Given fail-open in the hook, the hook allows with no block, and writes its warning at most once
  per session (as `systemMessage` / stderr, not as a block), so a stale cache does not spam every tool.
- [ ] Given the hook crashes or node is missing, Claude Code runs the command (infrastructure fails
  open, the same as claim-guard).
- [ ] The fail-open rule is the opposite of the claim guard's fail-closed PR writes on purpose; GUARD.md
  states both side by side.

---

### S8: Replace the temporary scripts (MVP: plan and check; removal is the owner's or Tony's)

**As** the owner, **I want** the shipped budget to take over from `~/.local/share/usage-budget/`
with no gap and no double probing, **so that** the temporary scripts can be removed safely.

**Migration:**
1. On first start, the worker reads (read-only) `~/.local/share/usage-budget/config` (`DAILY_CAP`) and
   `state.json` and, when present, offers in the panel: *Import cap 15% and today's baseline 0.76 from
   the temporary scripts?* Importing sets `budgetDailyPercent` and seeds `dayStart` only when the
   temp `day_start_ts` is today in the configured timezone. The worker never writes to that folder.
2. The panel lists what still uses the temporary gate: Orca automations whose precheck names
   `usage-ok.sh` and the probe automation that runs `usage-probe.sh` (from `automation.list`; the
   precheck itself is not in that result, see Q8).
3. **Removal plan** (owner or Tony, from a plain terminal, after the new probe has a fresh reading and
   the panel shows the strip for a full day):
   - remove `--precheck …/usage-ok.sh` from each listed automation (`orca automations edit <id>`);
   - disable, then delete, the `usage-budget-watch` probe automation;
   - remove any `UserPromptSubmit` hook entry that calls the temp scripts from `~/.claude/settings.json`;
   - delete `~/.local/share/usage-budget/` (or `touch …/DISABLED` first and wait a day).
   Until then both probes may run; the panel shows a warning *temporary usage-budget probe still
   scheduled (double probe cost)*.

#### Acceptance criteria
- [ ] Given the temp folder with `DAILY_CAP=0.20`, when the owner accepts the import, then
  `budgetDailyPercent = 20`; declining changes nothing; the temp folder's sha256s are unchanged after
  either (test on a fixture copy).
- [ ] Given no temp folder, no import offer is shown.
- [ ] Given an automation named or prompting `usage-probe.sh`, the panel lists it under "temporary
  scripts still in use" with the exact removal command, and does not run it.
- [ ] The README and GUARD.md document the removal steps; nothing in the plugin deletes the folder or
  edits those automations.

#### Non-goals
- Removing the temp scripts or editing the owner's automations or `~/.claude/settings.json`.

---

## Hook install (applies to S3, S7)

The `UserPromptSubmit` entry is new in `~/.claude/settings.json`. The settings guard refuses agents
writing that file, so **the owner installs it from a plain terminal** with the claim-guard
`install.sh` (extended to add both entries, with `--dry-run`). `update.sh` then keeps its `lib/`
current. A session that has the old PreToolUse-only install gets no prompt gate until the owner
re-runs install; the panel shows *budget prompt gate not installed* when the entry is missing
(read-only check of `~/.claude/settings.json`).

## Scope

### MVP
| Story | Why |
| --- | --- |
| S1 decision | Everything else calls it. |
| S2 probe + cache | Without a fresh reading the budget is always fail-open. |
| S3 pause new work | The owner's ask. |
| S4 Work panel | The owner must see why work stopped. |
| S5 settings (incl. `budgetCreditDailyUsd`, default 0) | User-settable cap and timezone; stable schema. |
| S7 fail-open | Safety of the whole design. |
| S8 migration (import + list + plan) | Replaces the temp version without a gap. |

### Later
| Item | Why later | Trigger |
| --- | --- | --- |
| S6 credit cap reading | No credit spend today; source for plain API keys undecided (Q6). | An admin key is provisioned, or a bot starts using `ANTHROPIC_API_KEY`. |
| L1 five-hour window | The probe may not report it below threshold (unverified). | Q1 resolved and the owner wants a short-window cap. |
| L2 free readings from interactive status line (`rate_limits.seven_day.used_percentage`) | Only in TUI sessions; reduces probe calls. | Probe cost matters. |
| L3 per-project or per-bot shares | Not asked. | Owner asks. |
| L4 Slack / Orca notification at 80% of the cap | Not asked. | Owner asks. |

### Trade-offs
- `PreToolUse` refuses only work-starting commands, not all tools: running steps can finish, at the
  cost of a session already mid-turn running past the cap.
- Fail open over fail closed: a broken probe never stops all work, at the cost of an unenforced cap
  until someone looks at the panel warning.

## Validation (must pass before merge)

1. **Static — `orca plugin validate . && orca plugin check . && orca plugin test .`, `tsc -p .`,
   `hooks/claim-guard/build.sh --check`, `cli/build.sh --check`** (the repo's CI, `.github/workflows/ci.yml`):
   unit tests for S1 (every AC row, DST midnight), S2 (fixtures, baseline rules, failed probe, two
   writers), S4/S5 (panel states, settings bounds, mirror file), S7, S8 (import on a fixture copy).
2. **Running system — the gate refuses and allows live:** on this Mac, with a temp store
   (`LOOMWRIGHT_GUARD_STORE`) and a cache file set over the cap: an Orca automation run and an
   `orca orchestration worker-start` are denied with the reason; a `claude -p` session's prompt is
   blocked by `UserPromptSubmit` (`hook_blocking_error` in the session log); an agent mid-turn still
   pushes a branch; with the cache made stale, all of them run and the panel shows the warning. The
   real `~/.claude/settings.json` and the temp scripts' folder are unchanged (sha256 before/after),
   as in GUARD.md's live table.
3. **Running system — the probe reads the real window:** one live probe writes `utilization` matching
   `claude -p … stream-json`'s `rate_limit_event`, and the panel strip shows it.

## Open questions (not answered here)

1. **Below-threshold readings.** Does `rate_limit_event` carry `seven_day` utilization when usage is
   under its warning threshold (e.g. just after the weekly reset)? Seen only at 81% (over 75%). If
   not, the probe fails open every morning of a new week. Check after the reset (Mon 22:30 IST).
2. **Structured sessions.** Do `agent.launch.before` / `agent.prompt.before` fire for Orca chat,
   structured workers and bots, or only terminal agents (as `agent.tool.before` does)? If only
   terminals, the `UserPromptSubmit` hook is the only gate for those sessions.
3. **The owner's own prompts.** At the cap, should the owner's typed prompts in Orca chat or plain
   `claude` be blocked too, or only unattended ones? `agent.prompt.before` never sees typed prompts,
   but `UserPromptSubmit` sees all and cannot tell owner from bot by itself.
4. **Continuations.** Is a reply to a running worker (a coordinator answer, a `/review-pr` heal round,
   the next `/automate` queue item inside the same session) a "running step" or "new work"?
5. **Resume rule.** Resume at local midnight even when the week is still nearly spent (e.g. weekly 97%
   with 3 days left), or should the daily cap scale with what is left of the week?
6. **Credit source with a plain API key.** Without an admin key, should spend be estimated from
   session JSONL token usage with a price table (ccusage-style, an estimate), from Claude Code's OTEL
   `claude_code.cost.usage` (Langfuse may drop metrics, unverified), or left uncapped? Which bots,
   CI or scripts use `ANTHROPIC_API_KEY` today is unverified.
7. **Probe host.** Run the probe from the plugin worker's timer (stops when Orca is closed) or as an
   Orca automation the plugin creates (runs while the app runs, appears in the Automations page)?
8. **Finding temp prechecks.** `automation.list` does not return an automation's `--precheck`; the
   panel can match only by name or prompt. Is listing the three known automations (Hourly sweep,
   sys-keeper-watch, PR #1060's) enough?
9. **Default timezone.** Empty = the Mac's zone, or default to `Asia/Kolkata` as the temp scripts do?

## Touches (expected, for the build)

```
src/budget.ts                       (new: the pure decision, S1)
src/budget-probe.ts                 (new: parse + baseline, S2)
src/worker.ts                       (hooks, probe timer, budget.status, settings mirror)
src/work-panel.tsx, src/work-protocol.ts
src/settings-guard.ts               (protected paths test)
hooks/claim-guard/src/              (UserPromptSubmit entry point; PreToolUse work-start check)
hooks/claim-guard/install.sh, lib/
orca-plugin.json                    (settings, agent.launch.before / agent.prompt.before hooks)
docs/GUARD.md, docs/WORK.md, docs/PROJECTS.md, README.md
```
