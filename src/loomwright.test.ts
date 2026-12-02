// The pure side of the Runs panel, over REAL lane-status --json captures (src/fixtures/lane-status.ts).
import { assert, test } from 'orca/testing'
import { LOOMWRIGHT_GOLDEN_LIVE, NO_LANE_TABLE, STUDIO_2026_11_01, STUDIO_2026_11_14 } from './fixtures/lane-status'
import {
  INSTALLED_18_2_0_INBOX,
  INSTALLED_18_2_0_RESOURCES,
  INSTALLED_18_2_0_STATUS_LINE_JSON,
  LW_GOLDEN_INBOX,
  LW_GOLDEN_LIST_ACTIVE,
  LW_GOLDEN_RESOURCES,
  LW_GOLDEN_RESOURCES_NONE,
  LW_GOLDEN_RUN_PAUSED,
  LW_GOLDEN_RUN_RUNNING,
  LW_GOLDEN_STATUS_LINE_DRAIN_DIED,
  LW_GOLDEN_STATUS_LINE_NONE,
  STUDIO_INBOX,
  STUDIO_LIST_ACTIVE,
  STUDIO_LIST_ALL,
  STUDIO_RESOURCES,
  STUDIO_STATUS_DOC,
  STUDIO_STATUS_LINE_JSON,
  STUDIO_STATUS_LINE_TEXT
} from './fixtures/run-status-json'
import {
  ageText,
  compareVersions,
  hasRunStatus,
  parseInbox,
  parseResources,
  parseRunList,
  parseStatusLine,
  sortRuns,
  statusLineText,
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

// --- Loomwright's machine-readable run status (#1066, #1068) ------------------------------------

const j = (v: unknown) => JSON.stringify(v)

test('parseRunList: the --list array, Loomwright order kept by sortRuns, nothing else accepted', () => {
  assert.deepEqual(parseRunList(j(STUDIO_LIST_ACTIVE)), [])
  const all = parseRunList(j(STUDIO_LIST_ALL))
  assert.ok(all)
  assert.equal(all.length, STUDIO_LIST_ALL.length)
  assert.deepEqual(all[0], {
    parent_run_id: 'automate-2026-11-20-174137',
    run_file: '/Users/owner/Documents/work/AI/loomwright-studio/.supervisor/automate/automate-2026-11-20-174137.md',
    status: 'done',
    run_started_at: '2026-11-20T17:41:37Z'
  })
  // The studio's own list is already in Loomwright's order; sortRuns keeps it.
  assert.deepEqual(sortRuns(all).map((r) => r.parent_run_id), all.map((r) => r.parent_run_id))
  // Ties by run id descending, null start last.
  const shuffled: unknown[] = [...[...LW_GOLDEN_LIST_ACTIVE].reverse(), { parent_run_id: 'automate-x', run_file: '/x.md', status: null, run_started_at: null }]
  assert.deepEqual(sortRuns(parseRunList(j(shuffled)) ?? []).map((r) => r.parent_run_id), [
    'automate-2026-11-05-090000',
    'automate-2026-11-04-090001',
    'automate-2026-11-04-090000',
    'automate-x'
  ])
  // An older Loomwright's text, an object, an entry without run_file, an unknown status: not the list.
  for (const bad of ['lane-status: unknown flag', '{}', j([{ parent_run_id: 'a' }]), j([{ ...LW_GOLDEN_LIST_ACTIVE[0], status: 'stalled' }])]) {
    assert.equal(parseRunList(bad), null, bad)
  }
})

test('the status document: run_status, active and park_reason when Loomwright reports them', () => {
  const studio = doc(STUDIO_STATUS_DOC)
  assert.ok(hasRunStatus(studio))
  const run = runView(studio)
  assert.ok(run)
  assert.deepEqual([run.runId, run.reported, run.status, run.active, run.finished, run.parkReason], ['automate-2026-11-20-174137', true, 'done', false, true, null])
  assert.deepEqual(warnings(studio, null), [])

  // Paused: lanes stay open, and the park reason is a warning (Loomwright's run-paused golden).
  const paused = doc({ ...LOOMWRIGHT_GOLDEN_LIVE, ...LW_GOLDEN_RUN_PAUSED })
  const pv = runView(paused)
  assert.deepEqual([pv?.status, pv?.active, pv?.finished, pv?.parkReason], ['paused', false, false, 'token_ceiling'])
  assert.deepEqual(
    warnings(paused, null).filter((w) => w.kind === 'parked').map((w) => w.text),
    ['automate-2026-11-02-100002 paused: token_ceiling']
  )
  const noReason = doc({ ...LOOMWRIGHT_GOLDEN_LIVE, ...LW_GOLDEN_RUN_PAUSED, park_reason: null })
  assert.deepEqual(warnings(noReason, null).filter((w) => w.kind === 'parked').map((w) => w.text), ['automate-2026-11-02-100002 paused (Loomwright gives no park reason)'])

  // Running: Loomwright's active, not a guess from lanes.
  const running = runView(doc({ ...STUDIO_2026_11_01, ...LW_GOLDEN_RUN_RUNNING }))
  assert.deepEqual([running?.status, running?.active, running?.finished], ['running', true, false])
  // run_status null (unreadable run file): status unknown, nothing folded, no guess.
  const unknown = runView(doc({ ...STUDIO_2026_11_01, run_status: null, active: false, park_reason: null }))
  assert.deepEqual([unknown?.reported, unknown?.status, unknown?.active, unknown?.finished], [true, 'status unknown', false, false])
  // An older Loomwright (no run_status key): worked out from lanes, as before.
  const old = runView(doc(STUDIO_2026_11_01))
  assert.deepEqual([hasRunStatus(doc(STUDIO_2026_11_01)), old?.reported, old?.status, old?.finished], [false, false, 'finished', true])
})

test('parseInbox / parseResources: schema_version 1 documents only; the 18.2.0 text views are not', () => {
  assert.deepEqual(parseInbox(j(STUDIO_INBOX)), { schema_version: 1, parent_run_id: 'automate-2026-11-20-174137', questions: [] })
  assert.equal(parseInbox(j(LW_GOLDEN_INBOX))?.questions?.length, 4)
  assert.equal(parseInbox(INSTALLED_18_2_0_INBOX), null)
  assert.equal(parseInbox(j({ ...STUDIO_INBOX, schema_version: undefined })), null)
  assert.equal(parseResources(j(STUDIO_RESOURCES))?.latest?.machine?.memory_guard, 'ok')
  assert.equal(parseResources(j(LW_GOLDEN_RESOURCES_NONE))?.latest, null)
  assert.equal(parseResources(INSTALLED_18_2_0_RESOURCES), null)
  assert.equal(parseResources(j({ ...STUDIO_RESOURCES, schema_version: 2 })), null)
})

test('warnings from the inbox: one per lane, its count and first question, scope holds included', () => {
  const live = doc({ ...LOOMWRIGHT_GOLDEN_LIVE, ...LW_GOLDEN_RUN_RUNNING })
  const inbox = parseInbox(j(LW_GOLDEN_INBOX))
  assert.deepEqual(
    warnings(live, null, { inbox }).filter((w) => w.kind === 'needs-you').map((w) => w.text),
    [
      'L2 needs you: 1 question(s) — L2 is held before its Supervisor phase (scope_hold): run lane-scope-check L2 — clear ⇒ lane-scope-decide L2 continue; otherwise ask the own…',
      'L1 needs you: 3 question(s) — Which path?'
    ]
  )
  // Without the inbox (older Loomwright): lanes[].questions, as before.
  assert.deepEqual(
    warnings(live, null, { inbox: null }).filter((w) => w.kind === 'needs-you').map((w) => w.text),
    ['L2 needs you: 2 question(s) — Which mode?']
  )
  // An empty inbox still names a lane that waits on the owner by its state.
  assert.deepEqual(
    warnings(live, null, { inbox: parseInbox(j(STUDIO_INBOX)) }).filter((w) => w.kind === 'needs-you').map((w) => w.text),
    ['L2 needs you: awaiting input']
  )
})

test('status-line.sh --json: the facts drawn as the plain line, drain_died as a warning', () => {
  const studio = parseStatusLine(j(STUDIO_STATUS_LINE_JSON))
  assert.ok(studio)
  // The same cells the installed 18.2.0 printed as text for the same checkout.
  assert.equal(`Loomwright · ${statusLineText(studio)}`, STUDIO_STATUS_LINE_TEXT.trim())
  assert.deepEqual(warnings(null, null, { statusJson: studio }).map((w) => `${w.kind}: ${w.text}`), ['drain-died: Supervisor: drain died'])
  const dd = parseStatusLine(j(LW_GOLDEN_STATUS_LINE_DRAIN_DIED))
  assert.ok(dd)
  assert.equal(statusLineText(dd), 'REVIEW · running · feature/x · 2/4 · 42s ago · ⚠ drain died')
  const none = parseStatusLine(j(LW_GOLDEN_STATUS_LINE_NONE))
  assert.ok(none)
  assert.equal(statusLineText(none), 'no run state')
  assert.deepEqual(warnings(null, null, { statusJson: none }), [])
  // 18.2.0 ignores --json and prints its plain line: not the document.
  assert.equal(parseStatusLine(INSTALLED_18_2_0_STATUS_LINE_JSON), null)
  assert.equal(parseStatusLine(j({ ...STUDIO_STATUS_LINE_JSON, schema_version: 2 })), null)
  assert.equal(parseStatusLine(j({ ...STUDIO_STATUS_LINE_JSON, schema_version: undefined })), null)
  assert.deepEqual([ageText(9), ageText(120), ageText(7200), ageText(550527)], ['9s ago', '2m ago', '2h ago', '6d ago'])
})

test('the machine line adds the fleet log from --resources --json; a tripped memory guard warns', () => {
  const resources = parseResources(j(STUDIO_RESOURCES))
  assert.equal(
    machineLine(doc(STUDIO_STATUS_DOC), resources),
    `${machineLine(doc(STUDIO_STATUS_DOC))} · fleet log 2026-11-26T04:10:11Z: lane RSS 0 MB (peak 6360 MB), peak load 123.3`
  )
  // Loomwright's golden carries neither lane_rss_mb: only the peak load shows.
  assert.match(machineLine(doc(STUDIO_STATUS_DOC), parseResources(j(LW_GOLDEN_RESOURCES))) ?? '', / · fleet log 2026-11-03T10:05:00Z: peak load 2\.5$/)
  assert.equal(machineLine(doc(STUDIO_STATUS_DOC), parseResources(j(LW_GOLDEN_RESOURCES_NONE))), machineLine(doc(STUDIO_STATUS_DOC)))
  const tripped = parseResources(j({ ...STUDIO_RESOURCES, latest: { ...STUDIO_RESOURCES.latest, machine: { ...STUDIO_RESOURCES.latest.machine, memory_guard: 'tripped' } } }))
  assert.deepEqual(
    warnings(doc(STUDIO_STATUS_DOC), null, { resources: tripped }).map((w) => `${w.kind}: ${w.text}`),
    ['machine: Fleet log memory guard: tripped (2026-11-26T04:10:11Z)']
  )
})
