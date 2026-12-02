// runs.status over Orca's mock host, with Loomwright's commands faked by their REAL output: Loomwright
// main's JSON forms (src/fixtures/run-status-json.ts) and the installed 18.2.0's answers to them.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { LOOMWRIGHT_GOLDEN_LIVE, NO_LANE_TABLE, STUDIO_2026_11_01 } from './fixtures/lane-status'
import {
  INSTALLED_18_2_0_INBOX,
  INSTALLED_18_2_0_LIST_STDERR,
  INSTALLED_18_2_0_RESOURCES,
  INSTALLED_18_2_0_STATUS_LINE_JSON,
  LW_GOLDEN_INBOX,
  LW_GOLDEN_LIST_ACTIVE,
  LW_GOLDEN_RESOURCES,
  LW_GOLDEN_RUN_PAUSED,
  LW_GOLDEN_RUN_RUNNING,
  STUDIO_INBOX,
  STUDIO_LIST_ACTIVE,
  STUDIO_RESOURCES,
  STUDIO_STATUS_DOC,
  STUDIO_STATUS_LINE_JSON
} from './fixtures/run-status-json'
import type { LoomwrightInstall } from './loomwright'
import { realRunsDeps, registerRuns, type RunsDeps } from './runs-worker'

const LW: LoomwrightInstall = { dir: '/h/.claude/plugins/cache/atelier/loomwright/18.3.0', version: '18.3.0' }
const OLD: LoomwrightInstall = { dir: '/h/.claude/plugins/cache/atelier/loomwright/18.2.0', version: '18.2.0' }
const STUDIO = '/w/loomwright-studio'
const PLAIN = '/w/plain'
const ORCA = '/w/loomwright-orca'

type Call = { script: string; args: string[]; cwd: string }
type Answer = (script: string, args: string[], cwd: string) => string

const json = (v: unknown) => JSON.stringify(v) + '\n'
const has = (args: string[], flag: string) => args.includes(flag)

/** Loomwright main (#1066, #1068): every JSON form. The studio has no active run (its real list is
 *  []); `active` lists Loomwright's own list-active golden, one running and two paused runs. */
function mainLoomwright(list: 'studio' | 'active' = 'studio'): Answer {
  const [running, paused1, paused2] = LW_GOLDEN_LIST_ACTIVE
  const docs: Record<string, unknown> = {
    [running.run_file]: { ...LOOMWRIGHT_GOLDEN_LIVE, ...LW_GOLDEN_RUN_RUNNING, parent_run_id: running.parent_run_id },
    [paused1.run_file]: { ...STUDIO_2026_11_01, ...LW_GOLDEN_RUN_PAUSED, parent_run_id: paused1.parent_run_id },
    [paused2.run_file]: { ...NO_LANE_TABLE, run_status: 'paused', active: false, park_reason: null }
  }
  return (script, args, cwd) => {
    if (script.endsWith('/status-line.sh')) return has(args, '--json') ? json(STUDIO_STATUS_LINE_JSON) : 'plain line not expected\n'
    if (has(args, '--list')) return cwd === STUDIO ? json(list === 'studio' ? STUDIO_LIST_ACTIVE : LW_GOLDEN_LIST_ACTIVE) : '[]\n'
    const runFile = args[1]?.endsWith('.md') ? args[1] : null
    if (has(args, '--inbox')) return json(runFile === running.run_file ? LW_GOLDEN_INBOX : STUDIO_INBOX)
    if (has(args, '--resources')) return json(runFile === running.run_file ? LW_GOLDEN_RESOURCES : STUDIO_RESOURCES)
    if (runFile) return json(docs[runFile])
    throw new Error(`no run file passed: ${args.join(' ')}`)
  }
}

/** The installed Loomwright 18.2.0, as captured: --list exits 2, --inbox/--resources print their
 *  text views, status-line.sh ignores --json, and the status document has no run_status. */
function installed18_2_0(): Answer {
  return (script, args, cwd) => {
    if (script.endsWith('/status-line.sh')) return cwd === STUDIO ? INSTALLED_18_2_0_STATUS_LINE_JSON : 'Loomwright · no run state\n'
    if (has(args, '--list')) throw new Error(`automate-lanes.sh lane-status failed: ${INSTALLED_18_2_0_LIST_STDERR.trim()}`)
    if (has(args, '--inbox')) return INSTALLED_18_2_0_INBOX
    if (has(args, '--resources')) return INSTALLED_18_2_0_RESOURCES
    return json(cwd === STUDIO ? STUDIO_2026_11_01 : NO_LANE_TABLE)
  }
}

