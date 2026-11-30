// The daily usage budget's panel <-> worker contract (kept apart from src/protocol.ts; interfaces
// merge). docs/BUDGET.md.
import type { BudgetDecision, BudgetSettings, BudgetState } from './budget'

export type BudgetStatus = {
  /** The S1 decision for `kind: 'status'`: what unattended new work would get now. */
  decision: BudgetDecision
  /** The effective settings (live from Orca's settings, bounds applied). */
  settings: BudgetSettings
  /** The cache's last probe and its error (the probe's own, or why the cache is unusable). */
  probedAt: string | null
  error: string | null
  /** The probe's own notional cost today. */
  probeCost: BudgetState['probeCost'] | null
  /** This worker's last probe attempt: when, and what came of it. */
  lastRun: { at: number; why: string } | null
  /** Set when the plugin store is ambiguous or absent: nothing is probed or enforced. */
  storeError: string | null
  /** Fail-open, probe-error, settings and mirror warnings, most important first. */
  warnings: string[]
  refreshedAt: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Read-only: the budget decision from the cached reading and the live settings. Never runs
     *  the probe. */
    'budget.status': { input: undefined | Record<string, never>; output: BudgetStatus }
  }
}
