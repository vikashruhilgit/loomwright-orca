// Taking over from the temporary scripts in ~/.local/share/usage-budget (docs/BUDGET.md
// "Migration"; requirement S8, D8). Pure: the worker reads the folder (read only, never writes it)
// and lists automations; this file parses what it read and says what to offer and what to remove.
import { budgetDay, localDate, type BudgetState, type DayStart } from './budget'

export const TEMP_DIR_NAME = '.local/share/usage-budget'

/** What the temporary scripts left: the cap and, when it is still today's, the day baseline. */
export type TempBudget = {
  dir: string
  /** `DAILY_CAP` from `config`, as a percent (0.15 → 15); null when absent or unreadable. */
  dailyPercent: number | null
  /** `state.json`'s day baseline, epoch ms and utilization; null when absent. */
  dayStart: { at: number; utilization: number } | null
  resetsAt: number | null
}

/** `config` (shell `KEY=value` lines) and `state.json` text to what can be imported. */
export function parseTempBudget(dir: string, configText: string | null, stateText: string | null): TempBudget | null {
  if (configText === null && stateText === null) return null
  let dailyPercent: number | null = null
  for (const line of (configText ?? '').split('\n')) {
    const m = /^\s*DAILY_CAP\s*=\s*["']?([0-9.]+)["']?\s*(#.*)?$/.exec(line)
    if (m) {
      const cap = Number(m[1])
      if (Number.isFinite(cap) && cap > 0 && cap <= 1) dailyPercent = Math.round(cap * 100)
    }
  }
  let dayStart: TempBudget['dayStart'] = null
  let resetsAt: number | null = null
  try {
    const s = stateText ? (JSON.parse(stateText) as Record<string, unknown>) : {}
    const ts = typeof s.day_start_ts === 'number' ? s.day_start_ts * 1000 : null
    const u = typeof s.day_start_utilization === 'number' ? s.day_start_utilization : null
    if (ts !== null && u !== null) dayStart = { at: ts, utilization: u }
    if (typeof s.resetsAt === 'number') resetsAt = s.resetsAt * 1000
  } catch {
    // An unreadable state.json: nothing to seed.
  }
  return { dir, dailyPercent, dayStart, resetsAt }
}

/** The day baseline to seed, only when the temp baseline was taken in today's budget day (D10;
 *  local midnight in `timezone` when no reset is known). */
export function seedableDayStart(temp: TempBudget, now: number, resetsAt: number | null, timezone: string): DayStart | null {
  if (!temp.dayStart) return null
  const day = budgetDay(now, resetsAt ?? temp.resetsAt, timezone)
  if (temp.dayStart.at < day.start || temp.dayStart.at > now) return null
  return {
    date: localDate(now, timezone),
    timezone,
    utilization: temp.dayStart.utilization,
    at: new Date(temp.dayStart.at).toISOString(),
    why: 'imported from the temporary usage-budget scripts'
  }
}

/** The cache with an imported baseline, or a new cache holding only it (no reading: fails open
 *  until the first probe, which keeps the baseline while it is still today's). */
export function withImportedDayStart(prev: BudgetState | null, dayStart: DayStart): BudgetState {
  const base: BudgetState = prev ?? {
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
  return { ...base, dayStart }
}

/** Automations that still use the temporary scripts (D8), by name: Hourly sweep, PR #1060's, and
 *  any whose name is about the usage budget or its probe. Orca's automation.list does not return
 *  prechecks, so names are all there is. `sys-keeper-watch`, which D8 also names, is left out: on
 *  this Mac its precheck is sys-keeper's own check.sh (verified 2026-11-30), and clearing it would
 *  remove a real check. */
export function tempAutomations<T extends { id: string; name: string; enabled: boolean }>(automations: readonly T[]): (T & { removal: string })[] {
  const known = (name: string) =>
    /^hourly sweep\b/i.test(name) || /#?1060\b/.test(name) || /usage[- ]budget|usage probe/i.test(name)
  return automations
    .filter((a) => known(a.name))
    .map((a) => ({
      ...a,
      removal: /usage[- ]budget|usage probe/i.test(a.name) && !/^hourly sweep\b/i.test(a.name)
        ? `orca automations edit ${a.id} --disabled   # then, after a day: orca automations remove ${a.id}`
        : `orca automations edit ${a.id} --precheck ""   # removes its --precheck …/usage-ok.sh; check with: orca automations show ${a.id}`
    }))
}

/** Bots whose `.claude/settings.local.json` `env` lacks the unattended marker (S3): names only. */
export function botsWithoutMarker(bots: readonly { name: string; envNames: readonly string[] | null }[]): string[] {
  return bots.filter((b) => !(b.envNames ?? []).includes('LOOMWRIGHT_UNATTENDED')).map((b) => b.name).sort()
}

/** The temp scripts' last probe time, for the double-probe warning. */
export function tempProbeRecent(stateText: string | null, now: number, withinMs: number): boolean {
  try {
    const ts = stateText ? (JSON.parse(stateText) as { ts?: unknown }).ts : null
    return typeof ts === 'number' && now - ts * 1000 <= withinMs
  } catch {
    return false
  }
}