function deps(answer: Answer, over: Partial<RunsDeps> = {}) {
  const calls: Call[] = []
  let clock = Date.parse('2026-12-02T12:00:00Z')
  const d: RunsDeps = {
    async runScript(script, args, cwd) {
      calls.push({ script, args, cwd })
      return answer(script, args, cwd)
    },
    findLoomwright: () => LW,
    searchedAt: '/h/.claude/plugins/cache/atelier/loomwright',
    exists: (path) => path === `${STUDIO}/.supervisor`,
    repoOfPath: async (path) =>
      ({ [STUDIO]: 'vikashruhilgit/loomwright-studio', [PLAIN]: 'acme/plain', [ORCA]: 'vikashruhilgit/loomwright-orca' })[path] ?? null,
    now: () => clock,
    ...over
  }
  return { d, calls, tick: (ms: number) => (clock += ms) }
}

async function start(d: RunsDeps, storage: Record<string, unknown> = {}) {
  const host = mockHost({
    storage: storage as never,
    settings: { statusRefreshSeconds: 45 },
    results: {
      'project.list': {
        projects: [
          { id: 'p1', name: 'studio', kind: 'git', hostId: 'local', path: STUDIO },
          { id: 'p2', name: 'plain', kind: 'git', hostId: 'local', path: PLAIN },
          { id: 'p3', name: 'orca', kind: 'git', hostId: 'local', path: ORCA },
          { id: 'p4', name: 'remote', kind: 'git', hostId: 'ssh:box', path: '/srv/x' },
          { id: 'p5', name: 'notes', kind: 'folder', hostId: 'local', path: '/w/notes' }
        ],
        truncated: false
      }
    }
  })
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => registerRuns(orca, d) }, { host, events: [], hooks: [] })
  return { worker, host }
}

const READ_ONLY = /keep-awake|refresh-readiness|watch|snapshot/

test('Loomwright main: active runs from --list, then each run, its inbox and resources; status-line --json', async () => {
  const { d, calls } = deps(mainLoomwright('active'))
  const { worker } = await start(d, {
    'project:vikashruhilgit/loomwright-orca': { repo: 'vikashruhilgit/loomwright-orca', loomwright: true },
    'project:acme/plain': { repo: 'acme/plain', loomwright: false },
    'project:vikashruhilgit/loomwright': { repo: 'vikashruhilgit/loomwright', loomwright: true }
  })
  const status = await worker.request('runs.status')
  assert.deepEqual(status.loomwright, LW)
  assert.equal(status.upgradeNotice, null)
  assert.equal(status.refreshSeconds, 45)
  const [studio, orca, missing] = status.projects
  assert.equal(studio.discovery, 'list')
  assert.deepEqual(studio.fallbacks, [])
  // Newest run_started_at first, ties by run id descending: Loomwright's own order, kept.
  assert.deepEqual(
    studio.runs.map((r) => [r.entry?.parent_run_id, r.lanes?.run_status, r.lanes?.park_reason ?? null, r.inbox?.questions?.length ?? null]),
    [
      ['automate-2026-11-05-090000', 'running', null, 4],
      ['automate-2026-11-04-090001', 'paused', 'token_ceiling', 0],
      ['automate-2026-11-04-090000', 'paused', null, 0]
    ]
  )
  assert.equal(studio.runs[0].resources?.peak?.load1, 2.5)
  assert.equal(studio.statusJson?.phase, 'LOOP')
  assert.equal(studio.statusJson?.drain_died, true)
  assert.equal(studio.statusLine, null)
  assert.deepEqual([orca.discovery, orca.runs, orca.statusJson?.run_state], ['list', [], 'present'])
  assert.deepEqual([missing.repo, missing.path, missing.discovery, missing.listError], ['vikashruhilgit/loomwright', null, null, 'Orca has no checkout of this repo on this machine'])

  // Loomwright's own commands, in the checkout, each run by its run file; read-only flags only.
  const studioCalls = calls.filter((c) => c.cwd === STUDIO).map((c) => `${c.script.split('/').pop()} ${c.args.join(' ')}`)
  const [running] = LW_GOLDEN_LIST_ACTIVE
  assert.deepEqual(studioCalls.slice(0, 4), [
    `automate-lanes.sh lane-status --list --json --root ${STUDIO}`,
    `automate-lanes.sh lane-status ${running.run_file} --json`,
    `automate-lanes.sh lane-status ${running.run_file} --inbox --json`,
    `automate-lanes.sh lane-status ${running.run_file} --resources --json`
  ])
  assert.equal(studioCalls.at(-1), `status-line.sh --json --root ${STUDIO}`)
  assert.equal(studioCalls.length, 1 + 3 * 3 + 1)
  for (const call of calls) assert.ok(!call.args.some((a) => READ_ONLY.test(a)), call.args.join(' '))
  assert.ok(!calls.some((c) => c.cwd === PLAIN), 'acme/plain (no .supervisor, loomwright off) is not run')
  assert.deepEqual(worker.refusals, [])
})

