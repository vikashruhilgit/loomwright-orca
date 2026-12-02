// Billing source per bot: the panel <-> worker contract (docs/BUDGET.md "Billing source per bot").
import type { BillingSettings, BillingState, WriteLine } from './billing'
import type { CreditCap } from './billing-credit'

export type BillingStatus = {
  /** What the last reconcile found (the state file); null before the first. */
  state: BillingState | null
  /** The effective billing settings. */
  settings: BillingSettings
  /** The last writes to bot homes, newest last. */
  writes: WriteLine[]
  /** The enforced credit caps now (live settings): the total across credit bots (Q2, Q3), the
   *  optional per-bot one (0 = none), and when a pause would end (next local midnight). */
  creditCap: { total: CreditCap; perBotUsd: number; resumeAt: number; timezone: string; today: string }
  /** The last reconcile's failure, or why the store could not be read. */
  error: string | null
  refreshedAt: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Read-only: the last reconcile's view. Never reconciles and never writes (S13: no request
     *  triggers the bot-home writer). */
    'billing.status': { input: undefined | Record<string, never>; output: BillingStatus }
  }
}
