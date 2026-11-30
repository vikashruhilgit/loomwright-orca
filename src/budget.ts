// The daily usage budget's one decision (docs/BUDGET.md, docs/requirements/usage-budget.md S1):
// the cached weekly reading, the settings and the clock in; allow / pause / warn / allow-stale out.
// Pure and synchronous: no I/O, no Node or Orca import (budget.test.ts checks), so the plugin
// worker, the Claude Code hook (compiled into hooks/claim-guard/lib) and the `budget` CLI
// (compiled into cli/lib) run the same code and cannot drift. Nothing here calls `claude` or the
// API: the only reading is the cache the plugin worker's probe writes (S2).
//
// Units: utilization, today's use, cap, floor and the remainders are FRACTIONS of the weekly
// limit (0.15 = 15%), as the API reports utilization. The CLI turns them into percents.

/** The cache file in the plugin store (S2), beside storage.json. */
export const BUDGET_STATE_FILE = 'usage-budget.json'
/** The worker's mirror of the effective budget settings, for the hook and the CLI (S5). */
export const BUDGET_SETTINGS_FILE = 'usage-budget-settings.json'
/** Finished units of work and planner lines (S9, S11). */
export const BUDGET_HISTORY_FILE = 'usage-history.jsonl'

/** `u - d` equal to the cap within this counts as reached (the temporary usage-ok.sh's
 *  `(u - d + 1e-9) < c` for "under"); the same for `u` against the floor. */
export const EPSILON = 1e-9

export type CapMode = 'flat' | 'adaptive'

export type BudgetSettings = {
  enabled: boolean
  /** Which daily cap enforces: the flat `dailyPercent`, or the adaptive one (D11). */
  capMode: CapMode
  /** Daily share of the weekly limit, percent (1..100): the flat cap. */
  dailyPercent: number
  /** Pause unattended new work at this weekly utilization, percent (50..100; 100 = off). */
  weeklyFloorPercent: number
  /** IANA zone for display, and for the day boundary only when the week's reset is unknown;
   *  '' = the Mac's zone. */
  timezone: string
  probeMinutes: number
  /** Readings older than this fail open. Always at least 2 × probeMinutes. */
  staleMinutes: number
  /** Daily credit cap across keys, USD; 0 = no cap. */
  creditDailyUsd: number
  /** Default per-bot daily credit cap (S13, Later); 0 = no cap. */
  botCreditDailyUsd: number
  /** The owner's monthly API credit limit, USD, for the suggested daily cap (D12); 0 = unknown. */
  creditMonthlyLimitUsd: number
}

export const DEFAULT_BUDGET_SETTINGS: BudgetSettings = {
  enabled: true,
  capMode: 'flat',
  dailyPercent: 15,
  weeklyFloorPercent: 95,
  timezone: '',
  probeMinutes: 15,
  staleMinutes: 30,
  creditDailyUsd: 0,
  botCreditDailyUsd: 0,
  creditMonthlyLimitUsd: 0
}

/** The plugin settings keys (orca-plugin.json `contributes.settings`) for each field. */
export const BUDGET_SETTING_KEYS: Record<keyof BudgetSettings, string> = {
  enabled: 'budgetEnabled',
  capMode: 'budgetCapMode',
  dailyPercent: 'budgetDailyPercent',
  weeklyFloorPercent: 'budgetWeeklyFloorPercent',
  timezone: 'budgetTimezone',
  probeMinutes: 'budgetProbeMinutes',
  staleMinutes: 'budgetStaleMinutes',
  creditDailyUsd: 'budgetCreditDailyUsd',
  botCreditDailyUsd: 'budgetBotCreditDailyUsd',
  creditMonthlyLimitUsd: 'budgetCreditMonthlyLimitUsd'
}

/** The baseline the probe keeps (S2): `u` at the start of the local day. */
export type DayStart = { date: string; timezone: string; utilization: number; at: string; why: string }

export type CreditReading = {
  date: string
  spentUsd: number | null
  source: 'admin-api' | 'token-estimate' | null
  readAt: string | null
  error: string | null
}

