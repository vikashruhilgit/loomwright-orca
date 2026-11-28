// runs.status over Orca's mock host, with Loomwright's two commands faked by their REAL output.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { NO_LANE_TABLE, STUDIO_2026_11_01 } from './fixtures/lane-status'
import type { LoomwrightInstall } from './loomwright'
import { registerRuns, type RunsDeps } from './runs-worker'

const LW: LoomwrightInstall = { dir: '/h/.claude/plugins/cache/atelier/loomwright/18.1.2', version: '18.1.2' }
const STUDIO = '/w/loomwright-studio'
const PLAIN = '/w/plain'
const ORCA = '/w/loomwright-orca'

type Call = { script: string; args: string[]; cwd: string }

function deps(over: Partial<RunsDeps> = {}) {
  const calls: Call[] = []
  let clock = Date.parse('2026-11-28T12:00:00Z')
  const d: RunsDeps = {
    async runScript(script, args, cwd) {
      calls.push({ script, args, cwd })
      if (script.endsWith('/automate-lanes.sh')) return JSON.stringify(cwd === STUDIO ? STUDIO_2026_11_01 : NO_LANE_TABLE) + '\n'
      if (script.endsWith('/status-line.sh')) return cwd === STUDIO ? 'Loomwright · LOOP · completed · main · 2d ago\n' : 'Loomwright · no run state\n'
      throw new Error(`unexpected ${script}`)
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

test('runs Loomwright in each Loomwright checkout: a .supervisor/ folder or the project setting', async () => {
  const { d, calls } = deps()
  const { worker } = await start(d, {
    'project:vikashruhilgit/loomwright-orca': { repo: 'vikashruhilgit/loomwright-orca', loomwright: true },
    'project:acme/plain': { repo: 'acme/plain', loomwright: false },
    'project:vikashruhilgit/loomwright': { repo: 'vikashruhilgit/loomwright', loomwright: true }
  })
  const status = await worker.request('runs.status')
  assert.deepEqual(status.loomwright, LW)
  assert.equal(status.refreshSeconds, 45)
  assert.deepEqual(
    status.projects.map((p) => [p.repo, p.path, p.source, p.lanes?.parent_run_id ?? null, p.statusLine, p.laneError ?? null]),
    [
      ['vikashruhilgit/loomwright-studio', STUDIO, 'supervisor-dir', 'automate-2026-11-01-171537', 'Loomwright · LOOP · completed · main · 2d ago', null],
      ['vikashruhilgit/loomwright-orca', ORCA, 'setting', null, 'Loomwright · no run state', null],
      ['vikashruhilgit/loomwright', null, 'setting', null, null, 'Orca has no checkout of this repo on this machine']
    ]
  )
  // Loomwright's own commands, in the checkout, read-only flags only.
  assert.deepEqual(calls.slice(0, 2), [
    { script: `${LW.dir}/scripts/automate-lanes.sh`, args: ['lane-status', '--json'], cwd: STUDIO },
    { script: `${LW.dir}/scripts/status-line.sh`, args: ['--root', STUDIO], cwd: STUDIO }
  ])
  for (const call of calls) assert.ok(!call.args.some((a) => /keep-awake|refresh-readiness|watch|snapshot/.test(a)), call.args.join(' '))
  assert.equal(calls.length, 4, 'acme/plain (no .supervisor, loomwright off), the ssh project and the folder are not run')
  assert.deepEqual(worker.refusals, [])
})

test('answers from a 10 s cache unless forced', async () => {
  const { d, calls, tick } = deps()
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
  const { d, calls } = deps({ findLoomwright: () => null })
  const { worker } = await start(d)
  const status = await worker.request('runs.status')
  assert.equal(status.loomwright, null)
  assert.match(status.reason ?? '', /no \/h\/\.claude\/plugins\/cache\/atelier\/loomwright\/<version>\/scripts\/automate-lanes\.sh/)
  assert.match(status.reason ?? '', /never installs it/)
  assert.deepEqual(status.projects, [])
  assert.equal(calls.length, 0)
})

test('a failing or non-JSON lane-status is reported, not guessed around', async () => {
  const { d } = deps({
    async runScript(script) {
      if (script.endsWith('/automate-lanes.sh')) return 'lane-status: unknown — status unreadable\n'
      throw new Error('status-line.sh --root failed: boom')
    }
  })
  const { worker } = await start(d)
  const [studio] = (await worker.request('runs.status')).projects
  assert.equal(studio.lanes, null)
  assert.match(studio.laneError ?? '', /printed no status document: lane-status: unknown — status unreadable/)
  assert.equal(studio.statusLine, null)
  assert.match(studio.statusError ?? '', /boom/)
})
