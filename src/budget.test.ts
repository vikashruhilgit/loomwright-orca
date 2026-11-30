// The daily usage budget's pure decision (requirement S1), its time-zone helpers (S2/S3 midnight,
// DST included), settings bounds and the settings mirror (S5), and fail-open (S7).
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import {
  budgetSettingsFrom,
  decide,
  DEFAULT_BUDGET_SETTINGS,
  effectiveTimezone,
  formatSettingsMirror,
  localDate,
  nextLocalMidnight,
  parseBudgetState,
  parseSettingsMirror,
  pct,
  type BudgetSettings,
  type BudgetState
} from './budget'

declare const process: { cwd(): string }

const TZ = 'Asia/Kolkata'
const NOW = Date.parse('2026-11-30T16:30:00Z') // 22:00 IST, Monday
const RESETS = '2026-12-07T17:00:00Z'
const MIDNIGHT_IST = Date.parse('2026-11-30T18:30:00Z')
const SETTINGS: BudgetSettings = { ...DEFAULT_BUDGET_SETTINGS, timezone: TZ }

function state(u: number, d: number, over: Partial<BudgetState> = {}): BudgetState {
  return {
    v: 1,
    probedAt: '2026-11-30T16:25:00Z',
    ok: true,
    utilization: u,
    resetsAt: RESETS,
    window: 'seven_day',
    dayStart: { date: '2026-11-30', timezone: TZ, utilization: d, at: '2026-11-29T18:30:12Z', why: 'new local day' },
    lastGoodAt: '2026-11-30T16:25:00Z',
    error: null,
    credit: null,
    ...over
  }
}

const unattended = (s: BudgetState | null | string, settings = SETTINGS) =>
  decide({ now: NOW, state: s, settings, kind: 'new-work', attended: false })

test('S1: u 0.90 over a 0.76 baseline (today 14%) is under a 15% cap: allow', () => {
  const d = unattended(state(0.9, 0.76))
  assert.equal(d.verdict, 'allow')
  assert.equal(d.binding, null)
  assert.ok(Math.abs((d.today ?? 0) - 0.14) < 1e-9)
  assert.ok(Math.abs((d.remainingToday ?? 0) - 0.01) < 1e-9)
  assert.ok(Math.abs((d.remainingWeek ?? 0) - 0.05) < 1e-9)
  assert.equal(d.warning, null)
})

test('S1: u 0.91 over 0.76 pauses unattended new work, binding daily, until 00:00 in the configured zone', () => {
  const d = unattended(state(0.91, 0.76))
  assert.equal(d.verdict, 'pause')
  assert.equal(d.binding, 'daily')
  assert.equal(d.resumeAt, MIDNIGHT_IST)
  assert.equal(d.reason, 'daily budget reached: today 15% of weekly used, cap 15% (weekly 91%); new unattended work resumes 00:00 Asia/Kolkata')
})

test('S1: the reason carries one decimal of today, as the panel and agents see it', () => {
  const d = unattended(state(0.912, 0.76))
  assert.match(d.reason, /today 15\.2% of weekly used, cap 15% \(weekly 91\.2%\)/)
})

test('S1 / D5: u 0.95 with today 5% pauses on the weekly floor, resuming at the week reset', () => {
  const d = unattended(state(0.95, 0.9))
  assert.equal(d.verdict, 'pause')
  assert.equal(d.binding, 'weekly-floor')
  assert.equal(d.resumeAt, Date.parse(RESETS))
  assert.match(d.reason, /weekly usage at 95% \(floor 95%\)/)
})

test('S1 / D3: any over state for an attended session warns, never pauses, with the same reason', () => {
  for (const s of [state(0.91, 0.76), state(0.95, 0.9)]) {
    const paused = unattended(s)
    const warned = decide({ now: NOW, state: s, settings: SETTINGS, kind: 'new-work', attended: true })
    assert.equal(warned.verdict, 'warn')
    assert.equal(warned.reason, paused.reason)
    assert.equal(warned.binding, paused.binding)
  }
})

test('S1: an ordinary tool call over the cap is allowed (running steps finish)', () => {
  for (const attended of [true, false]) {
    const d = decide({ now: NOW, state: state(0.99, 0.5), settings: SETTINGS, kind: 'tool', attended })
    assert.equal(d.verdict, 'allow')
  }
})

