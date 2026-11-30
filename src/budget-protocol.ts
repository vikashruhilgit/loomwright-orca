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
  /** S11: what planners queued in today's budget day (`budget plan` lines), newest last. */
  plan: { at: string; runId: string; queued: string[]; reason: string }[]
  /** S8: the temporary scripts' folder, read only: the cap and today's baseline it would import. */
  temp: { dir: string; dailyPercent: number | null; baseline: number | null; probeRecent: boolean; imported: boolean } | null
  /** S8: automations that still use the temporary scripts (by name), each with its removal command. */
  tempAutomations: { id: string; name: string; enabled: boolean; removal: string }[]
  /** S3: bots whose settings lack LOOMWRIGHT_UNATTENDED (names only); null when not checked. */
  botsWithoutMarker: string[] | null
  /** Whether ~/.claude/settings.json runs the budget's prompt gate; null when unknown. */
  promptGateInstalled: boolean | null
  refreshedAt: number
}

export type BudgetImportResult = { imported: boolean; dailyPercent: number | null; seeded: boolean; why: string }

declare module 'orca' {
  interface PluginRequests {
    /** Read-only: the budget decision from the cached reading and the live settings. Never runs
     *  the probe. */
    'budget.status': { input: undefined | Record<string, never>; output: BudgetStatus }
    /** The owner's answer to the import offer: `accept: true` sets budgetDailyPercent from the
     *  temporary scripts' DAILY_CAP and seeds today's baseline when it is current; anything else
     *  changes nothing. The temporary folder is never written. */
    'budget.import': { input: { accept?: boolean } | undefined; output: BudgetImportResult }
  }
}
