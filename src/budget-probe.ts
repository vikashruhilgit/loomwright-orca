// The usage probe's pure half (docs/BUDGET.md; requirement S2): what one minimal headless
// `claude -p` printed (stream-json) → the weekly reading, and the previous cache + that reading →
// the next cache, with the day-baseline rules. No I/O, no Node or Orca import; the plugin
// worker's timer (src/budget-worker.ts) runs the call and writes the file.
import { budgetDay, isoMs, localDate, type BudgetState, type Reading } from './budget'

/** What one probe found. `costUsd` is the call's own notional cost, when the result line says. */
export type ProbeOutcome =
  | { ok: true; utilization: number; resetsAt: number | null; costUsd: number | null }
  | { ok: false; error: string; costUsd: number | null }

/** When the event carries no `seven_day` utilization: the API may report the window only above its
 *  75% warning threshold (D1, verified after the weekly reset; docs/BUDGET.md). */
export const NO_WINDOW_ERROR = 'no seven_day utilization (below warning threshold?)'

/** Good readings kept for attribution (S9): two days at the default 15 min. */
export const READINGS_KEEP_MS = 48 * 3_600_000
export const READINGS_MAX = 400

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** `resetsAt` as the API sends it (epoch seconds, or an ISO string) → epoch ms. */
function resetMs(value: unknown): number | null {
  const n = finite(value)
  if (n !== null) return n < 1e12 ? n * 1000 : n
  if (typeof value === 'string') return isoMs(value)
  return null
}

/** The last `rate_limit_event`'s seven_day reading in stream-json text. Both shapes the temporary
 *  usage-probe.sh accepts: `rate_limit_info.unifiedWindows.seven_day` and
 *  `rate_limit_info` with `rateLimitType: "seven_day"`. */
export function parseProbeOutput(text: string): ProbeOutcome {
  let found: { utilization: number; resetsAt: number | null } | null = null
  let costUsd: number | null = null
  let sawEvent = false
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let raw: { type?: unknown; rate_limit_info?: Record<string, unknown>; total_cost_usd?: unknown }
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    if (raw.type === 'result') costUsd = finite(raw.total_cost_usd) ?? costUsd
    if (raw.type !== 'rate_limit_event' || !raw.rate_limit_info || typeof raw.rate_limit_info !== 'object') continue
    sawEvent = true
    const info = raw.rate_limit_info
    // After the weekly reset the top-level `rate_limit_info` (rateLimitType "seven_day") carries
    // no `utilization`, only `unifiedWindows.seven_day` does (verified 2026-11-30 17:11Z and 17:2xZ:
    // utilization 0, then 0.01). Take the first of the two that has a number.
    const windows = info.unifiedWindows as Record<string, Record<string, unknown>> | undefined
    const unified = windows && typeof windows === 'object' && windows.seven_day && typeof windows.seven_day === 'object' ? windows.seven_day : null
    const topLevel = info.rateLimitType === 'seven_day' ? info : null
    const window = [unified, topLevel].find((w) => w && finite(w.utilization) !== null) ?? null
    if (window) found = { utilization: finite(window.utilization) as number, resetsAt: resetMs(window.resetsAt) ?? resetMs(unified?.resetsAt) ?? resetMs(info.resetsAt) }
  }
  if (found) return { ok: true, ...found, costUsd }
  if (sawEvent) return { ok: false, error: NO_WINDOW_ERROR, costUsd }
  // No event at all: the call's own error result (e.g. "Not logged in") says why, when there is one.
  return { ok: false, error: probeResultError(text) ?? `${NO_WINDOW_ERROR}: no rate_limit_event in the probe output`, costUsd }
}

/** What to do when Claude Code reports no login. In Orca's plugin host the cause was a missing
 *  $USER (Claude Code reads its macOS Keychain login under it; src/child-env.ts now sets it). */
export const AUTH_HINT = 'hint: Claude Code reads its login from the macOS Keychain under $USER; if `claude -p ok` in a terminal also says this, run `claude` and /login'

/** The stream's error `result` line (`is_error: true`), classified: "auth error: …" with a hint
 *  for a missing login, else "result <subtype> (error): …". Null when the stream has no error
 *  result. Reads the stream whatever the exit status was. */