/** One past reading kept for attribution (S9): ISO time and weekly utilization. */
export type Reading = { at: string; u: number }

/** The cache file, format v1 (S2). */
export type BudgetState = {
  v: 1
  probedAt: string | null
  ok: boolean
  utilization: number | null
  resetsAt: string | null
  window: 'seven_day'
  dayStart: DayStart | null
  lastGoodAt: string | null
  error: string | null
  credit: CreditReading | null
  /** Recent good readings, oldest first (bounded by the probe), for attribution. */
  readings?: Reading[]
  /** The probe's own notional cost today (S2: shown in the panel). */
  probeCost?: { date: string; usd: number; probes: number }
}

export type BudgetKind = 'new-work' | 'tool' | 'status'
export type Verdict = 'allow' | 'pause' | 'warn' | 'allow-stale'
export type Binding = 'daily' | 'weekly-floor' | 'credit'

/** One budget day (D10): 24 h counted back from the week's reset, so each starts at the reset's
 *  time of day and the last ends exactly at the reset. `basis: 'midnight'` when the reset is
 *  unknown (local midnight in the configured zone; `daysLeft` then null). */
export type BudgetDay = { start: number; end: number; daysLeft: number | null; basis: 'reset' | 'midnight' }

/** The suggested daily credit cap (D12): display only until the owner sets `creditDailyUsd`. */
export type CreditSuggestion = { usdPerDay: number; basis: 'monthly-limit' | 'default'; note: string }

export type BudgetDecision = {
  verdict: Verdict
  binding: Binding | null
  reason: string
  /** Fractions of the weekly limit; null when unknown. */
  today: number | null
  /** The cap that enforces: `capFlat` or `capAdaptive`, per `capMode`. */
  cap: number
  capMode: CapMode
  capFlat: number
  /** `(1 - weekly at the start of today) / budget days left including today`; null when unknown. */
  capAdaptive: number | null
  /** Today's budget day; null with no reading. */
  day: BudgetDay | null
  weekly: number | null
  floor: number
  remainingToday: number | null
  remainingWeek: number | null
  /** The week's reset, epoch ms. */
  resetsAt: number | null
  credit: { spentUsd: number; capUsd: number; source: string } | null
  /** When paused (or warned): the end of today's budget day for daily, the week's reset for the
   *  floor, the next local midnight for credit (billed by calendar day). */
  resumeAt: number | null
  warning: string | null
  stale: boolean
  /** The zone the day boundary used. */
  timezone: string
  /** Minutes since the last good reading; null with none. */
  readingAgeMin: number | null
  creditSuggestion: CreditSuggestion
}

export type DecideInput = {
  now: number
  /** The parsed cache, null when there is none, or a parse-error string. */
  state: BudgetState | null | string
  settings: BudgetSettings
  kind: BudgetKind
  /** True unless the session is unattended (S3). */
  attended: boolean
  /** Only from `budget fit` (S10); the decision itself does not use it. */
  estimatePct?: number | null
}

// --- Time zones --------------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
    formatters.set(timeZone, f)
  }
  return f
}

/** Whether `zone` is an IANA name this runtime knows. */
export function isValidTimezone(zone: string): boolean {
  if (!zone || typeof zone !== 'string') return false
  try {
    formatter(zone)
    return true
  } catch {
    return false
  }
}

/** The zone of the machine running this (D9: the Mac's zone), UTC when the runtime has none. */
export function systemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** The configured zone, or the system's when it is empty or unknown (with a warning for unknown). */
export function effectiveTimezone(configured: string): { zone: string; warning: string | null } {
  const zone = (configured ?? '').trim()
  if (!zone) return { zone: systemTimezone(), warning: null }
  if (isValidTimezone(zone)) return { zone, warning: null }
  const fallback = systemTimezone()
  return { zone: fallback, warning: `budget timezone "${zone}" is unknown; using ${fallback}` }
}

type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number }

