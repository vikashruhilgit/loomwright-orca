// Phone approval in the worker (docs/PHONE-APPROVAL.md): src/worker.ts's activate over Orca's mock
// host with fake item reads, a fake GitHub and an in-memory store folder. Covers S2 (applies
// through the panel's save path, at most once, refused on a GitHub refusal), S3 (nothing pinned
// by default; seen devices offered, not trusted; pin and unpin), S4 (the audit log, the desk path).
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { fakeGitHub } from './fake-github'
import { ANSWER_ARROW, approveLabel, ASK_PROMPT, NO_PINNED, newProposal, REJECT_LABEL, type ItemEvent } from './proposal'
import { FROZEN_KEY, HISTORY_KEY, PINNED_KEY, PROPOSALS_LOG, SEEN_KEY, UNTRUSTED_KEY, parseItemList, parseItemShow, type ProposalsDeps } from './proposals-worker'
import { FREEZE_CUTOFF } from './trusted-devices'
import { RECEIVERS_STORAGE_KEY } from './receivers'
import { activateWith, type Backend } from './worker'

const NOW = Date.parse('2026-12-01T10:00:00.000Z')
const STORE = '/data/plugins-data/local.loomwright-orca'
const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
const MAC = 'b3d08790-1111-4222-8333-444444444444'
const TONY = { kind: 'bot', botId: '9d76a689-642c-4328-b75b-2ba5414b6c9c', chatId: 'c1' }

function backend(): Backend {
  const gh = fakeGitHub()
  return {
    github: gh,
    async repoInfo(repo) {
      if (repo.toLowerCase() !== 'acme/sandbox') return null
      return { fullName: 'acme/sandbox', defaultBranch: 'main', allowSquash: true, allowMerge: true, allowRebase: true, deleteBranchOnMerge: false }
    },
    async branchExists(_repo, branch) {
      return branch === 'main'
    },
    async branchProtection() {
      return { state: 'unprotected' as const }
    },
    async branchRules() {
      return []
    },
    async listBots() {
      return []
    },
    async listLabeledPrs() {
      return []
    },
    async prInfo() {
      throw new Error('no PRs')
    },
    async repoOfPath() {
      return null
    }
  }
}

type World = { items: Map<number, { last: string; events: ItemEvent[] }>; files: Map<string, string>; calls: string[] }

function proposalItem(repo: string, after: Record<string, unknown>, store: Record<string, unknown> = {}) {
  const r = newProposal({ repo, after: after as never, now: NOW }, store)
  if (!r.ok) throw new Error(r.problems.join('; '))
  const q: ItemEvent = {
    id: 'e10',
    kind: 'commented',
    actor: TONY,
    data: { text: r.text, ask: { context: r.text, questions: [{ prompt: ASK_PROMPT, options: [{ label: approveLabel(r.hash) }, { label: REJECT_LABEL }] }] } },
    at: NOW + 1000
  }
  return { r, events: [{ id: 'e1', kind: 'made', actor: TONY, data: {}, at: NOW }, q] as ItemEvent[] }
}

function ownerAnswer(id: string, reply: string, device: string, at = NOW + 60_000): ItemEvent {
  return { id, kind: 'commented', actor: { kind: 'owner', device }, data: { text: `${ASK_PROMPT}${ANSWER_ARROW}${reply}`, requestId: 'r', answers: 'e10' }, at }
}

async function start(world: World, opts: { pinned?: string[]; history?: boolean; storage?: Record<string, unknown> } = {}) {
  let dispose = () => {}
  let refresh: () => Promise<void> = async () => {}
  const storage: Record<string, unknown> = { ...(opts.history === false ? {} : { [HISTORY_KEY]: true }) }
  Object.assign(storage, opts.storage ?? {})
  if (opts.pinned) storage[PINNED_KEY] = { devices: opts.pinned.map((device) => ({ device, pinnedAt: '2026-12-01T09:00:00.000Z' })) }
  const host = mockHost({ storage: storage as never, settings: {} })
  const deps: ProposalsDeps = {
    listBots: async () => ['Tony'],
    listItems: async (bot, o) => {
      world.calls.push(`list ${bot} ${o.limit}`)
      return { items: [...world.items].map(([number, i]) => ({ number, lastEventId: i.last })), next: null }
    },
    showItem: async (n) => {
      world.calls.push(`show ${n}`)
      return { number: n, bot: 'Tony', events: world.items.get(n)!.events }
    },
    storeDir: () => STORE,
    appendText: (path, text) => world.files.set(path, (world.files.get(path) ?? '') + text),
    readText: (path) => world.files.get(path) ?? null,
    now: () => NOW + 120_000,
    timers: false,
    refreshMs: 60_000
  }
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        dispose = activateWith(orca, {
          backend,
          now: () => NOW + 120_000,
          hostname: () => 'test',
          timers: false,
          storeDir: () => STORE,
          receivers: { storeDir: () => STORE, writeAtomic: (path, text) => world.files.set(path, text), now: () => NOW + 120_000 },
          proposals: deps
        })
      },
      deactivate: () => dispose()
    },
    { host }
  )
  refresh = async () => {
    await worker.request('proposals.list', { refresh: true })
  }
  return { worker, host, refresh }
}

