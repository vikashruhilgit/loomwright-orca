// Phone approval in the worker (docs/PHONE-APPROVAL.md): src/worker.ts's activate over Orca's mock
// host with fake item reads, a fake GitHub and an in-memory store folder. Covers S2 (applies
// through the panel's save path, at most once, refused on a GitHub refusal), S3 (nothing pinned
// by default; seen devices offered, not trusted; pin and unpin), S4 (the audit log, the desk path).
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { fakeGitHub } from './fake-github'
import { ANSWER_ARROW, approveLabel, ASK_PROMPT, NO_PINNED, newProposal, REJECT_LABEL, type ItemEvent } from './proposal'
import { BOOTSTRAP_KEY, FROZEN_KEY, HISTORY_KEY, PINNED_KEY, PROPOSALS_LOG, SEEN_KEY, parseItemList, parseItemShow, type ProposalsDeps } from './proposals-worker'
import { DECLINE_LABEL, FREEZE_CUTOFF, newPinRequest, PIN_CLOSED, PIN_PROMPT, pinLabel } from './pin-request'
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
  assert.deepEqual(view.devices, [{ device: PHONE, lastSeen: new Date(NOW + 60_000).toISOString(), pinned: false, pinnedAt: null, pinnedBy: null, frozen: false }])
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

// --- Bootstrap pin (src/pin-request.ts) -------------------------------------------------------------

const CUTOFF = Date.parse(FREEZE_CUTOFF)
const LATER = 'c0ffee00-2222-4333-8444-555555555555'

function pinItem(device?: string) {
  const r = newPinRequest({ now: NOW, ...(device ? { device } : {}) })
  if (!r.ok) throw new Error(r.problems.join())
  const q: ItemEvent = {
    id: 'e20',
    kind: 'commented',
    actor: TONY,
    data: { text: r.text, ask: { context: r.text, questions: [{ prompt: PIN_PROMPT, options: [{ label: pinLabel(r.code) }, { label: DECLINE_LABEL }] }] } },
    at: NOW + 1000
  }
  return { r, q }
}

function pinAnswer(id: string, reply: string, actor: ItemEvent['actor'], at = NOW + 60_000): ItemEvent {
  return { id, kind: 'commented', actor, data: { text: `${PIN_PROMPT}${ANSWER_ARROW}${reply}`, answers: 'e20' }, at }
}

/** History before the cutoff: the Mac and the phone answered as the owner; LATER only after it. */
function historyItems(): World['items'] {
  return new Map([
    [14, { last: 'e5', events: [{ id: 'e5', kind: 'commented', actor: { kind: 'owner', device: MAC }, data: { text: 'ok' }, at: CUTOFF - 86_400_000 }] }],
    [47, { last: 'e9', events: [{ id: 'e9', kind: 'commented', actor: { kind: 'owner', device: PHONE }, data: { text: 'ok' }, at: CUTOFF - 60_000 }] }],
    [48, { last: 'e3', events: [{ id: 'e3', kind: 'commented', actor: { kind: 'owner', device: LATER }, data: { text: 'ok' }, at: CUTOFF + 60_000 }] }]
  ])
}