function wall(epochMs: number, timeZone: string): Wall {
  const parts: Record<string, number> = {}
  for (const part of formatter(timeZone).formatToParts(new Date(epochMs))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute, second: parts.second }
}

/** `YYYY-MM-DD` of `epochMs` in `timeZone`. */
export function localDate(epochMs: number, timeZone: string): string {
  const w = wall(epochMs, timeZone)
  return `${String(w.year).padStart(4, '0')}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`
}

/** The first instant after `epochMs` whose local date in `timeZone` is a later date: the next
 *  local midnight, or the first instant of the day where DST skips 00:00. Found by bisection on
 *  the local date, so no offset arithmetic can be off by an hour at a DST change. */
export function nextLocalMidnight(epochMs: number, timeZone: string): number {
  const today = localDate(epochMs, timeZone)
  let lo = epochMs
  let hi = epochMs + 27 * 3_600_000 // no local day is longer than 26 h
  while (localDate(hi, timeZone) <= today) hi += 3_600_000
  // To the millisecond (~27 steps): `hi` ends on the first instant of the next local date.
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (localDate(mid, timeZone) > today) hi = mid
    else lo = mid
  }
  return hi
}

/** `HH:MM` of `epochMs` in `timeZone`. */
export function localClock(epochMs: number, timeZone: string): string {
  const w = wall(epochMs, timeZone)
  return `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `Mon 07 Dec 22:30` of `epochMs` in `timeZone`. */
export function localStamp(epochMs: number, timeZone: string): string {
  const w = wall(epochMs, timeZone)
  const weekday = WEEKDAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()]
  return `${weekday} ${String(w.day).padStart(2, '0')} ${MONTHS[w.month - 1]} ${localClock(epochMs, timeZone)}`
}

export const DAY_MS = 86_400_000
export const WEEK_DAYS = 7

/** The first instant of `epochMs`'s local date in `timeZone` (bisection, DST-proof). */
export function localDayStart(epochMs: number, timeZone: string): number {
  const today = localDate(epochMs, timeZone)
  let lo = epochMs - 27 * 3_600_000
  while (localDate(lo, timeZone) >= today) lo -= 3_600_000
  let hi = epochMs
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (localDate(mid, timeZone) >= today) hi = mid
    else lo = mid
  }
  return hi
}

/** The budget day holding `now` (D10). With the week's reset known: 24 h days counted back from it
 *  (a reset already past rolls forward a week at a time). Unknown: local midnight in `timeZone`. */
export function budgetDay(now: number, resetsAt: number | null, timeZone: string): BudgetDay {
  if (resetsAt === null) return { start: localDayStart(now, timeZone), end: nextLocalMidnight(now, timeZone), daysLeft: null, basis: 'midnight' }
  let reset = resetsAt
  while (now >= reset) reset += WEEK_DAYS * DAY_MS
  // Normally 1..7; a reset reported more than a week ahead gives more days, never a start after now.
  const k = Math.max(1, Math.ceil((reset - now) / DAY_MS))
  return { start: reset - k * DAY_MS, end: reset - (k - 1) * DAY_MS, daysLeft: k, basis: 'reset' }
}

function daysInMonth(epochMs: number, timeZone: string): number {
  const [y, m] = localDate(epochMs, timeZone).split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

export const DEFAULT_CREDIT_SUGGESTION_USD = 5

/** The daily credit cap to suggest (D12): the monthly limit ÷ the days in this month (the billing
 *  period is taken as the calendar month), else a conservative $5/day. Display only. */
export function creditSuggestion(settings: BudgetSettings, now: number, timeZone: string): CreditSuggestion {
  if (settings.creditMonthlyLimitUsd > 0) {
    const days = daysInMonth(now, timeZone)
    const usdPerDay = Math.floor((settings.creditMonthlyLimitUsd / days) * 100) / 100
    return { usdPerDay, basis: 'monthly-limit', note: `suggested: $${settings.creditMonthlyLimitUsd.toFixed(2)} a month ÷ ${days} days` }
  }
  return { usdPerDay: DEFAULT_CREDIT_SUGGESTION_USD, basis: 'default', note: 'suggested, set your limit' }
}

// --- Parsing -----------------------------------------------------------------------------------

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/** ISO time to epoch ms; null for anything unparseable. */
export function isoMs(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/** The cache file's text to a state, null for no file, or an error string. Never throws. */
export function parseBudgetState(text: string | null): BudgetState | null | string {
  if (text === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return `usage-budget.json is not JSON (${String((error as Error).message).split('\n')[0]})`
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'usage-budget.json is not an object'
  const r = raw as Record<string, unknown>
  if (r.v !== 1) return `usage-budget.json has format ${JSON.stringify(r.v ?? null)}, expected 1`
  const u = num(r.utilization)
  if (u !== null && (u < 0 || u > 1.5)) return `usage-budget.json utilization ${u} is out of range`
  let dayStart: DayStart | null = null
  const ds = r.dayStart as Record<string, unknown> | null | undefined
  if (ds && typeof ds === 'object' && num(ds.utilization) !== null && str(ds.date) && /^\d{4}-\d{2}-\d{2}$/.test(String(ds.date))) {
    dayStart = {
      date: String(ds.date),
      timezone: str(ds.timezone) ?? '',
      utilization: num(ds.utilization)!,
      at: str(ds.at) ?? '',
      why: str(ds.why) ?? ''
    }
  }
  let credit: CreditReading | null = null
  const c = r.credit as Record<string, unknown> | null | undefined
  if (c && typeof c === 'object') {
    const source = c.source === 'admin-api' || c.source === 'token-estimate' ? c.source : null
    credit = { date: str(c.date) ?? '', spentUsd: num(c.spentUsd), source, readAt: str(c.readAt), error: str(c.error) }
  }
  const readings: Reading[] = []
  if (Array.isArray(r.readings)) {
    for (const item of r.readings) {
      const at = str((item as { at?: unknown })?.at)
      const value = num((item as { u?: unknown })?.u)
      if (at && value !== null && isoMs(at) !== null) readings.push({ at, u: value })
    }
  }
  const pc = r.probeCost as Record<string, unknown> | null | undefined
  const probeCost =
    pc && typeof pc === 'object' && str(pc.date) && num(pc.usd) !== null && num(pc.probes) !== null
      ? { date: String(pc.date), usd: num(pc.usd)!, probes: num(pc.probes)! }
      : undefined
  return {
    ...(probeCost ? { probeCost } : {}),
    v: 1,
    probedAt: str(r.probedAt),
    ok: r.ok === true,
    utilization: u,
    resetsAt: str(r.resetsAt),
    window: 'seven_day',
    dayStart,
    lastGoodAt: str(r.lastGoodAt),
    error: str(r.error),
    credit,
    readings
  }
}

export type SettingsProblem = string

function intIn(value: unknown, fallback: number, min: number, max: number, key: string, problems: SettingsProblem[]): number {
  if (value === undefined || value === null || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) {
    problems.push(`${key} ${JSON.stringify(value)} is not a number; using ${fallback}`)
    return fallback
  }
  const r = Math.round(n)
  if (r < min || r > max) {
    const clamped = Math.min(max, Math.max(min, r))
    problems.push(`${key} ${n} is outside ${min}..${max}; using ${clamped}`)
    return clamped
  }
  return r
}

function usd(value: unknown, key: string, problems: SettingsProblem[]): number {
  if (value === undefined || value === null || value === '') return 0
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n < 0) {
    problems.push(`${key} ${JSON.stringify(value)} must be 0 or more dollars; using 0 (no cap)`)
    return 0
  }
  return n
}

/** Plugin settings (keyed as in orca-plugin.json) to effective budget settings, clamping anything
 *  out of bounds and saying so. An unknown timezone is reported here and falls back at decision
 *  time (effectiveTimezone), so the decision never runs with an invalid zone. */
export function budgetSettingsFrom(raw: Record<string, unknown> | null | undefined): { settings: BudgetSettings; problems: SettingsProblem[] } {
  const r = raw ?? {}
  const k = BUDGET_SETTING_KEYS
  const problems: SettingsProblem[] = []
  const enabledRaw = r[k.enabled]
  const enabled = enabledRaw === undefined || enabledRaw === null ? DEFAULT_BUDGET_SETTINGS.enabled : enabledRaw !== false && enabledRaw !== 'false'
  const probeMinutes = intIn(r[k.probeMinutes], DEFAULT_BUDGET_SETTINGS.probeMinutes, 5, 60, k.probeMinutes, problems)
  let staleMinutes = intIn(r[k.staleMinutes], DEFAULT_BUDGET_SETTINGS.staleMinutes, 10, 1440, k.staleMinutes, problems)
  if (staleMinutes < 2 * probeMinutes) {
    problems.push(`${k.staleMinutes} ${staleMinutes} is under 2 × ${k.probeMinutes} (${probeMinutes}); using ${2 * probeMinutes}`)
    staleMinutes = 2 * probeMinutes
  }
  const tzRaw = typeof r[k.timezone] === 'string' ? (r[k.timezone] as string).trim() : ''
  if (tzRaw && !isValidTimezone(tzRaw)) problems.push(`${k.timezone} "${tzRaw}" is not a known IANA time zone; using the Mac's zone (${systemTimezone()})`)
  const modeRaw = r[k.capMode]
  let capMode: CapMode = DEFAULT_BUDGET_SETTINGS.capMode
  if (modeRaw === 'flat' || modeRaw === 'adaptive') capMode = modeRaw
  else if (modeRaw !== undefined && modeRaw !== null && modeRaw !== '') problems.push(`${k.capMode} ${JSON.stringify(modeRaw)} is not flat or adaptive; using flat`)
  return {
    settings: {
      enabled,
      capMode,
      dailyPercent: intIn(r[k.dailyPercent], DEFAULT_BUDGET_SETTINGS.dailyPercent, 1, 100, k.dailyPercent, problems),
      weeklyFloorPercent: intIn(r[k.weeklyFloorPercent], DEFAULT_BUDGET_SETTINGS.weeklyFloorPercent, 50, 100, k.weeklyFloorPercent, problems),
      timezone: tzRaw,
      probeMinutes,
      staleMinutes,
      creditDailyUsd: usd(r[k.creditDailyUsd], k.creditDailyUsd, problems),
      botCreditDailyUsd: usd(r[k.botCreditDailyUsd], k.botCreditDailyUsd, problems),
      creditMonthlyLimitUsd: usd(r[k.creditMonthlyLimitUsd], k.creditMonthlyLimitUsd, problems)
    },
    problems
  }
}

