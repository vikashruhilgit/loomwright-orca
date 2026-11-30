// The probe's parse and the day-baseline rules (requirement S2), on stream-json fixtures of both
// shapes usage-probe.sh accepts, and one without the seven_day window (D1).
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { decide, DEFAULT_BUDGET_SETTINGS, type BudgetState } from './budget'
import { AUTH_HINT, NO_WINDOW_ERROR, nextState, parseProbeOutput, READINGS_KEEP_MS, type ProbeOutcome } from './budget-probe'

declare const process: { cwd(): string }

const fixture = (name: string) => readFileSync(`${process.cwd()}/src/fixtures/budget/${name}`, 'utf8')
const TZ = 'Asia/Kolkata'
const RESET = Date.parse('2026-11-30T17:00:00Z')
const ok = (utilization: number, resetsAt: number | null = RESET, costUsd: number | null = 0.007): ProbeOutcome => ({ ok: true, utilization, resetsAt, costUsd })
const at = (iso: string) => Date.parse(iso)

test('S2: both stream-json shapes give utilization 0.81 and resetsAt as ISO time, plus the call cost', () => {
  for (const name of ['probe-unified.jsonl', 'probe-ratelimittype.jsonl']) {
    const outcome = parseProbeOutput(fixture(name))
    assert.equal(outcome.ok, true, name)
    if (!outcome.ok) continue
    assert.equal(outcome.utilization, 0.81)
    assert.equal(outcome.resetsAt, RESET)
    const state = nextState(null, outcome, at('2026-11-30T16:30:00Z'), TZ)
    assert.equal(state.utilization, 0.81)
    assert.equal(state.resetsAt, '2026-11-30T17:00:00.000Z')
    assert.ok((state.probeCost?.usd ?? 0) > 0.006)
  }
})

test('S2 / D1: a rate_limit_event without seven_day sets the no-window error, keeps the last reading, and the gates fail open once stale', () => {
  const outcome = parseProbeOutput(fixture('probe-no-window.jsonl'))
  assert.deepEqual(outcome, { ok: false, error: NO_WINDOW_ERROR, costUsd: 0.0068 })
  assert.match(String((parseProbeOutput('{"type":"result"}') as { error: string }).error), /no rate_limit_event/)
  const good = nextState(null, ok(0.5), at('2026-11-30T10:00:00Z'), TZ)
  const failed = nextState(good, outcome, at('2026-11-30T10:15:00Z'), TZ)
  assert.equal(failed.ok, false)
  assert.equal(failed.error, NO_WINDOW_ERROR)
  assert.equal(failed.utilization, 0.5)
  assert.equal(failed.lastGoodAt, good.lastGoodAt)
  const settings = { ...DEFAULT_BUDGET_SETTINGS, timezone: TZ }
  const later = decide({ now: at('2026-11-30T10:31:00Z'), state: failed, settings, kind: 'new-work', attended: false })
  assert.equal(later.verdict, 'allow-stale')
  assert.match(later.warning ?? '', /below warning threshold/)
})

test('S2: a failed probe with no previous cache writes a cache with no reading (fail open)', () => {
  const s = nextState(null, { ok: false, error: 'probe call failed: timed out', costUsd: null }, at('2026-11-30T10:00:00Z'), TZ)
  assert.equal(s.ok, false)
  assert.equal(s.utilization, null)
  assert.equal(s.lastGoodAt, null)
  assert.equal(s.probedAt, '2026-11-30T10:00:00.000Z')
})

test('S2 rule 1: no previous baseline: the baseline is the current u', () => {
  const s = nextState(null, ok(0.42), at('2026-11-30T10:00:00Z'), TZ)
  assert.deepEqual(s.dayStart, { date: '2026-11-30', timezone: TZ, utilization: 0.42, at: '2026-11-30T10:00:00.000Z', why: 'first reading' })
})

test('S2 rule 2: a probe after the previous resetsAt starts a new week at 0', () => {
  const before = nextState(null, ok(0.9, RESET), at('2026-11-30T16:45:00Z'), TZ)
  const after = nextState(before, ok(0.01, at('2026-12-07T17:00:00Z')), at('2026-11-30T17:05:00Z'), TZ)
  assert.equal(after.dayStart?.utilization, 0)
  assert.equal(after.dayStart?.why, 'weekly reset passed')
})