function logLines(world: World): Record<string, unknown>[] {
  return (world.files.get(`${STORE}/${PROPOSALS_LOG}`) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
}

const SANDBOX = { baseBranch: 'main', mergeRule: 'auto-when-green', acceptingReceivers: { 'pr-merge': true } }

test('S2: a pinned phone "Approve <hash>" writes the project (through the GitHub checks) and the receiver, once', async () => {
  const { r, events } = proposalItem('acme/sandbox', SANDBOX)
  const world: World = { items: new Map([[51, { last: 'e11', events: [...events, ownerAnswer('e11', approveLabel(r.hash), PHONE)] }]]), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { pinned: [PHONE] })
  await refresh()
  const stored = host.data().storage as Record<string, Record<string, unknown>>
  assert.equal(stored['project:acme/sandbox'].mergeRule, 'auto-when-green')
  assert.equal(stored['project:acme/sandbox'].effectiveRule, 'auto-when-green')
  assert.equal(stored['project:acme/sandbox'].mergeMethod, 'squash')
  assert.deepEqual((stored[RECEIVERS_STORAGE_KEY] as unknown as { receivers: { bot: string }[] }).receivers.map((x) => x.bot), ['pr-merge'])
  assert.ok(world.files.get(`${STORE}/handoff-receivers.json`)?.includes('"pr-merge"'))
  const lines = logLines(world)
  assert.deepEqual(lines.map((l) => l.outcome), ['seen', 'applied'])
  const applied = lines[1]
  assert.equal(applied.repo, 'acme/sandbox')
  assert.equal(applied.item, 51)
  assert.equal(applied.answer, 'e11')
  assert.deepEqual(applied.actor, { kind: 'owner', device: PHONE })
  assert.equal(applied.hash, r.hash)
  assert.deepEqual(applied.fields, ['baseBranch', 'mergeRule', 'acceptingReceivers.pr-merge'])
  assert.equal(typeof applied.at, 'string')
  // Read again (a changed item forces a re-read): nothing more is written or logged.
  world.items.get(51)!.last = 'e12'
  stored['project:acme/sandbox'].mergeRule = 'ask'
  await refresh()
  assert.equal((host.data().storage as Record<string, Record<string, unknown>>)['project:acme/sandbox'].mergeRule, 'ask')
  assert.equal(logLines(world).length, 2)
  await worker.deactivate()
})

test('S2 refused: a save GitHub refuses writes nothing and is logged refused: <reason>', async () => {
  const { r, events } = proposalItem('acme/nope', SANDBOX)
  const world: World = { items: new Map([[51, { last: 'e11', events: [...events, ownerAnswer('e11', approveLabel(r.hash), PHONE)] }]]), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { pinned: [PHONE] })
  await refresh()
  const stored = host.data().storage as Record<string, unknown>
  assert.equal(stored['project:acme/nope'], undefined)
  assert.equal(stored[RECEIVERS_STORAGE_KEY], undefined)
  const refused = logLines(world).find((l) => l.outcome === 'refused')
  assert.match(String(refused?.why), /not found on GitHub/)
  await worker.deactivate()
})

test('S3: nothing is pinned by default, so a phone answer is ignored (fail closed) and stays ignored once pinned', async () => {
  const { r, events } = proposalItem('acme/sandbox', SANDBOX)
  const world: World = { items: new Map([[51, { last: 'e11', events: [...events, ownerAnswer('e11', approveLabel(r.hash), PHONE)] }]]), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world)
  await refresh()
  const view = await worker.request('proposals.list', {})
  assert.equal(view.notice, NO_PINNED)
  assert.deepEqual(view.devices, [{ device: PHONE, lastSeen: new Date(NOW + 60_000).toISOString(), pinned: false, pinnedAt: null, frozen: false, trusted: false, untrustedAt: null }])
  assert.deepEqual(view.pending.map((p) => [p.repo, p.hash, p.item, p.newProject, p.stale]), [['acme/sandbox', r.hash, 51, true, false]])
  assert.equal((host.data().storage as Record<string, unknown>)['project:acme/sandbox'], undefined)
  assert.equal(logLines(world).find((l) => l.outcome === 'ignored')?.why, NO_PINNED)

  // The owner pins the phone in the panel: the earlier answer is still not applied.
  const pinned = await worker.request('proposals.pin', { device: PHONE, pinned: true })
  assert.equal(pinned.notice, null)
  assert.equal(pinned.devices[0].pinned, true)
  world.items.get(51)!.last = 'e12'
  await refresh()
  assert.equal((host.data().storage as Record<string, unknown>)['project:acme/sandbox'], undefined)
  const unpinned = await worker.request('proposals.pin', { device: PHONE, pinned: false })
  assert.equal(unpinned.notice, NO_PINNED)
  await worker.deactivate()
})

test('S3: the first start reads history for owner devices: they are offered as seen, never pinned', async () => {
  const world: World = {
    items: new Map([
      [14, { last: 'e5', events: [{ id: 'e5', kind: 'commented', actor: { kind: 'owner', device: MAC }, data: { text: 'ok' }, at: NOW - 86_400_000 }] }],
      [47, { last: 'e9', events: [{ id: 'e9', kind: 'commented', actor: { kind: 'owner', device: PHONE }, data: { text: 'ok' }, at: NOW - 3_600_000 }] }]
    ]),
    files: new Map(),
    calls: []
  }
  const { worker, host, refresh } = await start(world, { history: false })
  await refresh()
  assert.ok(world.calls.includes('list Tony 100'), 'history pages of 100')
  const storage = host.data().storage as Record<string, unknown>
  assert.equal(storage[HISTORY_KEY], true)
  assert.deepEqual(Object.keys((storage[SEEN_KEY] as { devices: Record<string, number> }).devices).sort(), [PHONE, MAC].sort())
  assert.equal(storage[PINNED_KEY], undefined)
  const view = await worker.request('proposals.list', {})
  assert.deepEqual(view.devices.map((d) => [d.device, d.pinned]), [[PHONE, false], [MAC, false]].sort())
  // Unchanged items are not read again.
  world.calls.length = 0
  await refresh()
  assert.deepEqual(world.calls, ['list Tony 50'])
  await worker.deactivate()
})

test('S4 desk path: Approve in the panel applies (actor owner-panel); Reject closes; bad device ids are refused', async () => {
  const { r, events } = proposalItem('acme/sandbox', SANDBOX)
  const world: World = { items: new Map([[51, { last: 'e10', events }]]), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world)
  await refresh()
  const decided = await worker.request('proposals.decide', { hash: r.hash, approve: true })
  assert.equal(decided.ok, true)
  assert.equal((host.data().storage as Record<string, Record<string, unknown>>)['project:acme/sandbox'].baseBranch, 'main')
  assert.deepEqual(logLines(world).at(-1)?.actor, { kind: 'owner-panel' })
  assert.equal(decided.view.pending.length, 0)
  const again = await worker.request('proposals.decide', { hash: r.hash, approve: true })
  assert.equal(again.ok, false)

  const other = proposalItem('acme/sandbox', { mergeRule: 'ask' }, host.data().storage as Record<string, unknown>)
  world.items.set(52, { last: 'e10', events: other.events.map((e) => ({ ...e, at: (e.at ?? 0) + 5000 })) })
  await refresh()
  const rejected = await worker.request('proposals.decide', { hash: other.r.hash, approve: false })
  assert.equal(rejected.ok && rejected.outcome, 'rejected')
  assert.equal((host.data().storage as Record<string, Record<string, unknown>>)['project:acme/sandbox'].mergeRule, 'auto-when-green')
  await assert.rejects(worker.request('proposals.pin', { device: 'x; rm', pinned: true }))
  await worker.deactivate()
})

test('the orca CLI JSON shapes read on 2026-12-01 parse (item list, item show)', () => {
  const list = parseItemList(JSON.stringify({ ok: true, result: { botName: 'Tony', items: [{ number: 51, lastEventId: 'e993', status: 'needs_you' }, { bad: 1 }], counts: {} } }))
  assert.deepEqual(list, { items: [{ number: 51, lastEventId: 'e993' }], next: null })
  const show = parseItemShow(
    JSON.stringify({
      ok: true,
      result: {
        item: { number: 51, owner: { botId: 'b', name: 'Tony' } },
        events: [
          { id: 'e963', kind: 'commented', actor: { kind: 'owner', device: PHONE }, data: { text: 'q → Done', answers: 'e917' }, at: 1 },
          { id: 'e964', kind: 'status', actor: { kind: 'owner', device: PHONE }, data: { from: 'needs_you', to: 'in_progress', cause: 'answer' }, at: 1 },
          { kind: 'broken' }
        ]
      }
    })
  )
  assert.equal(show.number, 51)
  assert.equal(show.bot, 'Tony')
  assert.deepEqual(show.events.map((e) => [e.id, e.actor?.kind]), [['e963', 'owner'], ['e964', 'owner']])
})

// --- Trusted devices (src/trusted-devices.ts) -----------------------------------------------------

const CUTOFF = Date.parse(FREEZE_CUTOFF)
const LATER = 'c0ffee00-2222-4333-8444-555555555555'

/** History before the cutoff: the Mac and the phone answered as the owner; LATER only after it. */
function historyItems(): World['items'] {
  return new Map([
    [14, { last: 'e5', events: [{ id: 'e5', kind: 'commented', actor: { kind: 'owner', device: MAC }, data: { text: 'ok' }, at: CUTOFF - 86_400_000 }] }],
    [47, { last: 'e9', events: [{ id: 'e9', kind: 'commented', actor: { kind: 'owner', device: PHONE }, data: { text: 'ok' }, at: CUTOFF - 60_000 }] }],
    [48, { last: 'e3', events: [{ id: 'e3', kind: 'commented', actor: { kind: 'owner', device: LATER }, data: { text: 'ok' }, at: CUTOFF + 60_000 }] }]
  ])
}

/** A proposal on item `n`, `shift` ms later than the others, answered `reply` by `actor`. */
function answered(world: World, n: number, after: Record<string, unknown>, actor: ItemEvent['actor'], shift: number, store: Record<string, unknown> = {}) {
  const { r, events } = proposalItem('acme/sandbox', after, store)
  const answer = { ...ownerAnswer('e11', approveLabel(r.hash), PHONE, NOW + 60_000 + shift), actor }
  world.items.set(n, { last: 'e11', events: [...events.map((e) => ({ ...e, at: (e.at ?? 0) + shift })), answer] })
  return r
}

const stored = (host: { data(): { storage?: unknown } }) => host.data().storage as Record<string, unknown>
const project = (host: { data(): { storage?: unknown } }) => stored(host)['project:acme/sandbox'] as Record<string, unknown> | undefined

test('trusted: a frozen device approval applies with nothing pinned, and the view marks it trusted', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { history: false })
  await refresh()
  assert.deepEqual((stored(host)[FROZEN_KEY] as { devices: string[] }).devices, [PHONE, MAC].sort(), 'frozen from history before the cutoff only')
  assert.ok(world.calls.includes('list Tony 100'), 'the freeze reads history at depth')
  let view = await worker.request('proposals.list', {})
  assert.equal(view.notice, null)
  assert.deepEqual(view.devices.map((d) => [d.device, d.frozen, d.trusted, d.pinned]), [[PHONE, true, true, false], [MAC, true, true, false], [LATER, false, false, false]].sort())

  answered(world, 51, SANDBOX, { kind: 'owner', device: PHONE }, 0)
  await refresh()
  assert.equal(stored(host)[PINNED_KEY], undefined, 'nothing pinned')
  assert.equal(project(host)?.mergeRule, 'auto-when-green')
  assert.equal(logLines(world).filter((l) => l.outcome === 'applied').length, 1)
  view = await worker.request('proposals.list', {})
  assert.ok(view.devices.every((d) => !d.pinned))
  await worker.deactivate()
})