/** The settings mirror file (S5) the worker writes for the hook and the CLI. */
export type SettingsMirror = { v: 1; writtenAt: string; settings: BudgetSettings; problems: SettingsProblem[] }

export function formatSettingsMirror(settings: BudgetSettings, problems: SettingsProblem[], now: number): string {
  const mirror: SettingsMirror = { v: 1, writtenAt: new Date(now).toISOString(), settings, problems }
  return `${JSON.stringify(mirror, null, 2)}\n`
}

/** The mirror's text to settings. Missing or unreadable: the defaults, with a warning. */
export function parseSettingsMirror(text: string | null): { settings: BudgetSettings; warning: string | null; problems: SettingsProblem[] } {
  if (text === null) {
    return { settings: { ...DEFAULT_BUDGET_SETTINGS }, warning: 'budget settings mirror missing (Orca has not run the plugin yet?); using the defaults', problems: [] }
  }
  try {
    const raw = JSON.parse(text) as { v?: unknown; settings?: Record<string, unknown> }
    if (raw?.v !== 1 || !raw.settings || typeof raw.settings !== 'object') throw new Error('not a v1 mirror')
    // Re-validate: the mirror is a file anyone could have edited before the guard existed.
    const keyed: Record<string, unknown> = {}
    for (const [field, key] of Object.entries(BUDGET_SETTING_KEYS)) keyed[key] = (raw.settings as Record<string, unknown>)[field]
    const { settings, problems } = budgetSettingsFrom(keyed)
    return { settings, warning: null, problems }
  } catch (error) {
    return { settings: { ...DEFAULT_BUDGET_SETTINGS }, warning: `budget settings mirror unreadable (${String((error as Error).message).split('\n')[0]}); using the defaults`, problems: [] }
  }
}

