// `budget.status` answers for the Work panel's tests: the real decision over a cache fixture.
import { decide, DEFAULT_BUDGET_SETTINGS, type BudgetSettings, type BudgetState } from '../budget'
import type { BudgetStatus } from '../budget-protocol'

export const BUDGET_NOW = Date.parse('2026-11-30T16:30:00Z') // 22:00 IST
export const BUDGET_TZ = 'Asia/Kolkata'

export function budgetCache(u: number, d: number, over: Partial<BudgetState> = {}): BudgetState {
  return {
    v: 1,
    probedAt: '2026-11-30T16:24:00Z',
    ok: true,
    utilization: u,
    resetsAt: '2026-12-06T17:00:00Z',
    window: 'seven_day',
    dayStart: { date: '2026-11-30', timezone: BUDGET_TZ, utilization: d, at: '2026-11-29T18:00:00Z', why: 'new budget day' },
    lastGoodAt: '2026-11-30T16:24:00Z',
    error: null,
    credit: null,
    probeCost: { date: '2026-11-30', usd: 0.063, probes: 9 },
    ...over
  }
}

export function budgetStatus(state: BudgetState | null | string, over: Partial<BudgetStatus> = {}, settingsOver: Partial<BudgetSettings> = {}): BudgetStatus {
  const settings = { ...DEFAULT_BUDGET_SETTINGS, timezone: BUDGET_TZ, ...settingsOver }
  const decision = decide({ now: BUDGET_NOW, state, settings, kind: 'status', attended: false })
  const s = typeof state === 'object' && state ? state : null
  return {
    decision,
    settings,
    probedAt: s?.probedAt ?? null,
    error: s?.error ?? null,
    probeCost: s?.probeCost ?? null,
    lastRun: null,
    storeError: null,
    warnings: decision.warning ? [decision.warning] : [],
    plan: [],
    temp: null,
    tempAutomations: [],
    botsWithoutMarker: [],
    promptGateInstalled: true,
    refreshedAt: BUDGET_NOW,
    ...over
  }
}
