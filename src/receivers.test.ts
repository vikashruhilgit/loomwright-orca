// Handoff receiver readiness (docs/HANDOFF.md, "Receiver readiness"): the decision table, the
// stored list's validation, switching on and off, and the worker's mirror (written on start and on
// every change, never under `orca plugin check`).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { nodeBudgetFs } from './budget-worker'
import {
  formatReceiversMirror,
  isCheckedReceiver,
  parseReceiversMirror,
  RECEIVER_EXIT,
  RECEIVERS_FILE,
  RECEIVERS_STORAGE_KEY,
  receiversFrom,
  receiverStatus,
  setAccepting
} from './receivers'
import { registerReceivers, type ReceiversDeps } from './receivers-worker'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const SINCE = '2026-12-01T09:00:00.000Z'
const mirror = (bots: string[]) => ({ text: formatReceiversMirror(bots.map((bot) => ({ bot, since: SINCE })), NOW), file: '/s/handoff-receivers.json' })

test('the decision table: accepting 0, not accepting 11, unknown 20 (missing, not JSON, not v1)', () => {
  const rows: [string, Parameters<typeof receiverStatus>[1], boolean, number, string | null][] = [
    ['listed', mirror(['pr-merge']), true, 0, SINCE],
    ['empty list (the default)', mirror([]), false, 11, null],
    ['another bot listed', mirror(['other-merge']), false, 11, null],
    ['no mirror', { text: null, why: 'no receivers mirror at /s/handoff-receivers.json' }, false, 20, null],
    ['not JSON', { text: '{', file: '/s/f' }, false, 20, null],
    ['not v1', { text: JSON.stringify({ v: 2, receivers: [{ bot: 'pr-merge', since: SINCE }] }), file: '/s/f' }, false, 20, null],
    ['receivers not a list', { text: JSON.stringify({ v: 1, receivers: { 'pr-merge': true } }), file: '/s/f' }, false, 20, null],
    ['an entry with no since does not switch it on', { text: JSON.stringify({ v: 1, receivers: [{ bot: 'pr-merge' }] }), file: '/s/f' }, false, 11, null]
  ]
  for (const [name, read, accepting, exit, since] of rows) {
    const answer = receiverStatus('pr-merge', read)
    assert.equal(answer.status.accepting, accepting, name)
    assert.equal(answer.exit, exit, name)
    assert.equal(answer.status.since, since, name)
    assert.equal(answer.status.v, 1, name)
    assert.equal(answer.status.receiver, 'pr-merge', name)
    assert.ok(answer.status.reason.length > 0, name)
  }
  assert.deepEqual(RECEIVER_EXIT, { accepting: 0, notAccepting: 11, unknown: 20, badInput: 2 })
  assert.match(receiverStatus('pr-merge', mirror([])).status.reason, /Bots that accept PR handoffs/)
  assert.match(receiverStatus('pr-merge', { text: null, why: 'no store' }).status.reason, /^unknown: no store/)
  // The exact output keys, in order: the contract callers parse.
  assert.deepEqual(Object.keys(receiverStatus('pr-merge', mirror(['pr-merge'])).status), ['v', 'receiver', 'accepting', 'reason', 'since'])
})

test('names are exact: case and look-alikes do not match', () => {
  assert.equal(receiverStatus('PR-MERGE', mirror(['pr-merge'])).exit, 11)
  assert.equal(receiverStatus('pr-merge2', mirror(['pr-merge'])).exit, 11)
})

test('only handovers to pr-merge are checked; a claim handed back to a dev bot never is', () => {
  assert.equal(isCheckedReceiver('pr-merge'), true)
  assert.equal(isCheckedReceiver('widgets-dev'), false)
  assert.equal(isCheckedReceiver('loomwright@host'), false)
})

test('receiversFrom keeps valid entries once each and names what it dropped', () => {
  const { receivers, problems } = receiversFrom({
    receivers: [
      { bot: 'pr-merge', since: SINCE },
      { bot: 'pr-merge', since: '2026-12-01T09:30:00Z' },
      { bot: 'none', since: SINCE },
      { bot: 'has space', since: SINCE },
      { bot: 'x', since: 'yesterday' },
      'pr-merge'
    ]
  })
  assert.deepEqual(receivers, [{ bot: 'pr-merge', since: SINCE }])
  assert.equal(problems.length, 5)
  assert.deepEqual(receiversFrom(null), { receivers: [], problems: [] })
  assert.deepEqual(receiversFrom(undefined).receivers, [])
  assert.deepEqual(receiversFrom('pr-merge').problems, ['receivers is not a list'])
})

test('setAccepting: on records since, on again keeps it, off removes it', () => {
  const on = setAccepting([], 'pr-merge', true, NOW)
  assert.deepEqual(on, [{ bot: 'pr-merge', since: '2026-12-01T10:00:00.000Z' }])
  assert.deepEqual(setAccepting(on, 'pr-merge', true, NOW + 60_000), on)
  assert.deepEqual(setAccepting(on, 'pr-merge', false, NOW), [])
  assert.deepEqual(setAccepting([], 'pr-merge', false, NOW), [])
})