// --- The decision ------------------------------------------------------------------------------

/** `15.2%`, `15%`: one decimal, a trailing `.0` dropped. */
export function pct(fraction: number): string {
  const v = Math.round(fraction * 1000) / 10
  return `${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)}%`
}

function usdText(n: number): string {
  return `$${n.toFixed(2)}`
}

function minutesAgo(now: number, at: number): number {
  return Math.max(0, Math.round((now - at) / 60_000))
}

/** Decides one budget question (S1). */
export function decide(input: DecideInput): BudgetDecision {
  const { now, settings } = input
  const tz = effectiveTimezone(settings.timezone)
  const capFlat = settings.dailyPercent / 100
  const floorOff = settings.weeklyFloorPercent >= 100
  const floor = settings.weeklyFloorPercent / 100
  const base: BudgetDecision = {
    verdict: 'allow',
    binding: null,
    reason: '',
    today: null,
    cap: capFlat,
    capMode: settings.capMode,
    capFlat,
    capAdaptive: null,
    day: null,
    weekly: null,
    floor,
    remainingToday: null,
    remainingWeek: null,
    resetsAt: null,
    credit: null,
    resumeAt: null,
    warning: tz.warning,
    stale: false,
    timezone: tz.zone,
    readingAgeMin: null,
    creditSuggestion: creditSuggestion(settings, now, tz.zone)
  }
  const state = typeof input.state === 'string' ? null : input.state
  const lastGood = state ? isoMs(state.lastGoodAt) : null
  if (lastGood !== null) base.readingAgeMin = minutesAgo(now, lastGood)

  if (!settings.enabled) return { ...base, reason: 'daily budget off', warning: null }

  // Fail open (S7): no cache, an unreadable one, no good reading yet, or a stale one.
  const probeError = state && !state.ok && state.error ? state.error : null
  const failOpen = (why: string): BudgetDecision => ({
    ...base,
    verdict: 'allow-stale',
    stale: true,
    reason: why,
    warning: [why, tz.warning].filter(Boolean).join('; ')
  })
  if (typeof input.state === 'string') return failOpen(`no usable usage reading (${input.state}): budget not enforced`)
  if (!state) return failOpen('no usage reading yet (the plugin worker has not probed): budget not enforced')
  if (lastGood === null || state.utilization === null) {
    return failOpen(`no usage reading yet${probeError ? ` (probe error: ${probeError})` : ''}: budget not enforced`)
  }
  if (now - lastGood > settings.staleMinutes * 60_000) {
    return failOpen(`no fresh usage reading (last ${minutesAgo(now, lastGood)} min ago${probeError ? `, probe error: ${probeError}` : ''}): budget not enforced`)
  }

  const resetsAt = isoMs(state.resetsAt)
  const day = budgetDay(now, resetsAt, tz.zone)
  let u = state.utilization
  let d = state.dayStart?.utilization ?? u
  if (resetsAt !== null && now >= resetsAt) {
    // The week reset since the reading: a new week starts at 0 until the next probe says more.
    u = 0
    d = 0
  } else if (state.dayStart) {
    // A baseline from before today's budget day began counts as a new day (today = 0), not as
    // over (S3): the probe has not re-baselined yet.
    const baselineAt = isoMs(state.dayStart.at)
    if (day.basis === 'reset' && baselineAt !== null) {
      if (baselineAt < day.start) d = u
    } else {
      const zone = state.dayStart.timezone && isValidTimezone(state.dayStart.timezone) ? state.dayStart.timezone : tz.zone
      if (state.dayStart.date !== localDate(now, zone)) d = u
    }
  }
  // D11: the adaptive cap spreads what is left of the week over the budget days left, today
  // included, so unused budget carries forward and the week cannot run dry before the reset.
  const capAdaptive = day.daysLeft !== null ? Math.max(0, 1 - d) / day.daysLeft : null
  const adaptiveUnknown = settings.capMode === 'adaptive' && capAdaptive === null
  const cap = settings.capMode === 'adaptive' && capAdaptive !== null ? capAdaptive : capFlat
  const today = Math.max(0, u - d)
  const remainingWeek = Math.max(0, (floorOff ? 1 : floor) - u)
  const remainingToday = Math.max(0, Math.min(cap - today, remainingWeek))
  const dayEnd = day.end
  const decided: BudgetDecision = {
    ...base,
    today,
    cap,
    capAdaptive,
    day,
    weekly: u,
    remainingToday,
    remainingWeek,
    resetsAt,
    warning:
      [
        probeError ? `last probe failed (${probeError}); using the reading from ${minutesAgo(now, lastGood)} min ago` : null,
        day.basis === 'midnight' ? `the week's reset time is unknown: the budget day ends at local midnight (${tz.zone})` : null,
        adaptiveUnknown ? 'adaptive cap needs the week\'s reset time: the flat cap enforces' : null,
        tz.warning
      ]
        .filter(Boolean)
        .join('; ') || null
  }

  // Credit (S6/S13): only when a source reported today's spend and a cap is set.
  const credit = state.credit
  // Credit is billed by calendar day, so its day is the local date and it resumes at local
  // midnight; the subscription's budget day follows the weekly reset (D10).
  if (credit && credit.source && credit.spentUsd !== null && credit.date === localDate(now, tz.zone)) {
    decided.credit = { spentUsd: credit.spentUsd, capUsd: settings.creditDailyUsd, source: credit.source }
  }

  let binding: Binding | null = null
  let reason = ''
  let resumeAt: number | null = null
  const capText = `cap ${pct(cap)}${settings.capMode === 'adaptive' && !adaptiveUnknown ? ' adaptive' : ''}`
  const nums = `today ${pct(today)} of weekly used, ${capText} (weekly ${pct(u)})`
  const nextDay = `${localClock(dayEnd, tz.zone)} ${tz.zone}`
  if (!floorOff && u + EPSILON >= floor) {
    binding = 'weekly-floor'
    resumeAt = resetsAt
    const when = resetsAt !== null ? `${localStamp(resetsAt, tz.zone)} ${tz.zone}` : 'the week resets'
    reason = `weekly usage at ${pct(u)} (floor ${pct(floor)}): new unattended work resumes when the week resets (${when})`
  } else if (today + EPSILON >= cap) {
    binding = 'daily'
    resumeAt = dayEnd
    reason = `daily budget reached: ${nums}; new unattended work resumes ${nextDay}`
  } else if (decided.credit && settings.creditDailyUsd > 0 && decided.credit.spentUsd + EPSILON >= settings.creditDailyUsd) {
    binding = 'credit'
    resumeAt = nextLocalMidnight(now, tz.zone)
    reason = `daily credit cap reached: ${usdText(decided.credit.spentUsd)} of ${usdText(settings.creditDailyUsd)} today (${decided.credit.source}); new unattended work resumes ${localClock(resumeAt, tz.zone)} ${tz.zone}`
  }

  if (!binding) {
    return {
      ...decided,
      reason: `within budget: today ${pct(today)} of weekly (${capText}), weekly ${pct(u)}${floorOff ? '' : ` (floor ${pct(floor)})`}`
    }
  }
  // Running steps finish: an ordinary tool call is never refused (S3, D4).
  if (input.kind === 'tool') return { ...decided, reason: `running step allowed; ${reason}` }
  if (input.kind === 'new-work' && input.attended) return { ...decided, verdict: 'warn', binding, reason, resumeAt }
  return { ...decided, verdict: 'pause', binding, reason, resumeAt }
}
