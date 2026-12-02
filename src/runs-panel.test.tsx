// The Runs panel over a stand-in worker answering with REAL captures: Loomwright main's JSON forms
// (src/fixtures/run-status-json.ts) and the installed 18.2.0's fallback answers.
import { assert, mockHost, mount, test } from 'orca/testing'
import { LOOMWRIGHT_GOLDEN_LIVE, STUDIO_2026_11_01 } from './fixtures/lane-status'
import {
  LW_GOLDEN_INBOX,
  LW_GOLDEN_LIST_ACTIVE,
  LW_GOLDEN_RESOURCES,
  LW_GOLDEN_RUN_PAUSED,
  LW_GOLDEN_RUN_RUNNING,
  STUDIO_INBOX,
  STUDIO_RESOURCES,
  STUDIO_STATUS_LINE_JSON,
  STUDIO_STATUS_LINE_TEXT
} from './fixtures/run-status-json'
import { parseInbox, parseResources, parseRunList, parseStatusLine, type LaneStatusDoc } from './loomwright'
import * as panel from './runs-panel'
import type { ProjectRuns, RunsStatus } from './runs-protocol'

const LW = { dir: '/h/.claude/plugins/cache/atelier/loomwright/18.3.0', version: '18.3.0' }
const OLD = { dir: '/h/.claude/plugins/cache/atelier/loomwright/18.2.0', version: '18.2.0' }
const AT = Date.parse('2026-12-02T12:00:00Z')
const j = (v: unknown) => JSON.stringify(v)
const asDoc = (v: unknown) => v as LaneStatusDoc

function status(projects: ProjectRuns[], over: Partial<RunsStatus> = {}): RunsStatus {
  return { loomwright: LW, projects, upgradeNotice: null, refreshedAt: AT, refreshSeconds: 60, ...over }
}

const [RUNNING, PAUSED] = parseRunList(j(LW_GOLDEN_LIST_ACTIVE)) ?? []

/** Loomwright main: a running run with questions in its inbox, a paused run with its park reason. */
const MAIN: ProjectRuns = {
  repo: 'o/r',
  path: '/work/primary',
  source: 'both',
  discovery: 'list',
  runs: [
    {
      entry: RUNNING,
      lanes: asDoc({ ...LOOMWRIGHT_GOLDEN_LIVE, ...LW_GOLDEN_RUN_RUNNING, parent_run_id: RUNNING.parent_run_id }),
      inbox: parseInbox(j(LW_GOLDEN_INBOX)),
      resources: parseResources(j(LW_GOLDEN_RESOURCES))
    },
    {
      entry: PAUSED,
      lanes: asDoc({ ...STUDIO_2026_11_01, ...LW_GOLDEN_RUN_PAUSED, parent_run_id: PAUSED.parent_run_id }),
      inbox: parseInbox(j(STUDIO_INBOX)),
      resources: parseResources(j(STUDIO_RESOURCES))
    }
  ],
  statusJson: parseStatusLine(j(STUDIO_STATUS_LINE_JSON)),
  statusLine: null,
  fallbacks: []
}

const FALLBACKS = ['lane-status --list --json', 'lane-status --json run_status', 'lane-status --inbox --json', 'lane-status --resources --json', 'status-line.sh --json']

/** The installed 18.2.0: the newest lane table, the plain status line. */
function oldProject(repo: string): ProjectRuns {
  return {
    repo,
    path: `/w/${repo}`,
    source: 'supervisor-dir',
    discovery: 'newest',
    runs: [{ entry: null, lanes: asDoc(STUDIO_2026_11_01), inbox: null, resources: null }],
    statusJson: null,
    statusLine: STUDIO_STATUS_LINE_TEXT.trim(),
    fallbacks: FALLBACKS
  }
}

