// What the Work panel's billing section says (docs/BUDGET.md "Billing source per bot"; requirement
// S13 and the owner's safe-by-default addition), from `billing.status`. Pure text.
import type { BillingStatus } from './billing-protocol'

export type BillingAlert = { tone: 'danger' | 'warning'; text: string }
export type BillingRow = { bot: string; source: string; detail: string; warnings: string[] }
export type BillingView = { alerts: BillingAlert[]; rows: BillingRow[]; notes: string[] }

/** Reverts shown as alerts for this long. */
export const REVERT_ALERT_MS = 24 * 3_600_000

export function billingView(s: BillingStatus): BillingView {
  const alerts: BillingAlert[] = []
  const notes: string[] = []
  const st = s.state
  if (s.error) alerts.push({ tone: 'warning', text: `Billing: ${s.error}` })
  if (!st) {
    notes.push('Billing per bot: not reconciled yet.')
    return { alerts, rows: [], notes }
  }
  for (const r of st.reverts) {
    const at = Date.parse(r.at)
    if (Number.isFinite(at) && s.refreshedAt - at <= REVERT_ALERT_MS) alerts.push({ tone: 'danger', text: `Bot ${r.bot} moved back to the subscription at ${r.at}: ${r.why}.` })
  }
  for (const w of st.warnings) alerts.push({ tone: 'warning', text: w })
  const rows: BillingRow[] = st.bots.map((b) => ({
    bot: b.name,
    source: b.label,
    detail: b.helper === 'ours' ? 'apiKeyHelper set by the plugin' : b.helper === 'foreign' ? 'its own apiKeyHelper' : 'no apiKeyHelper',
    warnings: b.warnings
  }))
  if (!st.keyPresent) notes.push('No API key in the Keychain (service anthropic-api-key): every bot runs on the subscription. Add one from a plain terminal: security add-generic-password -a "$USER" -s anthropic-api-key -T /usr/bin/security -w')
  else if (st.test) notes.push(`API key helper test ${st.test.result} at ${st.test.at}: ${st.test.why}.`)
  return { alerts, rows, notes }
}