export function probeResultError(text: string): string | null {
  for (const line of text.split('\n').reverse()) {
    if (!line.trim()) continue
    let raw: { type?: unknown; result?: unknown; subtype?: unknown; is_error?: unknown }
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    if (raw.type !== 'result') continue
    if (raw.is_error !== true) return null
    const message = String(raw.result ?? '').trim().slice(0, 200)
    if (/not logged in|please run \/login|invalid api key|oauth token (has )?expired/i.test(message)) return `auth error: ${message} (${AUTH_HINT})`
    return `result ${String(raw.subtype ?? '')} (error): ${message}`
  }
  return null
}

export type ProbeCost = NonNullable<BudgetState['probeCost']>
export type ProbedState = BudgetState

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

/** The next cache after one probe at `now`, the day boundary in `timezone`.
 *
 *  Baseline rules (as usage-probe.sh after the owner's D10):
 *  1. no previous baseline: the baseline is the current `u`;
 *  2. a probe after the previous `resetsAt`: baseline 0 (a new week);
 *  3. a new budget day: the baseline was taken before the current budget day began (24 h days
 *     counted back from `resetsAt`, so at the reset's time of day): baseline = the current `u`.
 *     With no `resetsAt` known, a new local date in `timezone` instead, and a changed zone keeps
 *     the baseline, relabelled, until the next local midnight in the new zone;
 *  4. `u` below the baseline (an early or unannounced reset): baseline 0.
 *  A failed probe keeps the last good reading, sets `ok: false` and `error`, and does not move
 *  `lastGoodAt`, so repeated failures turn stale and the decision fails open. */
export function nextState(prev: ProbedState | null, outcome: ProbeOutcome, now: number, timezone: string): ProbedState {
  const date = localDate(now, timezone)
  const cost: ProbeCost | undefined =
    outcome.costUsd === null && !prev?.probeCost
      ? undefined
      : prev?.probeCost && prev.probeCost.date === date
        ? { date, usd: round6(prev.probeCost.usd + (outcome.costUsd ?? 0)), probes: prev.probeCost.probes + 1 }
        : { date, usd: round6(outcome.costUsd ?? 0), probes: 1 }
  if (!outcome.ok) {
    const base: ProbedState = prev ?? {
      v: 1,
      probedAt: null,
      ok: false,
      utilization: null,
      resetsAt: null,
      window: 'seven_day',
      dayStart: null,
      lastGoodAt: null,
      error: null,
      credit: null,
      readings: []
    }
    return { ...base, probedAt: iso(now), ok: false, error: outcome.error, ...(cost ? { probeCost: cost } : {}) }
  }
  const u = outcome.utilization
  const prevStart = prev?.dayStart ?? null
  const prevReset = isoMs(prev?.resetsAt)
  let baseline = prevStart?.utilization ?? u
  let why = prevStart?.why ?? ''
  let at = prevStart?.at ?? iso(now)
  const rebase = (value: number, reason: string) => {
    baseline = value
    why = reason
    at = iso(now)
  }
  const day = budgetDay(now, outcome.resetsAt ?? prevReset, timezone)
  if (!prevStart) rebase(u, 'first reading')
  else if (prevReset !== null && now >= prevReset) rebase(0, 'weekly reset passed')
  else if (day.basis === 'reset') {
    const taken = isoMs(prevStart.at)
    if (taken === null || taken < day.start) rebase(u, "new budget day (starts at the weekly reset's time of day)")
  } else if (prevStart.timezone && prevStart.timezone !== timezone) {
    // No reset known: keep the number, relabelled to today in the new zone.
    why = `timezone changed from ${prevStart.timezone}; baseline kept until local midnight`
  } else if (prevStart.date !== date) rebase(u, 'new local day (no resetsAt known)')
  if (u + 1e-9 < baseline) rebase(0, 'utilization dropped below the baseline (early reset)')
  const readings: Reading[] = [...(prev?.readings ?? []), { at: iso(now), u }]
    .filter((r) => now - (isoMs(r.at) ?? 0) <= READINGS_KEEP_MS)
    .slice(-READINGS_MAX)
  return {
    v: 1,
    probedAt: iso(now),
    ok: true,
    utilization: u,
    resetsAt: outcome.resetsAt !== null ? iso(outcome.resetsAt) : null,
    window: 'seven_day',
    dayStart: { date, timezone, utilization: baseline, at, why },
    lastGoodAt: iso(now),
    error: null,
    credit: prev?.credit ?? null,
    readings,
    ...(cost ? { probeCost: cost } : {})
  }
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}