test('trusted: a device first seen after the cutoff is ignored until pinned at the desk; the frozen list does not grow', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { history: false })
  await refresh()
  answered(world, 51, SANDBOX, { kind: 'owner', device: LATER }, 0)
  await refresh()
  assert.equal(project(host), undefined)
  assert.match(String(logLines(world).find((l) => l.outcome === 'ignored')?.why), new RegExp(`device ${LATER} is not trusted`))

  await worker.request('proposals.pin', { device: LATER, pinned: true })
  answered(world, 52, SANDBOX, { kind: 'owner', device: LATER }, 5000)
  await refresh()
  assert.equal(project(host)?.mergeRule, 'auto-when-green', 'pinned: its new answer applies')
  // LATER answered again after the freeze, and is pinned: it still never joins the frozen list.
  assert.deepEqual((stored(host)[FROZEN_KEY] as { devices: string[] }).devices, [PHONE, MAC].sort())
  await worker.deactivate()
})

test('trusted: an untrusted frozen device is ignored, and stays untrusted after a restart; only a desk Pin trusts it again', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const first = await start(world, { history: false })
  await first.refresh()
  const untrusted = await first.worker.request('proposals.pin', { device: PHONE, pinned: false })
  const row = untrusted.devices.find((d) => d.device === PHONE)!
  assert.deepEqual([row.frozen, row.trusted, row.untrustedAt], [true, false, new Date(NOW + 120_000).toISOString()])
  assert.deepEqual((stored(first.host)[UNTRUSTED_KEY] as { devices: { device: string }[] }).devices.map((d) => d.device), [PHONE])
  answered(world, 51, SANDBOX, { kind: 'owner', device: PHONE }, 0)
  await first.refresh()
  assert.equal(project(first.host), undefined)
  const storage = JSON.parse(JSON.stringify(stored(first.host))) as Record<string, unknown>
  await first.worker.deactivate()

  // A restart over the same storage: the automatic rule does not bring it back.
  const second = await start(world, { storage })
  await second.refresh()
  answered(world, 52, SANDBOX, { kind: 'owner', device: PHONE }, 5000)
  await second.refresh()
  assert.equal(project(second.host), undefined, 'still untrusted after the restart')
  assert.equal((await second.worker.request('proposals.list', {})).devices.find((d) => d.device === PHONE)?.trusted, false)
  assert.deepEqual((stored(second.host)[FROZEN_KEY] as { devices: string[] }).devices, [PHONE, MAC].sort(), 'the frozen list is kept, not rebuilt')

  // The owner pins it at the desk: the revocation is dropped and its next answer applies.
  await second.worker.request('proposals.pin', { device: PHONE, pinned: true })
  assert.deepEqual((stored(second.host)[UNTRUSTED_KEY] as { devices: unknown[] }).devices, [])
  answered(world, 53, SANDBOX, { kind: 'owner', device: PHONE }, 9000)
  await second.refresh()
  assert.equal(project(second.host)?.mergeRule, 'auto-when-green')
  // Unpinning a frozen device untrusts it again (it does not fall back to automatic trust).
  const again = await second.worker.request('proposals.pin', { device: PHONE, pinned: false })
  assert.equal(again.devices.find((d) => d.device === PHONE)?.trusted, false)
  await second.worker.deactivate()
})

