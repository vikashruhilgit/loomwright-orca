// The pure side of the Runs panel, over REAL lane-status --json captures (src/fixtures/lane-status.ts).
import { assert, test } from 'orca/testing'
import { LOOMWRIGHT_GOLDEN_LIVE, NO_LANE_TABLE, STUDIO_2026_11_01, STUDIO_2026_11_14 } from './fixtures/lane-status'
import {
  compareVersions,
  findLoomwright,
  laneView,
  machineLine,
  parseLaneStatus,
  prLabel,
  runView,
  warnings,
  type LaneStatusDoc
} from './loomwright'

const doc = (value: unknown): LaneStatusDoc => {
  const parsed = parseLaneStatus(JSON.stringify(value))
  assert.ok(parsed, 'fixture parses as a lane-status document')
  return parsed
}

test('findLoomwright picks the highest version directory that has the scripts', () => {
  const root = '/h/.claude/plugins/cache/atelier/loomwright'
  const dirs = ['17.36.2', '17.38.0', '18.1.2', '9.9.9', 'latest', '19.0.0']
  const has = new Set([`${root}/17.38.0/scripts/automate-lanes.sh`, `${root}/18.1.2/scripts/automate-lanes.sh`, `${root}/9.9.9/scripts/automate-lanes.sh`])
  assert.deepEqual(findLoomwright('/h', () => dirs, (p) => has.has(p)), { dir: `${root}/18.1.2`, version: '18.1.2' })
  // Not installed: no cache directory at all.
  assert.equal(findLoomwright('/h', () => { throw new Error('ENOENT') }, () => false), null)
  assert.equal(findLoomwright('/h', () => ['18.1.2'], () => false), null)
  assert.ok(compareVersions('18.1.2', '17.38.0') > 0 && compareVersions('9.0.0', '10.0.0') < 0 && compareVersions('1.0', '1.0.0') === 0)
})

test('parseLaneStatus takes the document and nothing else', () => {
  assert.equal(parseLaneStatus('lane-status: no lane table (none found) — no lanes'), null)
  assert.equal(parseLaneStatus('{"lanes": 3}'), null)
  assert.equal(parseLaneStatus('[]'), null)
  assert.equal(doc(NO_LANE_TABLE).parent_run_id, null)
  assert.equal(runView(doc(NO_LANE_TABLE)), null)
})

test('a finished studio run: id, start, merged waves with their PRs, every lane done', () => {
  const run = runView(doc(STUDIO_2026_11_01))
  assert.ok(run)
  assert.equal(run.runId, 'automate-2026-11-01-171537')
  assert.equal(run.startedAt, '2026-11-01T17:15:37Z')
  assert.equal(run.active, false)
  assert.deepEqual(
    run.waves.map((w) => [w.wave, prLabel(w.pr), w.state, w.lanes.join(',')]),
    [
      [1, '#208', 'merged', 'L1,L2,L3,L4,L5'],
      [2, '#212', 'merged', 'L6,L7,L8']
    ]
  )
  assert.equal(run.lanes.length, 8)
  const l1 = run.lanes[0]
  assert.equal(l1.state, 'removed')
  assert.equal(prLabel(l1.pr), '#206')
  assert.equal(l1.stepsLine, 'Pick ✓ · Plan ✓ · Build ✓ · Heal ✓ · Drain ✓ · Decide ✓ · Merge ✓')
  assert.deepEqual(warnings(doc(STUDIO_2026_11_01), null), [])
})

test('an abandoned lane shows its failed step, and abandoning is not a warning', () => {
  const d = doc(STUDIO_2026_11_14)
  const run = runView(d)
  assert.ok(run)
  assert.equal(run.active, false)
  assert.deepEqual(run.waves, [])
  const l3 = run.lanes.find((l) => l.lane === 'L3')
  assert.ok(l3)
  assert.equal(l3.state, 'abandoned')
  assert.equal(l3.pr, null)
  assert.equal(l3.stepsLine, 'Pick ✗ · Plan · Build · Heal · Drain · Decide · Merge')
  assert.deepEqual(warnings(d, null), [])
})

test("Loomwright's live golden: active run, a question first, the open next wave, memory pressure", () => {
  const d = doc(LOOMWRIGHT_GOLDEN_LIVE)
  const run = runView(d)
  assert.ok(run)
  assert.equal(run.active, true)
  assert.deepEqual(run.nextWave, { wave: 2, lanes: ['L2', 'L3'] })
  // A hand-built wave has no number and no state of its own.
  assert.deepEqual(run.waves.map((w) => [w.wave, w.state]), [[1, 'merged'], [null, 'unknown']])
  const l2 = run.lanes.find((l) => l.lane === 'L2')
  assert.ok(l2)
  assert.equal(l2.stepsLine, 'Pick ✓ · [Build running] · Merge')
  assert.equal(l2.questions, 2)
  const l3 = run.lanes.find((l) => l.lane === 'L3')
  assert.equal(l3?.stepsLine, '')
  assert.equal(l3?.item, null)
  assert.deepEqual(
    warnings(d, null).map((w) => [w.kind, w.text]),
    [
      ['needs-you', 'L2 needs you: 2 question(s) — Which mode?'],
      ['machine', 'Memory pressure: new lane launches are held']
    ]
  )
})

test('warnings come in order: needs you, drain died, stuck, rate limit, machine', () => {
  // The studio capture with lane states changed one by one (no live capture has these states).
  const base = doc(STUDIO_2026_11_01)
  const states = ['rate_limit', 'stalled', 'drain_died', 'awaiting_merge', 'died']
  const d: LaneStatusDoc = {
    ...base,
    lanes: base.lanes.map((l, i) => (i < states.length ? { ...l, state: states[i], outcome: null, reason: i === 1 ? 'no progress line for 41m' : '' } : l))
  }
  assert.equal(runView(d)?.active, true)
  const statusLine = 'Loomwright · LOOP · completed_with_escalation · feature/27b-handover-never-queues-gone-ticket · 2d ago · ⚠ drain died'
  assert.deepEqual(
    warnings(d, statusLine).map((w) => `${w.kind}: ${w.text}`),
    [
      'needs-you: L4 needs you: awaiting merge (https://github.com/vikashruhilgit/loomwright-studio/pull/207)',
      'drain-died: L3: drain died on https://github.com/vikashruhilgit/loomwright-studio/pull/204',
      'drain-died: Supervisor: drain died',
      'stuck: L2 stalled: no progress line for 41m',
      'stuck: L5 died',
      'rate-limit: L1 parked on a rate limit'
    ]
  )
  assert.deepEqual(warnings(null, 'Loomwright · no run state'), [])
})

test('the machine line: load, memory, keep-awake and who holds it', () => {
  assert.equal(
    machineLine(doc(STUDIO_2026_11_01)),
    'load 3.91 / 12 cpus (ok) · memory ok · keep-awake held (caffeinate; Claude app, only while a Code session works)'
  )
  // The golden holds keep-awake only through holders that do not last: the suggestion shows.
  assert.equal(
    machineLine({ ...doc(LOOMWRIGHT_GOLDEN_LIVE), keep_awake_suggestion: 'caffeinate -i -w 4242' }),
    'load 1 / 8 cpus (ok) · memory ok · keep-awake held (caffeinate; Claude app, only while a Code session works) — to hold it: caffeinate -i -w 4242'
  )
  assert.equal(machineLine(null), null)
})

test('a lane without a timeline, a run without waves', () => {
  const view = laneView({ lane: 'L9', state: 'running' })
  assert.deepEqual([view.steps, view.stepsLine, view.pr, view.questions], [[], '', null, 0])
})