test('S1 / S7: no cache, an unparseable cache, or a stale reading fail open with a warning, for every kind', () => {
  const stale = state(0.99, 0.5, { lastGoodAt: '2026-11-30T15:43:00Z', probedAt: '2026-11-30T16:25:00Z', ok: false, error: 'claude probe exited non-zero' })
  for (const s of [null, parseBudgetState('{nope'), stale, state(0.5, 0.5, { lastGoodAt: null, utilization: null })]) {
    for (const kind of ['new-work', 'tool', 'status'] as const) {
      const d = decide({ now: NOW, state: s, settings: SETTINGS, kind, attended: false })
      assert.equal(d.verdict, 'allow-stale', `${kind} ${JSON.stringify(s)}`)
      assert.equal(d.stale, true)
      assert.ok(d.warning && /budget not enforced/.test(d.warning), d.warning ?? '')
    }
  }
  const d = unattended(stale)
  assert.equal(d.warning, 'no fresh usage reading (last 47 min ago, probe error: claude probe exited non-zero): budget not enforced')
})

test('S2: a reading exactly at the staleness limit is still fresh; one minute over is not', () => {
  const at = new Date(NOW - 30 * 60_000).toISOString()
  assert.equal(unattended(state(0.91, 0.76, { lastGoodAt: at })).verdict, 'pause')
  const older = new Date(NOW - 31 * 60_000).toISOString()
  assert.equal(unattended(state(0.91, 0.76, { lastGoodAt: older })).verdict, 'allow-stale')
})

test('S1: a failed probe while the last good reading is fresh still enforces, and warns', () => {
  const d = unattended(state(0.91, 0.76, { ok: false, error: 'timed out after 90 s' }))
  assert.equal(d.verdict, 'pause')
  assert.match(d.warning ?? '', /last probe failed \(timed out after 90 s\)/)
})

test('S1: with a credit cap set and spend at the cap, unattended new work pauses on credit; no key, credit is null', () => {
  const credited = state(0.8, 0.79, { credit: { date: '2026-11-30', spentUsd: 5.01, source: 'admin-api', readAt: '2026-11-30T16:25:00Z', error: null } })
  const d = unattended(credited, { ...SETTINGS, creditDailyUsd: 5 })
  assert.equal(d.verdict, 'pause')
  assert.equal(d.binding, 'credit')
  assert.equal(d.resumeAt, MIDNIGHT_IST)
  assert.deepEqual(d.credit, { spentUsd: 5.01, capUsd: 5, source: 'admin-api' })
  const noKey = unattended(state(0.8, 0.79, { credit: null }), { ...SETTINGS, creditDailyUsd: 5 })
  assert.equal(noKey.credit, null)
  assert.equal(noKey.verdict, 'allow')
  const noSource = unattended(state(0.8, 0.79, { credit: { date: '2026-11-30', spentUsd: 99, source: null, readAt: null, error: null } }), { ...SETTINGS, creditDailyUsd: 5 })
  assert.equal(noSource.credit, null)
  assert.equal(noSource.verdict, 'allow')
})

test('S1: budgetEnabled false always allows, with no warning, even stale or over', () => {
  for (const s of [state(0.99, 0.5), null, 'garbage']) {
    const d = unattended(s, { ...SETTINGS, enabled: false })
    assert.equal(d.verdict, 'allow')
    assert.equal(d.warning, null)
    assert.equal(d.binding, null)
  }
})

test('S1: floating point: u - d equal to the cap within 1e-9 counts as reached; same for the floor', () => {
  // 0.91 - 0.76 is 0.15000000000000002; 0.86 - 0.71 is 0.15000000000000002 too; pick one under.
  const just = unattended(state(0.3 + 0.15 - 1e-12, 0.3))
  assert.equal(just.verdict, 'pause')
  assert.equal(just.binding, 'daily')
  const under = unattended(state(0.3 + 0.15 - 1e-6, 0.3))
  assert.equal(under.verdict, 'allow')
  const floor = unattended(state(0.95 - 1e-12, 0.94))
  assert.equal(floor.binding, 'weekly-floor')
})

test('S1: a weekly floor of 100% is off', () => {
  const d = unattended(state(0.99, 0.98), { ...SETTINGS, weeklyFloorPercent: 100 })
  assert.equal(d.verdict, 'allow')
})

