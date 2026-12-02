// What the Work panel's billing section says (docs/BUDGET.md "Billing source per bot"; requirement
// S13 and the owner's safe-by-default addition), from `billing.status`. Pure text.
import { ALWAYS_ALLOW, helperCommand } from './billing'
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
  const k = s.settings.keychain
  if (st.keyPresent && st.test?.result === 'failed' && st.test.why.includes(ALWAYS_ALLOW)) {
    alerts.push({
      tone: 'warning',
      text: `${ALWAYS_ALLOW}: the Keychain item ${k.service} (account ${k.account}) was made by another app, so macOS asks before /usr/bin/security reads it. From a plain Terminal run \`${helperCommand(k)} >/dev/null\` and click Always Allow. Until then every bot stays on the subscription.`
    })
  }
  for (const w of st.warnings) alerts.push({ tone: 'warning', text: w })
  const rows: BillingRow[] = st.bots.map((b) => ({
    bot: b.name,
    source: b.label,
    detail: b.helper === 'ours' ? 'apiKeyHelper set by the plugin' : b.helper === 'foreign' ? 'its own apiKeyHelper' : 'no apiKeyHelper',
    warnings: b.warnings
  }))
  if (!st.keyPresent) notes.push(`No Keychain item ${k.service} (account ${k.account}): every bot runs on the subscription. The item is set in Settings → Loomwright (billingKeychainService, billingKeychainAccount).`)
  else if (st.test) notes.push(`API key helper test ${st.test.result} at ${st.test.at}: ${st.test.why}.`)
  return { alerts, rows, notes }
}