test('bootstrap pin: the frozen list is built once from history before the cutoff; the phone pins itself, once, and the path closes', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { history: false })
  await refresh()
  const storage = () => host.data().storage as Record<string, unknown>
  assert.deepEqual((storage()[FROZEN_KEY] as { devices: string[] }).devices, [PHONE, MAC].sort())
  assert.ok(world.calls.includes('list Tony 100'), 'the freeze reads history at depth')
  let view = await worker.request('proposals.list', {})
  assert.equal(view.phonePin?.state, 'open')
  assert.deepEqual(view.devices.filter((d) => d.frozen).map((d) => d.device), [PHONE, MAC].sort())

  // A pin request, answered from the phone itself.
  const { r, q } = pinItem()
  world.items.set(60, { last: 'e21', events: [q, pinAnswer('e21', pinLabel(r.code), { kind: 'owner', device: PHONE })] })
  await refresh()
  const pins = (storage()[PINNED_KEY] as { devices: { device: string; by?: string }[] }).devices
  assert.deepEqual(pins.map((p) => [p.device, p.by]), [[PHONE, 'phone']], 'only the answering device')
  assert.equal((storage()[BOOTSTRAP_KEY] as { closed: boolean; device: string }).device, PHONE)
  const pinned = logLines(world).find((l) => l.outcome === 'pinned')!
  assert.deepEqual([pinned.kind, pinned.hash, pinned.item, pinned.answer, pinned.actor], ['pin', r.code, 60, 'e21', { kind: 'owner', device: PHONE }])
  view = await worker.request('proposals.list', {})
  assert.equal(view.phonePin?.state, 'closed')
  assert.equal(view.phonePin?.byPhone?.device, PHONE)
  assert.equal(view.devices.find((d) => d.device === PHONE)?.pinnedBy, 'phone')
  assert.equal(view.notice, null)

  // The other frozen device answers a second request: closed for good, it pins nothing.
  const second = pinItem(MAC)
  world.items.set(61, { last: 'e21', events: [{ ...second.q, at: NOW + 5000 }, pinAnswer('e21', pinLabel(second.r.code), { kind: 'owner', device: MAC })] })
  // A replay of the first answer (the item re-read) changes nothing either.
  world.items.get(60)!.last = 'e22'
  await refresh()
  assert.deepEqual((storage()[PINNED_KEY] as { devices: { device: string }[] }).devices.map((p) => p.device), [PHONE])
  assert.equal(logLines(world).find((l) => l.outcome === 'refused' && l.hash === second.r.code)?.why, PIN_CLOSED)
  assert.equal(logLines(world).filter((l) => l.outcome === 'pinned').length, 1)

  // Unpinned at the desk: still closed for good; a new phone request is refused.
  await worker.request('proposals.pin', { device: PHONE, pinned: false })
  const third = pinItem()
  world.items.set(62, { last: 'e21', events: [{ ...third.q, at: NOW + 9000 }, pinAnswer('e21', pinLabel(third.r.code), { kind: 'owner', device: PHONE })] })
  await refresh()
  assert.deepEqual((storage()[PINNED_KEY] as { devices: unknown[] }).devices, [])
  assert.equal((await worker.request('proposals.list', {})).phonePin?.state, 'closed')

  // The frozen list never grows: LATER answering again later does not join it.
  assert.deepEqual((storage()[FROZEN_KEY] as { devices: string[] }).devices, [PHONE, MAC].sort())
  await worker.deactivate()
})

test('bootstrap pin: a device first seen after the freeze, or a bot answer, pins nothing; a desk pin closes the path', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { worker, host, refresh } = await start(world, { history: false })
  await refresh()
  const { r, q } = pinItem()
  world.items.set(60, {
    last: 'e22',
    events: [q, pinAnswer('e21', pinLabel(r.code), { kind: 'owner', device: LATER }), pinAnswer('e22', pinLabel(r.code), { ...TONY, device: PHONE } as never)]
  })
  await refresh()
  const storage = () => host.data().storage as Record<string, unknown>
  assert.equal(storage()[PINNED_KEY], undefined)
  const whys = logLines(world).filter((l) => l.outcome === 'ignored').map((l) => String(l.why))
  assert.ok(whys.some((w) => w.includes(`device ${LATER} is not on the frozen list`)))
  assert.ok(whys.some((w) => /answered by bot/.test(w)))
  const view = await worker.request('proposals.list', {})
  assert.deepEqual(view.phonePin?.pending.map((p) => p.code), [r.code])

  // The owner pins the Mac at the desk: the phone path closes, the open request is refused.
  await worker.request('proposals.pin', { device: MAC, pinned: true })
  assert.match(String((storage()[BOOTSTRAP_KEY] as { reason: string }).reason), /pinned in the panel/)
  world.items.get(60)!.events.push(pinAnswer('e23', pinLabel(r.code), { kind: 'owner', device: PHONE }))
  world.items.get(60)!.last = 'e23'
  await refresh()
  assert.deepEqual((storage()[PINNED_KEY] as { devices: { device: string }[] }).devices.map((p) => p.device), [MAC])
  assert.equal(logLines(world).find((l) => l.outcome === 'refused' && l.hash === r.code)?.why, PIN_CLOSED)
  await worker.deactivate()
})

test('bootstrap pin: an existing frozen list is kept as stored, never rebuilt from new history', async () => {
  const world: World = { items: historyItems(), files: new Map(), calls: [] }
  const { host, refresh, worker } = await start(world, { storage: { [FROZEN_KEY]: { devices: [MAC], cutoff: FREEZE_CUTOFF, frozenAt: '2026-12-01T10:00:00.000Z' } } })
  await refresh()
  assert.deepEqual(((host.data().storage as Record<string, unknown>)[FROZEN_KEY] as { devices: string[] }).devices, [MAC])
  assert.deepEqual(world.calls.filter((c) => c.startsWith('list')), ['list Tony 50'], 'no history re-read')
  const { r, q } = pinItem()
  world.items.set(60, { last: 'e21', events: [q, pinAnswer('e21', pinLabel(r.code), { kind: 'owner', device: PHONE })] })
  await refresh()
  assert.equal((host.data().storage as Record<string, unknown>)[PINNED_KEY], undefined, 'the phone is not on the stored list')
  await worker.deactivate()
})