test('S2 rule 3 / D10: a new budget day starts at the weekly reset\'s time of day (22:30 IST), not midnight', () => {
  const nextWeek = at('2026-12-07T17:00:00Z')
  const late = nextState(null, ok(0.6, nextWeek), at('2026-11-30T17:10:00Z'), TZ) // 22:40 IST: a budget day began at 22:30
  const midnight = nextState(late, ok(0.62, nextWeek), at('2026-11-30T18:35:00Z'), TZ) // 00:05 IST: same budget day
  assert.equal(midnight.dayStart?.utilization, 0.6)
  const before = nextState(midnight, ok(0.62, nextWeek), at('2026-12-01T16:59:59Z'), TZ) // 22:29:59 IST
  assert.equal(before.dayStart?.utilization, 0.6)
  const boundary = nextState(before, ok(0.63, nextWeek), at('2026-12-01T17:00:00Z'), TZ) // 22:30 IST
  assert.deepEqual([boundary.dayStart?.utilization, boundary.dayStart?.why], [0.63, "new budget day (starts at the weekly reset's time of day)"])
})

test('S2 rule 3 / D10: with the reset known, a changed zone does not move the day (it only changes display)', () => {
  const ist = nextState(null, ok(0.5), at('2026-11-30T10:00:00Z'), TZ)
  const ny = nextState(ist, ok(0.55), at('2026-11-30T10:15:00Z'), 'America/New_York')
  assert.equal(ny.dayStart?.utilization, 0.5)
  assert.equal(ny.dayStart?.at, ist.dayStart?.at)
})

test('S2 rule 3, no reset known: a new local date re-baselines; a changed zone keeps the baseline until midnight there', () => {
  const ist = nextState(null, ok(0.5, null), at('2026-11-30T10:00:00Z'), TZ) // 15:30 IST
  const ny = nextState(ist, ok(0.55, null), at('2026-11-30T10:15:00Z'), 'America/New_York') // 05:15 New York
  assert.equal(ny.dayStart?.utilization, 0.5)
  assert.equal(ny.dayStart?.timezone, 'America/New_York')
  assert.match(ny.dayStart?.why ?? '', /timezone changed from Asia\/Kolkata/)
  const sameDay = nextState(ny, ok(0.6, null), at('2026-11-30T20:00:00Z'), 'America/New_York')
  assert.equal(sameDay.dayStart?.utilization, 0.5)
  const nextDay = nextState(sameDay, ok(0.62, null), at('2026-12-01T05:05:00Z'), 'America/New_York') // 00:05 New York
  assert.deepEqual([nextDay.dayStart?.utilization, nextDay.dayStart?.why], [0.62, 'new local day (no resetsAt known)'])
})

test('S2 rule 3, no reset known, under DST: New York midnight after spring-forward is 04:00Z, not 05:00Z', () => {
  const s = nextState(null, ok(0.3, null), at('2026-03-09T03:30:00Z'), 'America/New_York') // 23:30 EDT, Mar 8
  assert.equal(s.dayStart?.date, '2026-03-08')
  const same = nextState(s, ok(0.305, null), at('2026-03-09T03:59:59Z'), 'America/New_York')
  assert.equal(same.dayStart?.utilization, 0.3)
  const next = nextState(s, ok(0.31, null), at('2026-03-09T04:00:00Z'), 'America/New_York')
  assert.equal(next.dayStart?.date, '2026-03-09')
  assert.equal(next.dayStart?.utilization, 0.31)
})

test('S2 rule 4: u below the baseline (an early reset) sets the baseline to 0', () => {
  const s = nextState(null, ok(0.7), at('2026-11-30T10:00:00Z'), TZ)
  const dropped = nextState(s, ok(0.05), at('2026-11-30T10:15:00Z'), TZ)
  assert.equal(dropped.dayStart?.utilization, 0)
  assert.match(dropped.dayStart?.why ?? '', /dropped below the baseline/)
})

