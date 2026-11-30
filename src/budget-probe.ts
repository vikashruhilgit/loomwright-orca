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
    const windows = info.unifiedWindows as Record<string, Record<string, unknown>> | undefined
    const window = windows && typeof windows === 'object' && windows.seven_day ? windows.seven_day : info.rateLimitType === 'seven_day' ? info : null
    const u = window ? finite(window.utilization) : null
    if (window && u !== null) found = { utilization: u, resetsAt: resetMs(window.resetsAt) }
  }
  if (found) return { ok: true, ...found, costUsd }
  return { ok: false, error: sawEvent ? NO_WINDOW_ERROR : `${NO_WINDOW_ERROR}: no rate_limit_event in the probe output`, costUsd }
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