test('Loomwright main: warnings first (inbox, drain died, park reason), runs by run_status, newest first', async () => {
  let forced = 0
  const h = mockHost({
    requests: {
      'runs.status': (input) => {
        if (input?.force) forced++
        return status([MAIN, { ...MAIN, repo: 'o/quiet', path: '/w/quiet', runs: [], statusJson: parseStatusLine(j({ ...STUDIO_STATUS_LINE_JSON, run_state: 'none', drain_died: false })) }])
      }
    }
  })
  const view = await mount(panel, { host: h })
  assert.deepEqual(view.summary().slice(0, 2), ['Heading "Loomwright runs"', 'Callout danger "5 need attention"'])
  const warn = view.findAll({ type: 'Callout' }).map((c) => JSON.stringify(c))
  assert.equal(warn.length, 1, 'no upgrade notice: every call had its JSON form')
  const tree = JSON.stringify(view.tree())
  // Most urgent first across runs: questions (inbox), the Supervisor's dead drain, the paused run, the machine.
  const order = ['o/r: L2 needs you: 1 question(s)', 'o/r: L1 needs you: 3 question(s) — Which path?', 'o/r: Supervisor: drain died', 'o/r: automate-2026-11-04-090001 paused: token_ceiling', 'o/r: Memory pressure: new lane launches are held']
  for (const text of order) assert.ok(tree.includes(text), text)
  const at = order.map((t) => tree.indexOf(t))
  assert.deepEqual([...at].sort((a, b) => a - b), at)
  assert.ok(tree.indexOf('need attention') < tree.indexOf('automate-2026-11-05-090000'))
  // lanes[].questions is not read when the inbox is there.
  assert.equal(view.find({ type: 'Callout', text: /Which mode\?/ }), null)

  // The Supervisor line drawn from status-line.sh --json.
  assert.ok(view.find({ text: 'Supervisor: LOOP · completed_with_escalation · feature/27b-handover-never-queues-gone-ticket · 6d ago · ⚠ drain died' }))
  // Runs in the worker's order (newest run_started_at first), each with Loomwright's run_status.
  assert.ok(view.find({ text: 'automate-2026-11-05-090000' }) && view.find({ text: 'automate-2026-11-04-090001' }))
  assert.ok(tree.indexOf('"automate-2026-11-05-090000"') < tree.indexOf('"automate-2026-11-04-090001"'))
  assert.ok(view.find({ type: 'Badge', text: 'running' }))
  assert.ok(view.find({ type: 'Badge', text: 'paused' }))
  assert.ok(view.find({ text: 'token_ceiling' }))
  // A paused run's lanes stay open (not folded), the running run's steps show.
  assert.equal(view.find({ type: 'Collapsible' }), null)
  assert.ok(view.find({ text: 'Pick ✓ · [Build running] · Merge' }))
  assert.ok(view.find({ type: 'Link', text: '#208' }))
  // A project whose --list is empty: said so, no run guessed.
  assert.ok(view.find({ text: 'No running or paused lane run (lane-status --list).' }))
  assert.ok(view.find({ text: 'Supervisor: no run state' }))
  // The machine line with the fleet log from --resources --json.
  assert.ok(view.find({ text: /^Machine: load 1 \/ 8 cpus .* · fleet log 2026-11-03T10:05:00Z: peak load 2\.5$/ }))
  assert.ok(view.find({ text: /Loomwright 18\.3\.0 · read-only/ }))

  assert.deepEqual(view.findAll({ type: 'Button' }).length, 1)
  await view.press({ text: 'Refresh' })
  assert.equal(forced, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('installed 18.2.0: the newest lane table and the plain line, and the update notice once', async () => {
  const h = mockHost({
    requests: {
      'runs.status': status([oldProject('o/one'), oldProject('o/two')], { loomwright: OLD, upgradeNotice: 'Loomwright 18.2.0: update for full run status' })
    }
  })
  const view = await mount(panel, { host: h })
  assert.equal(view.findAll({ type: 'Callout', text: /Loomwright 18\.2\.0: update for full run status/ }).length, 1)
  assert.ok(view.find({ type: 'Callout', text: /no machine-readable form of: lane-status --list --json, lane-status --json run_status, lane-status --inbox --json, lane-status --resources --json, status-line\.sh --json/ }))
  // The plain line verbatim, its ⚠ cell lifted into a warning, as before.
  assert.ok(view.find({ text: `Supervisor: ${STUDIO_STATUS_LINE_TEXT.trim()}` }))
  assert.ok(view.find({ type: 'Callout', text: /o\/one: Supervisor: drain died/ }))
  // No run_status: worked out from the lanes, and the finished run folds away.
  assert.equal(view.findAll({ type: 'Badge', text: 'finished' }).length, 2)
  assert.equal(view.find({ type: 'Badge', text: 'done' }), null)
  assert.ok(view.find({ type: 'Collapsible', text: /8 lane\(s\), all finished/ }))
  assert.ok(view.find({ text: /^Machine: load 3\.91 \/ 12 cpus \(ok\) · memory ok · keep-awake held \(caffeinate; Claude app, only while a Code session works\)$/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('Loomwright not installed', async () => {
  const h = mockHost({
    requests: {
      'runs.status': status([], { loomwright: null, reason: 'Loomwright is not installed: no /h/x/<version>/scripts/automate-lanes.sh.' })
    }
  })
  const view = await mount(panel, { host: h })
  assert.ok(view.find({ type: 'Callout', text: /Loomwright is not installed: no \/h\/x/ }))
  assert.equal(view.find({ text: /No Loomwright project here/ }), null)
  await view.unmount()
})

test('no Loomwright project, a list error, and a worker error', async () => {
  const empty = await mount(panel, { host: mockHost({ requests: { 'runs.status': status([]) } }) })
  assert.ok(empty.find({ text: /No Loomwright project here/ }))
  await empty.unmount()
  const listFailed = await mount(panel, {
    host: mockHost({
      requests: { 'runs.status': status([{ ...MAIN, discovery: null, runs: [], listError: 'automate-lanes.sh lane-status failed: timed out' }]) }
    })
  })
  assert.ok(listFailed.find({ text: 'lane-status: automate-lanes.sh lane-status failed: timed out' }))
  assert.equal(listFailed.find({ text: /No running or paused lane run/ }), null)
  await listFailed.unmount()
  const broken = await mount(panel, {
    host: mockHost({
      requests: {
        'runs.status': () => {
          throw new Error('lane-status timed out')
        }
      }
    })
  })
  assert.ok(broken.find({ type: 'Callout', text: /Could not read Loomwright status: .*lane-status timed out/ }))
  await broken.unmount()
})