test('S2: readings are kept for 48 h for attribution; the probe cost adds up per local day', () => {
  let s: BudgetState | null = null
  const start = at('2026-11-28T00:00:00Z')
  for (let i = 0; i <= 4 * 60; i++) s = nextState(s, ok(0.1 + i * 0.001, null, 0.007), start + i * 15 * 60_000, 'UTC')
  const last = start + 4 * 60 * 15 * 60_000
  assert.ok(s!.readings!.every((r) => last - Date.parse(r.at) <= READINGS_KEEP_MS))
  assert.equal(s!.readings!.length, 193)
  assert.equal(s!.probeCost?.date, '2026-11-30')
  assert.equal(s!.probeCost?.probes, 49) // 00:00 to 12:00 UTC on the 30th; the 29th's were reset
  const more = nextState(s, ok(0.4, null, 0.007), last + 60_000, 'UTC')
  assert.deepEqual(more.probeCost, { date: '2026-11-30', usd: 0.35, probes: 50 })
})

test('S2 / Validation 3: the real probe output (2026-11-30 16:37Z, weekly 83%, above the 75% threshold) parses to its seven_day reading', () => {
  const outcome = parseProbeOutput(fixture('probe-live-2026-11-30-above.jsonl'))
  assert.deepEqual(outcome, { ok: true, utilization: 0.83, resetsAt: RESET, costUsd: 0.006754150000000001 })
})

test('D1 (verified 2026-11-30 17:11Z, after the weekly reset): seven_day is reported below the 75% threshold, as utilization 0 in unifiedWindows', () => {
  const outcome = parseProbeOutput(fixture('probe-live-2026-11-30-after-reset.jsonl'))
  assert.deepEqual(outcome, { ok: true, utilization: 0, resetsAt: Date.parse('2026-12-07T17:00:00Z'), costUsd: 0.00668775 })
  // The week rolled: the probe re-baselines to 0 and the decision reads today as 0.
  const before = nextState(null, ok(0.83), at('2026-11-30T16:38:00Z'), TZ)
  const after = nextState(before, outcome, at('2026-11-30T17:11:00Z'), TZ)
  assert.deepEqual([after.utilization, after.dayStart?.utilization, after.dayStart?.why], [0, 0, 'weekly reset passed'])
})

test('D1 (verified 2026-11-30 17:2xZ, after the weekly reset): the top-level rate_limit_info has no utilization, unifiedWindows.seven_day does (0.01)', () => {
  const text = fixture('probe-live-2026-11-30-post-reset-unified-only.jsonl')
  const event = JSON.parse(text.split('\n')[0]) as { rate_limit_info: Record<string, unknown> }
  assert.equal(event.rate_limit_info.rateLimitType, 'seven_day')
  assert.equal('utilization' in event.rate_limit_info, false)
  assert.deepEqual(parseProbeOutput(text), { ok: true, utilization: 0.01, resetsAt: Date.parse('2026-12-07T17:00:00Z'), costUsd: 0.006251970000000001 })
})

test('D1: either shape alone gives the reading; a unified seven_day without utilization falls back to the top-level one', () => {
  const line = (info: Record<string, unknown>) => `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info })}\n`
  const reset = 1796662800
  assert.equal((parseProbeOutput(line({ rateLimitType: 'seven_day', utilization: 0.4, resetsAt: reset, unifiedWindows: { seven_day: { resetsAt: reset } } })) as { utilization: number }).utilization, 0.4)
  assert.equal((parseProbeOutput(line({ rateLimitType: 'five_hour', utilization: 0.9, unifiedWindows: { seven_day: { utilization: 0.2, resetsAt: reset } } })) as { utilization: number }).utilization, 0.2)
  assert.deepEqual(parseProbeOutput(line({ rateLimitType: 'five_hour', utilization: 0.9 })), { ok: false, error: NO_WINDOW_ERROR, costUsd: null })
})

test('S2: a stream with no rate_limit_event reports its error result, a missing login as an auth error with a hint', () => {
  const outcome = parseProbeOutput(fixture('probe-live-2026-11-30-not-logged-in.jsonl'))
  assert.deepEqual(outcome, { ok: false, error: `auth error: Not logged in · Please run /login (${AUTH_HINT})`, costUsd: 0 })
  assert.deepEqual(parseProbeOutput('{"type":"result","is_error":true,"subtype":"error_during_execution","result":"overloaded"}'), {
    ok: false,
    error: 'result error_during_execution (error): overloaded',
    costUsd: null
  })
})
