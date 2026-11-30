// What the Work panel's budget strip says (docs/BUDGET.md "The Work panel"; requirement S4, S8,
// S11, D11, D12), from `budget.status`. Pure text, so the panel only lays it out.
import { localClock, localStamp, pct } from './budget'
import type { BudgetStatus } from './budget-protocol'

export type BudgetAlert = { tone: 'danger' | 'warning' | 'neutral'; text: string }
export type BudgetView = {
  /** Over, floor, stale and probe trouble: shown first, above the Work panel's own warnings. */
  alerts: BudgetAlert[]
  /** The numbers: today, caps, week, reading age. */
  lines: string[]
  /** Setup notes: install, bots without the marker, the temporary scripts, plans. */
  notes: string[]
}

function usd(n: number): string {
  return `$${n.toFixed(2)}`
}

export function budgetView(s: BudgetStatus): BudgetView {
  const d = s.decision
  const tz = d.timezone
  const alerts: BudgetAlert[] = []
  const lines: string[] = []
  const notes: string[] = []

  if (!s.settings.enabled) {
    lines.push('Daily budget off.')
  } else if (d.verdict === 'allow-stale' || d.today === null || d.weekly === null) {
    const why = s.warnings[0] ?? d.warning ?? 'no fresh usage reading'
    alerts.push({ tone: 'warning', text: `${why.replace(/budget not enforced$/, 'the budget is not being enforced')}.`.replace(/\.\.$/, '.') })
  } else {
    if (d.binding === 'daily' && d.resumeAt !== null) {
      alerts.push({
        tone: 'danger',
        text: `Daily budget reached: new unattended work paused until ${localClock(d.resumeAt, tz)} ${tz} (today ${pct(d.today)} of weekly, cap ${pct(d.cap)}${d.capMode === 'adaptive' && d.capAdaptive !== null ? ' adaptive' : ''}). Your own prompts still run.`
      })
    } else if (d.binding === 'weekly-floor') {
      alerts.push({
        tone: 'danger',
        text: `Weekly usage at ${pct(d.weekly)}: new unattended work paused until the week resets${d.resetsAt !== null ? ` (${localStamp(d.resetsAt, tz)})` : ''}.`
      })
    } else if (d.binding === 'credit' && d.credit) {
      alerts.push({ tone: 'danger', text: `Daily credit cap reached (${usd(d.credit.spentUsd)} of ${usd(d.credit.capUsd)}): new unattended work paused. Your own prompts still run.` })
    }
    for (const w of s.warnings) alerts.push({ tone: 'warning', text: w })

    const adaptive = d.capAdaptive !== null ? `adaptive ${pct(d.capAdaptive)}` : 'adaptive unknown (no reset time)'
    const caps = `cap ${pct(d.capFlat)} flat · ${adaptive}, ${d.capMode === 'adaptive' && d.capAdaptive !== null ? 'adaptive' : 'flat'} enforces`
    const parts = [
      `Today ${pct(d.today)} of weekly (${caps})`,
      `weekly ${pct(d.weekly)}${s.settings.weeklyFloorPercent >= 100 ? '' : ` (floor ${pct(d.floor)})`}`
    ]
    if (d.day) {
      parts.push(
        d.day.daysLeft !== null
          ? `budget day ${Math.max(1, 8 - d.day.daysLeft)} of 7, next starts ${localClock(d.day.end, tz)}`
          : `day ends ${localClock(d.day.end, tz)} (local midnight)`
      )
    }
    if (d.resetsAt !== null) parts.push(`week resets ${localStamp(d.resetsAt, tz)}`)
    if (d.readingAgeMin !== null) parts.push(`read ${d.readingAgeMin} min ago`)
    lines.push(`${parts.join(' · ')} (${tz})`)
    if (d.capMode === 'flat') lines.push('Recommended: the adaptive cap (Settings → Loomwright → Daily cap mode) carries unused budget forward so the week cannot run dry before the reset.')
  }

  if (d.credit) lines.push(`Credits today ${usd(d.credit.spentUsd)} of ${d.credit.capUsd > 0 ? usd(d.credit.capUsd) : 'no cap'} (${d.credit.source})`)
  else if (s.settings.creditDailyUsd === 0) lines.push(`Credit cap: suggested ${usd(d.creditSuggestion.usdPerDay)}/day (${d.creditSuggestion.note}); not enforced until set.`)
  if (s.probeCost) lines.push(`Usage probe: ${s.probeCost.probes} today, ${usd(s.probeCost.usd)} notional.`)

  if (s.promptGateInstalled === false) notes.push('Budget prompt gate not installed: bots, structured workers and claude -p are not gated. Run hooks/claim-guard/install.sh from a plain terminal.')
  for (const bot of s.botsWithoutMarker ?? []) notes.push(`Budget does not gate bot ${bot} yet: add "LOOMWRIGHT_UNATTENDED": "bot" to its .claude/settings.local.json env (plain terminal).`)
  if (s.temp?.probeRecent) notes.push('Temporary usage-budget probe still scheduled (double probe cost).')
  for (const a of s.tempAutomations) notes.push(`Temporary scripts still in use: ${a.name}${a.enabled ? '' : ' (disabled)'}. Remove: ${a.removal}`)
  for (const p of s.plan) notes.push(`Queued by run ${p.runId}: ${p.queued.join(', ')} (${p.reason})`)
  return { alerts, lines, notes }
}

/** The import offer (S8), when the temporary scripts left a cap that differs from the setting. */
export function importOffer(s: BudgetStatus): string | null {
  const t = s.temp
  if (!t || t.dailyPercent === null) return null
  // Offer while the cap differs, or while there is a current baseline and no reading of our own.
  if (t.imported && !(t.baseline !== null && s.decision.today === null)) return null
  return `Import cap ${t.dailyPercent}%${t.baseline !== null ? ` and today's baseline ${t.baseline}` : ''} from the temporary scripts (${t.dir})?`
}
