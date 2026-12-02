// A billing.status answer for the billing view and the Work panel tests.
import type { BillingStatus } from '../billing-protocol'

export const BILLING_NOW = Date.parse('2026-12-02T10:00:00Z')
const NOW = BILLING_NOW

export function billingStatus(over: Partial<NonNullable<BillingStatus['state']>> = {}): BillingStatus {
  return {
    state: {
      v: 1,
      writtenAt: '2026-12-02T09:59:00Z',
      keyPresent: true,
      test: { at: '2026-12-02T09:59:00Z', result: 'passed', why: 'the helper printed a key the API accepted (HTTP 200)' },
      bots: [
        { name: 'lw-dev', source: 'api-key', label: 'api-key', helper: 'ours', warnings: [] },
        { name: 'tony', source: 'subscription', label: 'subscription (override)', helper: null, warnings: ['ANTHROPIC_API_KEY in its settings env overrides the helper: this bot does not use the Keychain key'] }
      ],
      warnings: [],
      reverts: [],
      credit: null,
      automationHashes: [],
      ...over
    },
    settings: { botChat: 'api-key', botsOnSubscription: ['tony'], keychain: { service: 'loomwright-studio-api-key', account: 'api-key' } },
    writes: [],
    creditCap: { total: { usd: 5, basis: 'default', note: 'suggested, set your limit' }, perBotUsd: 0, resumeAt: Date.parse('2026-12-03T00:00:00Z'), timezone: 'UTC', today: '2026-12-02' },
    error: null,
    refreshedAt: NOW
  }
}