test('the mirror round-trips', () => {
  const parsed = parseReceiversMirror(formatReceiversMirror([{ bot: 'pr-merge', since: SINCE }], NOW))
  assert.deepEqual(parsed, { ok: true, receivers: [{ bot: 'pr-merge', since: SINCE }], writtenAt: '2026-12-01T10:00:00.000Z' })
  assert.deepEqual(parseReceiversMirror(null), { ok: false, why: 'no receivers mirror' })
})

// --- The worker ---------------------------------------------------------------------------------

function tempStore(): string {
  return mkdtempSync(`${tmpdir()}/receivers-`)
}

async function mounted(deps: ReceiversDeps, storage: Record<string, never> | Record<string, unknown> = {}) {
  let api: OrcaWorkerApi | null = null
  let ready: Promise<void> = Promise.resolve()
  const worker = await mountWorker(
    { default: (orca: OrcaWorkerApi) => void ((api = orca), (ready = registerReceivers(orca, deps).ready)) },
    { host: mockHost({ storage: storage as never }) }
  )
  await ready
  return { worker, orca: api! }
}

test('worker: on start the mirror says what storage says, an empty list by default', async () => {
  const dir = tempStore()
  try {
    const { worker } = await mounted({ storeDir: () => dir, writeAtomic: nodeBudgetFs().writeAtomic, now: () => NOW })
    const read = { text: readFileSync(`${dir}/${RECEIVERS_FILE}`, 'utf8'), file: `${dir}/${RECEIVERS_FILE}` }
    assert.equal(receiverStatus('pr-merge', read).exit, 11)
    const list = await worker.request('receivers.list')
    assert.deepEqual(list, { receivers: [], mirror: `${dir}/${RECEIVERS_FILE}`, problems: [] })
    assert.deepEqual(readdirSync(dir), [RECEIVERS_FILE]) // no temp file left
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker: receivers.set switches pr-merge on (since kept on a repeat) and off; the mirror follows each change', async () => {
  const dir = tempStore()
  let now = NOW
  try {
    const { worker, orca } = await mounted({ storeDir: () => dir, writeAtomic: nodeBudgetFs().writeAtomic, now: () => now })
    const mirrorAnswer = () => receiverStatus('pr-merge', { text: readFileSync(`${dir}/${RECEIVERS_FILE}`, 'utf8'), file: 'f' })
    const on = await worker.request('receivers.set', { bot: 'pr-merge', accepting: true })
    assert.deepEqual(on.receivers, [{ bot: 'pr-merge', since: '2026-12-01T10:00:00.000Z' }])
    assert.deepEqual(mirrorAnswer(), { status: { v: 1, receiver: 'pr-merge', accepting: true, reason: 'pr-merge accepts PR handoffs (switched on by the owner)', since: '2026-12-01T10:00:00.000Z' }, exit: 0 })
    assert.deepEqual(await orca.storage.get(RECEIVERS_STORAGE_KEY), { receivers: [{ bot: 'pr-merge', since: '2026-12-01T10:00:00.000Z' }] })
    now += 3_600_000
    await worker.request('receivers.set', { bot: 'pr-merge', accepting: true })
    assert.equal(mirrorAnswer().status.since, '2026-12-01T10:00:00.000Z')
    const off = await worker.request('receivers.set', { bot: 'pr-merge', accepting: false })
    assert.deepEqual(off.receivers, [])
    assert.equal(mirrorAnswer().exit, 11)
    await assert.rejects(() => worker.request('receivers.set', { bot: 'none', accepting: true }), /bot must be/)
    await assert.rejects(() => worker.request('receivers.set', { bot: 'pr-merge', accepting: 'yes' } as never), /accepting/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker: a stored list is mirrored on start', async () => {
  const dir = tempStore()
  try {
    await mounted({ storeDir: () => dir, writeAtomic: nodeBudgetFs().writeAtomic, now: () => NOW }, { [RECEIVERS_STORAGE_KEY]: { receivers: [{ bot: 'pr-merge', since: SINCE }] } })
    const answer = receiverStatus('pr-merge', { text: readFileSync(`${dir}/${RECEIVERS_FILE}`, 'utf8'), file: 'f' })
    assert.equal(answer.exit, 0)
    assert.equal(answer.status.since, SINCE)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker: no store (orca plugin check, or none on disk): nothing written, and the list says why', async () => {
  const writes: string[] = []
  const { worker } = await mounted({
    storeDir: () => {
      throw new Error('orca plugin check: no store')
    },
    writeAtomic: (path) => void writes.push(path),
    now: () => NOW
  })
  const list = await worker.request('receivers.list')
  assert.equal(list.mirror, null)
  assert.match(String(list.mirrorError), /no store/)
  assert.deepEqual(writes, [])
})