test("the studio's real list is empty: no run read, no lane table guessed", async () => {
  const { d, calls } = deps(mainLoomwright('studio'))
  const { worker } = await start(d)
  const [studio] = (await worker.request('runs.status')).projects
  assert.deepEqual([studio.discovery, studio.runs, studio.fallbacks], ['list', [], []])
  assert.deepEqual(
    calls.filter((c) => c.cwd === STUDIO).map((c) => c.args.join(' ')),
    [`lane-status --list --json --root ${STUDIO}`, `--json --root ${STUDIO}`]
  )
})

test('installed 18.2.0: every JSON call falls back to the call before it, once per version, and says so', async () => {
  const { d, calls } = deps(installed18_2_0(), { findLoomwright: () => OLD })
  const { worker } = await start(d)
  const status = await worker.request('runs.status')
  assert.equal(status.upgradeNotice, 'Loomwright 18.2.0: update for full run status')
  const [studio] = status.projects
  assert.equal(studio.discovery, 'newest')
  assert.deepEqual(studio.fallbacks, [
    'lane-status --list --json',
    'lane-status --json run_status',
    'lane-status --inbox --json',
    'lane-status --resources --json',
    'status-line.sh --json'
  ])
  assert.equal(studio.listError, undefined)
  assert.equal(studio.runs.length, 1)
  const [run] = studio.runs
  assert.deepEqual([run.entry, run.lanes?.parent_run_id, run.inbox, run.resources, run.extrasError], [null, 'automate-2026-11-01-171537', null, null, undefined])
  assert.equal(studio.statusJson, null)
  assert.equal(studio.statusLine, 'Loomwright · LOOP · completed_with_escalation · feature/27b-handover-never-queues-gone-ticket · 6d ago · ⚠ drain died')
  assert.deepEqual(
    calls.filter((c) => c.cwd === STUDIO).map((c) => c.args.join(' ')),
    [`lane-status --list --json --root ${STUDIO}`, 'lane-status --json', 'lane-status --inbox --json', 'lane-status --resources --json', `--json --root ${STUDIO}`, `--root ${STUDIO}`]
  )
  // Remembered per Loomwright directory: the next refresh runs only the calls that work.
  calls.length = 0
  await worker.request('runs.status', { force: true })
  assert.deepEqual(
    calls.filter((c) => c.cwd === STUDIO).map((c) => c.args.join(' ')),
    ['lane-status --json', `--root ${STUDIO}`]
  )
  assert.equal((await worker.request('runs.status', { force: true })).upgradeNotice, 'Loomwright 18.2.0: update for full run status')
})

test('a JSON form that only some calls support falls back for those calls alone', async () => {
  // A Loomwright with --list and the status document's run_status, but no --inbox/--resources JSON.
  const main = mainLoomwright('active')
  const { d } = deps((script, args, cwd) => (has(args, '--inbox') ? INSTALLED_18_2_0_INBOX : has(args, '--resources') ? INSTALLED_18_2_0_RESOURCES : main(script, args, cwd)))
  const { worker } = await start(d)
  const status = await worker.request('runs.status')
  const [studio] = status.projects
  assert.deepEqual(studio.fallbacks, ['lane-status --inbox --json', 'lane-status --resources --json'])
  assert.equal(studio.discovery, 'list')
  assert.ok(studio.runs.every((r) => r.inbox === null && r.resources === null))
  assert.equal(status.upgradeNotice, 'Loomwright 18.3.0: update for full run status')
})

