// work.status over Orca's mock host, with GitHub, the bot list and the handoff log faked from
// fixtures: what is read (and what is not), the cache, and that nothing is written.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { BOTS, COMMENTS, LOG_TEXT, NOW, PULLS, REPO } from './fixtures/work'
import { HANDOFF_LOG_FILE } from './handoff-log'
import { parsePulls } from './work'
import { registerWork, WORK_CACHE_MS, type WorkDeps } from './work-worker'

const STORE = '/data/plugins-data/local.loomwright-orca'

function deps(over: Partial<WorkDeps> = {}) {
  const calls: string[] = []
  let clock = NOW
  const d: WorkDeps = {
    github: (settings) => {
      calls.push(`gh ${settings.ghPath ?? 'default'}`)
      return {
        async openPulls(repo) {
          calls.push(`pulls ${repo}`)
          if (repo !== REPO) throw new Error('gh api repos/x failed: HTTP 404')
          return parsePulls(JSON.stringify(PULLS))
        },
        async listComments(repo, pr) {
          calls.push(`comments ${repo}#${pr}`)
          return COMMENTS[pr] ?? []
        }
      }
    },
    async listBots() {
      calls.push('bots')
      return BOTS
    },
    storeDir: () => STORE,
    readText: (path) => {
      calls.push(`read ${path}`)
      return path === `${STORE}/${HANDOFF_LOG_FILE}` ? LOG_TEXT : null
    },
    now: () => clock,
    ...over
  }
  return { d, calls, tick: (ms: number) => (clock += ms) }
}

const PROJECT = { repo: REPO, baseBranch: 'main', mergeRule: 'auto-when-green', devBot: 'widgets-dev' }

async function start(d: WorkDeps, storage: Record<string, unknown> = { [`project:${REPO}`]: PROJECT }) {
  const host = mockHost({ storage: storage as never, settings: { ghPath: '/opt/gh', statusRefreshSeconds: 45 } })
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => registerWork(orca, d) }, { host, events: [], hooks: [] })
  return { worker, host }
}

test('per set-up project: bots, open PRs, claims of labelled PRs only, rounds from the log', async () => {
  const { d, calls } = deps()
  const { worker } = await start(d, { [`project:${REPO}`]: PROJECT, 'project:acme/gone': { ...PROJECT, repo: 'acme/gone', devBot: null }, other: { x: 1 } })
  const s = await worker.request('work.status')
  assert.deepEqual(s.projects.map((p) => p.repo), ['acme/gone', REPO])
  assert.match(s.projects[0].error ?? '', /GitHub could not be read: .*HTTP 404/)
  const w = s.projects[1]
  assert.equal(w.prs.length, 6)
  assert.deepEqual(w.devBot, { name: 'widgets-dev', source: 'settings', exists: true })
  assert.equal(w.prs.find((p) => p.pr === 42)?.handedToPrMerge, true)
  assert.equal(w.prs.find((p) => p.pr === 42)?.handoffs?.lastSent?.round, 2)
  // #46 has no label and no log entry: its comments are never read.
  assert.ok(!calls.includes(`comments ${REPO}#46`))
  assert.deepEqual(calls.filter((c) => c.startsWith('comments')).sort(), [41, 42, 43, 44, 45].map((n) => `comments ${REPO}#${n}`))
  assert.ok(calls.includes('gh /opt/gh'))
  assert.deepEqual(s.warnings.map((x) => [x.kind, x.pr]), [['parked-unheld', 44], ['round-max', 45], ['expired-claim', 43]])
  assert.deepEqual(s.log, { file: `${STORE}/${HANDOFF_LOG_FILE}`, entries: 9, skipped: 0, missing: false })
  // statusRefreshSeconds 45 is under the Work panel's floor.
  assert.equal(s.refreshSeconds, 60)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('answers from a 30 s cache unless forced; repeat requests share one read', async () => {
  const { d, calls, tick } = deps()
  const { worker } = await start(d)
  const [a, b] = await Promise.all([worker.request('work.status'), worker.request('work.status')])
  assert.equal(a.refreshedAt, b.refreshedAt)
  assert.equal(calls.filter((c) => c === 'bots').length, 1)
  tick(WORK_CACHE_MS - 1)
  await worker.request('work.status')
  assert.equal(calls.filter((c) => c === 'bots').length, 1)
  await worker.request('work.status', { force: true })
  assert.equal(calls.filter((c) => c === 'bots').length, 2)
  tick(WORK_CACHE_MS)
  await worker.request('work.status')
  assert.equal(calls.filter((c) => c === 'bots').length, 3)
  await assert.rejects(worker.request('work.status', 'x' as never), (e: unknown) => (e as { code?: string }).code === 'invalid_params')
  await worker.deactivate()
})

test('an ambiguous store: the log is reported unreadable with the reason, and no folder is read', async () => {
  const { d, calls } = deps({
    storeDir: () => {
      throw new Error('Loomwright store: two installs. Not guessing')
    }
  })
  const { worker } = await start(d)
  const s = await worker.request('work.status')
  assert.deepEqual([s.log.file, s.log.missing, s.log.error], ['', true, 'Loomwright store: two installs. Not guessing'])
  assert.equal(calls.some((c) => c.startsWith('read ')), false)
  await worker.deactivate()
})

test('no log yet, a bot list that fails, and the worker never writes storage', async () => {
  const { d } = deps({
    readText: () => null,
    listBots: async () => {
      throw new Error('orca bot list failed: not running')
    }
  })
  const { worker, host } = await start(d)
  const before = JSON.stringify(host.data())
  const s = await worker.request('work.status')
  assert.equal(s.log.missing, true)
  assert.match(s.botsError ?? '', /not running/)
  assert.deepEqual(s.projects[0].prMerge, { exists: null })
  assert.equal(s.warnings.some((x) => x.kind === 'no-pr-merge'), false)
  assert.equal(JSON.stringify(host.data()), before)
  assert.deepEqual(host.calls.map((c) => c.method).filter((m) => !/^(storage\.(get|keys)|settings\.get|log)$/.test(m)), [])
  await worker.deactivate()
})