test('trusted: a bot-kind answer carrying a frozen device id is ignored', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { history: false })
  await refresh()
  answered(world, 51, SANDBOX, { ...TONY, device: PHONE } as never, 0)
  await refresh()
  assert.equal(project(host), undefined)
  assert.match(String(logLines(world).find((l) => l.outcome === 'ignored')?.why), /answered by bot/)
  await worker.deactivate()
})

test('trusted: an existing frozen list is kept as stored, never rebuilt or grown from new history', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { host, refresh, worker } = await start(world, { storage: { [FROZEN_KEY]: { devices: [MAC], cutoff: FREEZE_CUTOFF, frozenAt: '2026-12-01T10:00:00.000Z' } } })
  await refresh()
  assert.deepEqual((stored(host)[FROZEN_KEY] as { devices: string[] }).devices, [MAC])
  assert.deepEqual(world.calls.filter((c) => c.startsWith('list')), ['list Tony 50'], 'no history re-read')
  answered(world, 51, SANDBOX, { kind: 'owner', device: PHONE }, 0)
  await refresh()
  assert.equal(project(host), undefined, 'the phone is not on the stored list, so not trusted')
  assert.deepEqual((stored(host)[FROZEN_KEY] as { devices: string[] }).devices, [MAC])
  await worker.deactivate()
})