test('a missing or unknown schema_version is not the document: fall back, never read its fields', async () => {
  const main = mainLoomwright('studio')
  const { d } = deps((script, args, cwd) => {
    if (script.endsWith('/status-line.sh')) return has(args, '--json') ? json({ ...STUDIO_STATUS_LINE_JSON, schema_version: 2 }) : 'Loomwright · PLAN\n'
    return main(script, args, cwd)
  })
  const { worker } = await start(d)
  const [studio] = (await worker.request('runs.status')).projects
  assert.equal(studio.statusJson, null)
  assert.equal(studio.statusLine, 'Loomwright · PLAN')
  assert.deepEqual(studio.fallbacks, ['status-line.sh --json'])
})

test('a JSON call that fails for another reason is an error, not a fallback', async () => {
  const main = mainLoomwright('studio')
  const { d } = deps((script, args, cwd) => {
    if (has(args, '--list')) throw new Error('automate-lanes.sh lane-status failed: timed out')
    if (script.endsWith('/status-line.sh')) throw new Error('status-line.sh --json failed: boom')
    return main(script, args, cwd)
  })
  const { worker } = await start(d)
  const status = await worker.request('runs.status')
  const [studio] = status.projects
  assert.deepEqual([studio.discovery, studio.runs, studio.fallbacks], [null, [], []])
  assert.match(studio.listError ?? '', /timed out/)
  assert.match(studio.statusError ?? '', /boom/)
  assert.equal(status.upgradeNotice, null)
})

test('answers from a 10 s cache unless forced', async () => {
  const { d, calls, tick } = deps(mainLoomwright('studio'))
  const { worker } = await start(d)
  await worker.request('runs.status')
  await worker.request('runs.status')
  assert.equal(calls.length, 2)
  await worker.request('runs.status', { force: true })
  assert.equal(calls.length, 4)
  tick(11_000)
  await worker.request('runs.status')
  assert.equal(calls.length, 6)
})

test('Loomwright not installed: says where it looked, runs nothing', async () => {
  const { d, calls } = deps(mainLoomwright(), { findLoomwright: () => null })
  const { worker } = await start(d)
  const status = await worker.request('runs.status')
  assert.equal(status.loomwright, null)
  assert.equal(status.upgradeNotice, null)
  assert.match(status.reason ?? '', /no \/h\/\.claude\/plugins\/cache\/atelier\/loomwright\/<version>\/scripts\/automate-lanes\.sh/)
  assert.match(status.reason ?? '', /never installs it/)
  assert.deepEqual(status.projects, [])
  assert.equal(calls.length, 0)
})

test('a failing or non-JSON lane-status document is reported, not guessed around', async () => {
  const { d } = deps((script, args) => {
    if (has(args, '--list')) throw new Error(`automate-lanes.sh lane-status failed: ${INSTALLED_18_2_0_LIST_STDERR.trim()}`)
    if (script.endsWith('/automate-lanes.sh')) return 'lane-status: unknown — status unreadable\n'
    throw new Error('status-line.sh --root failed: boom')
  })
  const { worker } = await start(d)
  const [studio] = (await worker.request('runs.status')).projects
  const [run] = studio.runs
  assert.equal(run.lanes, null)
  assert.match(run.laneError ?? '', /printed no status document: lane-status: unknown — status unreadable/)
  assert.equal(studio.statusLine, null)
  assert.match(studio.statusError ?? '', /boom/)
})

test("the real runScript carries the script's stderr, so 18.2.0's exit 2 reads as an unknown flag", async () => {
  const real = realRunsDeps({
    execFile: (_file, args, _options, cb) => {
      if (args.includes('--list')) cb(Object.assign(new Error('Command failed'), { code: 2 }), '', INSTALLED_18_2_0_LIST_STDERR)
      else cb(null, 'ok\n', '')
      return undefined
    },
    readdir: () => [],
    exists: () => true,
    home: '/h',
    repoOfPath: async () => null
  })
  await assert.rejects(real.runScript('/lw/scripts/automate-lanes.sh', ['lane-status', '--list', '--json'], STUDIO), /lane-status: unknown flag '--list'/)
  assert.equal(await real.runScript('/lw/scripts/automate-lanes.sh', ['lane-status', '--json'], STUDIO), 'ok\n')
})