test('S3: a reading whose day baseline is from before local midnight counts as a new day (today 0), the floor still applies', () => {
  const yesterday = state(0.9, 0.7, { dayStart: { date: '2026-11-29', timezone: TZ, utilization: 0.7, at: '2026-11-28T18:30:00Z', why: 'new local day' } })
  const d = unattended(yesterday)
  assert.equal(d.verdict, 'allow')
  assert.equal(d.today, 0)
  const floor = unattended(state(0.96, 0.7, { dayStart: { date: '2026-11-29', timezone: TZ, utilization: 0.7, at: '', why: '' } }))
  assert.equal(floor.binding, 'weekly-floor')
})

test('S2: a reading from before the week reset counts as a new week', () => {
  const d = decide({ now: Date.parse('2026-12-07T17:05:00Z'), state: state(0.99, 0.6, { lastGoodAt: '2026-12-07T16:55:00Z' }), settings: SETTINGS, kind: 'new-work', attended: false })
  assert.equal(d.verdict, 'allow')
  assert.equal(d.weekly, 0)
})

test('S1: kind status reports what unattended new work would get', () => {
  assert.equal(decide({ now: NOW, state: state(0.91, 0.76), settings: SETTINGS, kind: 'status', attended: true }).verdict, 'pause')
})

test('S1: budget.ts and budget-history.ts import nothing from Node or Orca', () => {
  for (const file of ['src/budget.ts', 'src/budget-history.ts']) {
    const text = readFileSync(`${process.cwd()}/${file}`, 'utf8')
    const imports = [...text.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
    for (const from of imports) assert.ok(from.startsWith('./'), `${file} imports ${from}`)
    assert.ok(!/require\(|process\.|globalThis/.test(text), `${file} reaches outside itself`)
  }
})

// --- Time zones ------------------------------------------------------------------------------

test('S2: next local midnight is computed in the configured IANA zone', () => {
  assert.equal(nextLocalMidnight(NOW, TZ), MIDNIGHT_IST)
  assert.equal(nextLocalMidnight(NOW, 'UTC'), Date.parse('2026-12-01T00:00:00Z'))
  assert.equal(localDate(NOW, TZ), '2026-11-30')
  assert.equal(localDate(MIDNIGHT_IST, TZ), '2026-12-01')
  assert.equal(localDate(MIDNIGHT_IST - 1, TZ), '2026-11-30')
})

test('S2: DST: spring-forward and fall-back days, and a zone where DST skips midnight itself', () => {
  // New York springs forward at 02:00 on 2026-03-08: that day's midnight is still EST, the next EDT.
  assert.equal(nextLocalMidnight(Date.parse('2026-03-07T17:00:00Z'), 'America/New_York'), Date.parse('2026-03-08T05:00:00Z'))
  assert.equal(nextLocalMidnight(Date.parse('2026-03-08T17:00:00Z'), 'America/New_York'), Date.parse('2026-03-09T04:00:00Z'))
  // Falls back on 2026-11-01: a 25-hour day.
  assert.equal(nextLocalMidnight(Date.parse('2026-11-01T05:00:00Z'), 'America/New_York'), Date.parse('2026-11-02T05:00:00Z'))
  // Santiago skips 00:00 on 2026-09-06 (23:59:59 -04 → 01:00 -03): the day starts at 01:00.
  assert.equal(nextLocalMidnight(Date.parse('2026-09-05T16:00:00Z'), 'America/Santiago'), Date.parse('2026-09-06T04:00:00Z'))
  // ... and repeats 23:00-24:00 on 2026-04-04: the next day starts after the second 23:59:59.
  assert.equal(nextLocalMidnight(Date.parse('2026-04-04T15:00:00Z'), 'America/Santiago'), Date.parse('2026-04-05T04:00:00Z'))
})

test('S5: an unknown zone falls back to the Mac zone with a warning; the decision carries it', () => {
  const tz = effectiveTimezone('Mars/Olympus_Mons')
  assert.ok(tz.zone && tz.zone !== 'Mars/Olympus_Mons')
  assert.match(tz.warning ?? '', /unknown/)
  const d = unattended(state(0.8, 0.79), { ...SETTINGS, timezone: 'Mars/Olympus_Mons' })
  assert.equal(d.timezone, tz.zone)
  assert.match(d.warning ?? '', /Mars\/Olympus_Mons/)
  assert.equal(effectiveTimezone('').warning, null)
})

// --- Settings (S5) ---------------------------------------------------------------------------

test('S5: settings out of bounds are clamped and reported; empty settings are the defaults', () => {
  assert.deepEqual(budgetSettingsFrom({}), { settings: DEFAULT_BUDGET_SETTINGS, problems: [] })
  const { settings, problems } = budgetSettingsFrom({
    budgetEnabled: true,
    budgetDailyPercent: 150,
    budgetWeeklyFloorPercent: 10,
    budgetTimezone: 'Nowhere/Land',
    budgetProbeMinutes: 20,
    budgetStaleMinutes: 15,
    budgetCreditDailyUsd: -3,
    budgetBotCreditDailyUsd: 'x'
  })
  assert.equal(settings.dailyPercent, 100)
  assert.equal(settings.weeklyFloorPercent, 50)
  assert.equal(settings.staleMinutes, 40) // at least 2 × probe
  assert.equal(settings.creditDailyUsd, 0)
  assert.equal(settings.botCreditDailyUsd, 0)
  assert.equal(settings.timezone, 'Nowhere/Land') // kept, falls back at decision time
  assert.equal(problems.length, 6)
  assert.ok(problems.some((p) => /budgetTimezone "Nowhere\/Land"/.test(p)))
})

test('S5: settings keys match orca-plugin.json, with the stated defaults and bounds', () => {
  const manifest = JSON.parse(readFileSync(`${process.cwd()}/orca-plugin.json`, 'utf8')) as {
    contributes: { settings: { key: string; type: string; default: unknown; minimum?: number; maximum?: number }[] }
  }
  const byKey = new Map(manifest.contributes.settings.map((s) => [s.key, s]))
  const expect: [string, string, unknown, number?, number?][] = [
    ['budgetEnabled', 'boolean', true],
    ['budgetDailyPercent', 'integer', 15, 1, 100],
    ['budgetWeeklyFloorPercent', 'integer', 95, 50, 100],
    ['budgetTimezone', 'string', ''],
    ['budgetProbeMinutes', 'integer', 15, 5, 60],
    ['budgetStaleMinutes', 'integer', 30, 10, 1440],
    ['budgetCreditDailyUsd', 'number', 0, 0],
    ['budgetBotCreditDailyUsd', 'number', 0, 0]
  ]
  for (const [key, type, def, min, max] of expect) {
    const s = byKey.get(key)
    assert.ok(s, key)
    assert.equal(s.type, type, key)
    assert.deepEqual(s.default, def, key)
    if (min !== undefined) assert.equal(s.minimum, min, key)
    if (max !== undefined) assert.equal(s.maximum, max, key)
  }
  const defaults = budgetSettingsFrom(Object.fromEntries(expect.map(([k, , d]) => [k, d]))).settings
  assert.deepEqual(defaults, DEFAULT_BUDGET_SETTINGS)
})

test('S5: the settings mirror round-trips; a missing or broken mirror gives the defaults with a warning', () => {
  const settings = { ...DEFAULT_BUDGET_SETTINGS, dailyPercent: 20, timezone: TZ }
  const back = parseSettingsMirror(formatSettingsMirror(settings, [], NOW))
  assert.deepEqual(back.settings, settings)
  assert.equal(back.warning, null)
  for (const text of [null, '{', '{"v":2,"settings":{}}']) {
    const r = parseSettingsMirror(text)
    assert.deepEqual(r.settings, DEFAULT_BUDGET_SETTINGS)
    assert.ok(r.warning)
  }
  // An edited mirror is re-validated, not trusted.
  const edited = parseSettingsMirror(JSON.stringify({ v: 1, settings: { ...settings, dailyPercent: 900 } }))
  assert.equal(edited.settings.dailyPercent, 100)
})

test('S2: the cache parser keeps the v1 fields and refuses other formats', () => {
  const s = state(0.81, 0.76, { readings: [{ at: '2026-11-30T16:00:00Z', u: 0.8 }] })
  assert.deepEqual(parseBudgetState(JSON.stringify(s)), s)
  assert.equal(parseBudgetState(null), null)
  assert.match(String(parseBudgetState('{"v":2}')), /format 2/)
  assert.match(String(parseBudgetState('[]')), /not an object/)
})

test('pct prints one decimal and drops .0', () => {
  assert.equal(pct(0.15), '15%')
  assert.equal(pct(0.152), '15.2%')
  assert.equal(pct(0.032), '3.2%')
})
