// What the Work panel's billing section says (docs/BUDGET.md "Billing source per bot"; requirement
// S13 and the owner's safe-by-default addition), from `billing.status`. Pure text.
import { ALWAYS_ALLOW, helperCommand } from './billing'
import { localClock } from './budget'
import type { BillingStatus } from './billing-protocol'

export type BillingAlert = { tone: 'danger' | 'warning'; text: string }
export type BillingRow = { bot: string; source: string; detail: string; warnings: string[] }
export type BillingView = { alerts: BillingAlert[]; rows: BillingRow[]; notes: string[] }

/** Reverts shown as alerts for this long. */
export const REVERT_ALERT_MS = 24 * 3_600_000

function usd(n: number): string {
  return `$${n.toFixed(2)}`
}

function ageMin(now: number, at: string): number {
  return Math.max(0, Math.round((now - (Date.parse(at) || now)) / 60_000))
}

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
  // The credit cap (S13, Q2-Q4): today's estimate against the enforced total.
  const c = st.credit && st.credit.date === s.creditCap.today ? st.credit : null
  const cap = s.creditCap.total
  const capText = `${usd(cap.usd)} (${cap.basis === 'set' ? 'set in Settings' : `${cap.note}; set budgetCreditDailyUsd to change it`})`
  const until = `${localClock(s.creditCap.resumeAt, s.creditCap.timezone)} ${s.creditCap.timezone}`
  if (c && c.totalUsd + 1e-9 >= cap.usd) {
    alerts.push({ tone: 'danger', text: `Daily credit cap reached: credit bots spent ${usd(c.totalUsd)} of ${capText} today (estimate). Their new unattended work is paused until ${until}; running steps finish and your own prompts to them still run.` })
  }
  for (const e of c?.errors ?? []) alerts.push({ tone: 'warning', text: `Credit estimate: ${e}` })
  const anyCredit = st.bots.some((b) => b.source === 'api-key') || Object.keys(c?.perBot ?? {}).length > 0
  const creditNotes: string[] = []
  if (anyCredit) {
    creditNotes.push(
      `Credit today ${usd(c?.totalUsd ?? 0)} of ${capText}${s.creditCap.perBotUsd > 0 ? `, ${usd(s.creditCap.perBotUsd)} per bot` : ''} · token estimate${c ? `, ${ageMin(s.refreshedAt, c.at)} min old` : ', none yet'}.`
    )
  }
  const rows: BillingRow[] = st.bots.map((b) => ({
    bot: b.name,
    source: b.label,
    detail: [
      b.helper === 'ours' ? 'apiKeyHelper set by the plugin' : b.helper === 'foreign' ? 'its own apiKeyHelper' : 'no apiKeyHelper',
      c?.perBot[b.name] ? `credit today ${usd(c.perBot[b.name].usd)}${s.creditCap.perBotUsd > 0 ? ` of ${usd(s.creditCap.perBotUsd)}` : ''} (estimate)` : null
    ]
      .filter(Boolean)
      .join(' · '),
    warnings: b.warnings
  }))
  if (!st.keyPresent) notes.push(`No Keychain item ${k.service} (account ${k.account}): every bot runs on the subscription. The item is set in Settings → Loomwright (billingKeychainService, billingKeychainAccount).`)
  else if (st.test) notes.push(`API key helper test ${st.test.result} at ${st.test.at}: ${st.test.why}.`)
  notes.push(...creditNotes)
  return { alerts, rows, notes }
}
