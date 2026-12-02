// Phone approval in the plugin worker (docs/PHONE-APPROVAL.md): on its timer the worker reads the
// bots' items itself through the `orca` CLI, runs the one decision (src/proposal.ts), applies an
// approved proposal through the panel's own save path, and appends every outcome to
// `<store>/proposals.log`. No bot is in the write path: a bot can propose and ask, but only an
// Orca-stamped `owner` answer from a pinned device that names the hash writes anything.
//
// Plugin storage (agents are refused writes to the store folder, docs/GUARD.md):
//  - `phone:pinnedDevices` {devices: [{device, pinnedAt}]}: only the owner's panel click changes it.
//    Nothing is pinned by default, so no phone answer is applied until the owner pins a device.
//  - `phone:seenDevices` {devices: {<id>: lastSeenMs}}: every owner device in the items read, for
//    the panel to offer as "seen as owner, not pinned". Seeing a device never trusts it.
//  - `phone:closed` {<hash>: {outcome, at}}: proposals settled (applied at most once).
//  - `phone:logged` {keys: [...]}: audit lines already written, so each is written once.
//  - `phone:bootstrapDevices` {devices, cutoff, frozenAt}: the owner devices Orca dated before
//    FREEZE_CUTOFF, built once on the first round after the upgrade and never grown. Only these may
//    be pinned from the phone (src/pin-request.ts).
//  - `phone:bootstrapPin` {closed: true, reason, device?, …}: set when the first device is pinned,
//    by phone or at the desk. From then on the phone pin path is closed for good.
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { ProjectSaveResult, ProposalDecision, ProposalsView } from './protocol'
import { BOOTSTRAP_KEY, decidePin, frozenDevices, FREEZE_CUTOFF, FROZEN_KEY, PINNED_KEY, type PinDecision } from './pin-request'
import {
  FINAL,
  NO_PINNED,
  beforeHash,
  beforeOf,
  decide,
  fieldsOf,
  mergedDraft,
  ownerDevices,
  proposalsOn,
  receiverBots,
  type Actor,
  type Decision,
  type Found,
  type Item,
  type ItemEvent,
  type LogEntry,
  type Outcome
} from './proposal'
import { storageKey, type ProjectDraft } from './project'
import { RECEIVERS_STORAGE_KEY } from './receivers'

export const PROPOSALS_LOG = 'proposals.log'
export const SEEN_KEY = 'phone:seenDevices'
export const CLOSED_KEY = 'phone:closed'
export const LOGGED_KEY = 'phone:logged'
export const HISTORY_KEY = 'phone:historyScanned'
export { BOOTSTRAP_KEY, FROZEN_KEY, PINNED_KEY }
const MAX_LOGGED = 3000
const MAX_CLOSED = 1000
/** Items read per bot each round (`--all`, newest change first: open ones and those just closed). */
const ITEMS_PER_BOT = 50
/** The one-time history scan for owner devices: pages per bot, and item reads in all. */
const HISTORY_PAGES = 4
const HISTORY_SHOWS = 300
const DEVICE_RE = /^[A-Za-z0-9-]{8,64}$/

export type ItemRow = { number: number; lastEventId: string | null }

export type ProposalsDeps = {
  /** Bot names (`orca bot list --json`): any bot, or Tony, may propose. */
  listBots(): Promise<string[]>
  /** `orca bot item list --bot <b> --all --json`, one page. */
  listItems(bot: string, opts: { limit: number; cursor?: string | null }): Promise<{ items: ItemRow[]; next: string | null }>
  /** `orca bot item show <n> --json`. */
  showItem(number: number): Promise<{ number: number; bot: string | null; events: ItemEvent[] }>
  /** The store folder; throws when there is none, and always under `orca plugin check`. */
  storeDir(): string
  appendText(path: string, text: string): void
  readText(path: string): string | null
  now(): number
  timers: boolean
  refreshMs: number
}

export type ApplyHooks = {
  /** The Projects panel's own save path (GitHub checks included). */
  saveProject(draft: ProjectDraft): Promise<ProjectSaveResult>
  /** The Projects panel's receivers switch. */
  setReceiver(bot: string, accepting: boolean): Promise<void>
}

/** Item number → last event id read and the item read then. */
type Cache = Map<number, { last: string | null; item: Item }>

function errorText(error: unknown): string {
  return String(error instanceof Error ? error.message : error).split('\n')[0]
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** `orca bot item list --json` → rows. */
export function parseItemList(stdout: string): { items: ItemRow[]; next: string | null } {
  const raw = obj(obj(JSON.parse(stdout)).result)
  const items = Array.isArray(raw.items) ? raw.items : []
  return {
    items: items
      .map((i) => obj(i))
      .filter((i) => Number.isInteger(i.number))
      .map((i) => ({ number: i.number as number, lastEventId: typeof i.lastEventId === 'string' ? i.lastEventId : null })),
    next: typeof raw.nextCursor === 'string' && raw.nextCursor ? raw.nextCursor : typeof raw.cursor === 'string' && raw.cursor ? raw.cursor : null
  }
}

/** `orca bot item show <n> --json` → the item's number, owning bot and events. */
export function parseItemShow(stdout: string): { number: number; bot: string | null; events: ItemEvent[] } {
  const raw = obj(obj(JSON.parse(stdout)).result)
  const item = obj(raw.item)
  if (!Number.isInteger(item.number)) throw new Error('item show: no item number')
  const events = (Array.isArray(raw.events) ? raw.events : [])
    .map((e) => obj(e))
    .filter((e) => typeof e.id === 'string' && typeof e.kind === 'string')
    .map((e) => ({ id: e.id as string, kind: e.kind as string, actor: obj(e.actor) as Actor, data: obj(e.data), at: typeof e.at === 'number' ? e.at : undefined }))
  const owner = obj(item.owner)
  return { number: item.number as number, bot: typeof owner.name === 'string' ? owner.name : null, events }
}

export function registerProposals(orca: OrcaWorkerApi, deps: ProposalsDeps, hooks: ApplyHooks): { refresh(): Promise<void>; stop(): void } {
  const cache: Cache = new Map()
  let decision: Decision | null = null
  let pinDecision: PinDecision | null = null
  let readAt: number | null = null
  let readError: string | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let running: Promise<void> | null = null

  const hasStorage = () => orca.grantedCapabilities.includes('storage:own')
  const get = async (key: string) => (hasStorage() ? await orca.storage.get(key) : null)
  const put = async (key: string, value: JsonValue) => {
    if (hasStorage()) await orca.storage.set(key, value)
  }

  type Pin = { device: string; pinnedAt: string; by?: 'phone' }
  async function pinned(): Promise<Pin[]> {
    const list = obj(await get(PINNED_KEY)).devices
    return (Array.isArray(list) ? list : [])
      .map((d) => obj(d))
      .filter((d) => typeof d.device === 'string' && DEVICE_RE.test(d.device) && typeof d.pinnedAt === 'string')
      .map((d) => ({ device: d.device as string, pinnedAt: d.pinnedAt as string, ...(d.by === 'phone' ? { by: 'phone' as const } : {}) }))
  }

  /** The frozen list, or null while it has not been built. */
  async function frozen(): Promise<string[] | null> {
    const raw = await get(FROZEN_KEY)
    if (!raw || typeof raw !== 'object') return null
    const list = obj(raw).devices
    return (Array.isArray(list) ? list : []).filter((d): d is string => typeof d === 'string' && DEVICE_RE.test(d))
  }

  type Bootstrap = { closed: true; reason: string; device?: string; code?: string; item?: number; question?: string; answer?: string; at: string }
  async function bootstrap(): Promise<Bootstrap | null> {
    const raw = obj(await get(BOOTSTRAP_KEY))
    return raw.closed === true ? (raw as unknown as Bootstrap) : null
  }

  /** Closes the phone pin path for good (once; the first reason stays). */
  async function closeBootstrap(value: Omit<Bootstrap, 'closed' | 'at'>): Promise<void> {
    if (await bootstrap()) return
    await put(BOOTSTRAP_KEY, { closed: true, ...value, at: new Date(deps.now()).toISOString() } as unknown as JsonValue)
  }

  async function seen(): Promise<Record<string, number>> {
    const out: Record<string, number> = {}
    for (const [device, at] of Object.entries(obj(obj(await get(SEEN_KEY)).devices))) if (DEVICE_RE.test(device) && typeof at === 'number') out[device] = at
    return out
  }

  async function closed(): Promise<Record<string, { outcome: string; at: string }>> {
    return obj(await get(CLOSED_KEY)) as Record<string, { outcome: string; at: string }>
  }

  async function close(hash: string, outcome: Outcome | 'applying'): Promise<void> {
    const all = await closed()
    all[hash] = { outcome, at: new Date(deps.now()).toISOString() }
    const keys = Object.keys(all).sort((a, b) => String(all[a].at).localeCompare(String(all[b].at)))
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CLOSED))) delete all[k]
    await put(CLOSED_KEY, all as unknown as JsonValue)
  }

  function logFile(): string | null {
    try {
      return `${deps.storeDir()}/${PROPOSALS_LOG}`
    } catch {
      return null
    }
  }

  /** Appends the entries not logged before. Only this worker writes the log. */
  async function writeLog(entries: readonly LogEntry[]): Promise<void> {
    if (!entries.length) return
    const raw = obj(await get(LOGGED_KEY)).keys
    const logged = new Set<string>(Array.isArray(raw) ? (raw as string[]) : [])
    const fresh = entries.filter((e) => !logged.has(e.key))
    if (!fresh.length) return
    const file = logFile()
    if (!file) {
      orca.log(`proposals log not written (no store): ${fresh.map((e) => `${e.outcome} ${e.hash}`).join(', ')}`)
      return
    }
    const at = new Date(deps.now()).toISOString()
    const text = fresh
      .map(({ key: _key, ...e }) => JSON.stringify({ v: 1, at, ...e, actor: e.actor ? { kind: e.actor.kind, ...(e.actor.device ? { device: e.actor.device } : {}), ...(e.actor.botId ? { botId: e.actor.botId } : {}) } : null }))
      .join('\n')
    try {
      deps.appendText(file, `${text}\n`)
    } catch (error) {
      orca.log(`proposals log not written: ${errorText(error)}`)
      return
    }
    for (const e of fresh) logged.add(e.key)
    await put(LOGGED_KEY, { keys: [...logged].slice(-MAX_LOGGED) })
  }

  /** The store values a decision reads: each proposed repo's project and the receivers list. */
  async function storeFor(found: readonly Found[]): Promise<Record<string, unknown>> {
    const store: Record<string, unknown> = { [RECEIVERS_STORAGE_KEY]: await get(RECEIVERS_STORAGE_KEY) }
    for (const f of found) store[storageKey(f.proposal.repo)] = await get(storageKey(f.proposal.repo))
    return store
  }

  async function readItems(history: boolean): Promise<Item[]> {
    const bots = await deps.listBots()
    let shows = 0
    for (const bot of bots) {
      let cursor: string | null = null
      for (let page = 0; page < (history ? HISTORY_PAGES : 1); page++) {
        const list: { items: ItemRow[]; next: string | null } = await deps.listItems(bot, { limit: history ? 100 : ITEMS_PER_BOT, cursor })
        for (const row of list.items) {
          const cached = cache.get(row.number)
          if (cached && cached.last === row.lastEventId) continue
          if (history && ++shows > HISTORY_SHOWS) break
          const shown = await deps.showItem(row.number)
          cache.set(row.number, { last: row.lastEventId, item: { number: shown.number, bot: shown.bot ?? bot, events: shown.events } })
        }
        cursor = list.next
        if (!cursor) break
      }
    }
    return [...cache.values()].map((c) => c.item)
  }

  async function noteDevices(items: readonly Item[]): Promise<void> {
    const known = await seen()
    let changed = false
    for (const item of items) {
      for (const [device, at] of ownerDevices(item.events)) {
        if (!DEVICE_RE.test(device)) continue
        if ((known[device] ?? -1) < at) {
          known[device] = at
          changed = true
        }
      }
    }
    if (changed) await put(SEEN_KEY, { devices: known })
  }

  async function apply(found: Found, actor: Actor | null, answer: string | null): Promise<{ outcome: 'applied' | 'refused'; why?: string }> {
    const base = { repo: found.proposal.repo, item: found.item, question: found.question, answer, actor, hash: found.hash }
    const fields = fieldsOf(found)
    // At most once: closed before anything is written, so a crash part-way never applies it twice.
    await close(found.hash, 'applying')
    const store = await storeFor([found])
    const before = beforeOf(store, found.proposal.repo, receiverBots(found.proposal.after))
    if (beforeHash(before) !== found.proposal.beforeHash) {
      await close(found.hash, 'stale')
      await writeLog([{ key: `stale:${found.hash}`, outcome: 'stale', why: 'the stored settings changed since it was proposed', fields, ...base }])
      return { outcome: 'refused', why: 'stale' }
    }
    let saved: ProjectSaveResult
    try {
      saved = await hooks.saveProject(mergedDraft(found.proposal.repo, before, found.proposal.after))
    } catch (error) {
      saved = { ok: false, reason: errorText(error) }
    }
    if (!saved.ok) {
      await close(found.hash, 'refused')
      await writeLog([{ key: `refused:${found.hash}`, outcome: 'refused', why: saved.reason, fields, ...base }])
      return { outcome: 'refused', why: saved.reason }
    }
    for (const bot of receiverBots(found.proposal.after)) await hooks.setReceiver(bot, found.proposal.after.acceptingReceivers![bot])
    await close(found.hash, 'applied')
    await writeLog([{ key: `applied:${found.hash}`, outcome: 'applied', fields, ...base }])
    orca.log(`proposal ${found.hash} for ${found.proposal.repo} applied (item #${found.item}, ${actor?.kind}${actor?.device ? ` ${actor.device}` : ''})`)
    return { outcome: 'applied' }
  }

  /** The bootstrap pin (src/pin-request.ts): at most one device, ever, and only while none is pinned. */
  async function bootstrapRound(items: readonly Item[]): Promise<void> {
    const pins = await pinned()
    if (pins.length) await closeBootstrap({ reason: `device ${pins[0].device} pinned` })
    const closedNow = await closed()
    const loggedKeys = obj(await get(LOGGED_KEY)).keys
    const ignoredAnswers = new Set((Array.isArray(loggedKeys) ? (loggedKeys as string[]) : []).filter((k) => /^pin:ignored:\d+:/.test(k)).map((k) => k.slice('pin:ignored:'.length)))
    const p = decidePin({
      items,
      frozen: await frozen(),
      closedForGood: !!(await bootstrap()),
      closed: new Set(Object.keys(closedNow).filter((h) => (FINAL as readonly string[]).includes(closedNow[h].outcome) || closedNow[h].outcome === 'applying')),
      ignoredAnswers,
      now: deps.now()
    })
    for (const s of p.settle) await close(s.hash, s.outcome)
    await writeLog(p.log)
    if (p.pin) {
      const { device, found, answer } = p.pin
      // Closed for good, and the code closed, before the pin is written: a crash part-way leaves
      // nothing pinned and the path closed (pin at the desk), never a second phone pin.
      await closeBootstrap({ reason: 'pinned by phone', device, code: found.code, item: found.item, question: found.question, answer: answer.id })
      await close(found.code, 'pinned')
      const rest = (await pinned()).filter((x) => x.device !== device)
      await put(PINNED_KEY, { devices: [...rest, { device, pinnedAt: new Date(deps.now()).toISOString(), by: 'phone' }] })
      await writeLog([{ key: `pin:pinned:${found.code}`, outcome: 'pinned', kind: 'pin', repo: '', item: found.item, question: found.question, answer: answer.id, actor: answer.actor ?? null, hash: found.code, fields: [] }])
      orca.log(`device ${device} pinned by phone (pin request ${found.code}, item #${found.item}); the phone pin path is now closed`)
    }
    pinDecision = p
  }

  async function round(): Promise<void> {
    try {
      const unfrozen = hasStorage() && (await frozen()) === null
      const history = !(await get(HISTORY_KEY)) || unfrozen
      const items = await readItems(history)
      if (history) await put(HISTORY_KEY, true)
      // Built once, from history read at depth and the devices seen before this round's notes.
      if (unfrozen) {
        const devices = frozenDevices(items, await seen())
        await put(FROZEN_KEY, { devices, cutoff: FREEZE_CUTOFF, frozenAt: new Date(deps.now()).toISOString() })
        orca.log(`phone pin: frozen ${devices.length} owner device(s) seen before ${FREEZE_CUTOFF}: ${devices.join(', ') || '(none)'}`)
      }
      await noteDevices(items)
      const found = items.flatMap((item) => proposalsOn(item).found)
      const closedNow = await closed()
      const pins = await pinned()
      const loggedKeys = obj(await get(LOGGED_KEY)).keys
      const ignoredAnswers = new Set((Array.isArray(loggedKeys) ? (loggedKeys as string[]) : []).filter((k) => /^ignored:\d+:/.test(k)).map((k) => k.slice('ignored:'.length)))
      const d = decide({
        ignoredAnswers,
        items,
        store: await storeFor(found),
        pinned: new Set(pins.map((p) => p.device)),
        closed: new Set(Object.keys(closedNow).filter((h) => (FINAL as readonly string[]).includes(closedNow[h].outcome) || closedNow[h].outcome === 'applying')),
        now: deps.now()
      })
      for (const s of d.settle) await close(s.hash, s.outcome)
      await writeLog(d.log)
      for (const { found: f, answer } of d.apply) await apply(f, answer.actor ?? null, answer.id)
      decision = d
      await bootstrapRound(items)
      readAt = deps.now()
      readError = null
    } catch (error) {
      readError = errorText(error)
      orca.log(`proposals: items not read: ${readError}`)
    }
    orca.panels.post('proposals.changed', {})
  }

  function refresh(): Promise<void> {
    if (!running) running = round().finally(() => (running = null))
    return running
  }

  async function view(): Promise<ProposalsView> {
    const pins = await pinned()
    const seenAt = await seen()
    const frozenNow = await frozen()
    const boot = await bootstrap()
    const ids = [...new Set([...pins.map((p) => p.device), ...Object.keys(seenAt)])].sort()
    const closedNow = await closed()
    const file = logFile()
    let log: Record<string, unknown>[] = []
    if (file) {
      const text = deps.readText(file) ?? ''
      log = text
        .split('\n')
        .filter(Boolean)
        .slice(-20)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>]
          } catch {
            return []
          }
        })
    }
    return {
      pending: (decision?.pending ?? [])
        .filter((p) => !closedNow[p.found.hash])
        .map((p) => ({
          repo: p.found.proposal.repo,
          hash: p.found.hash,
          item: p.found.item,
          bot: p.found.bot,
          expiresAt: p.found.proposal.expiresAt,
          newProject: p.newProject,
          stale: p.stale,
          changes: p.changes
        })),
      devices: ids.map((device) => {
        const pin = pins.find((p) => p.device === device)
        return {
          device,
          lastSeen: seenAt[device] ? new Date(seenAt[device]).toISOString() : null,
          pinned: !!pin,
          pinnedAt: pin?.pinnedAt ?? null,
          pinnedBy: pin ? (pin.by ?? 'panel') : null,
          frozen: !!frozenNow?.includes(device)
        }
      }),
      phonePin: {
        state: boot ? 'closed' : frozenNow === null ? 'not-frozen' : 'open',
        frozen: frozenNow ?? [],
        cutoff: FREEZE_CUTOFF,
        byPhone: boot?.device && boot.reason === 'pinned by phone' ? { device: boot.device, at: boot.at, item: boot.item ?? null, code: boot.code ?? null } : null,
        pending: boot ? [] : (pinDecision?.pending ?? []).filter((f) => !closedNow[f.code]).map((f) => ({ code: f.code, item: f.item, bot: f.bot, expiresAt: f.request.expiresAt, device: f.request.device ?? null }))
      },
      notice: pins.length ? null : NO_PINNED,
      log,
      logFile: file,
      readAt: readAt ? new Date(readAt).toISOString() : null,
      ...(readError ? { readError } : {})
    }
  }

  orca.panels.handle('proposals.list', async (input) => {
    if (input?.refresh) await refresh()
    return view()
  })

  orca.panels.handle('proposals.pin', async (input) => {
    const device = typeof input?.device === 'string' ? input.device.trim() : ''
    if (!DEVICE_RE.test(device)) throw Object.assign(new Error('device must be an Orca device id'), { code: 'invalid_params' })
    if (typeof input.pinned !== 'boolean') throw Object.assign(new Error('pinned must be true or false'), { code: 'invalid_params' })
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    const current = await pinned()
    const rest = current.filter((p) => p.device !== device)
    const next = input.pinned ? [...rest, current.find((p) => p.device === device) ?? { device, pinnedAt: new Date(deps.now()).toISOString() }] : rest
    await put(PINNED_KEY, { devices: next })
    if (input.pinned) await closeBootstrap({ reason: `device ${device} pinned in the panel` })
    orca.log(`device ${device} ${input.pinned ? 'pinned' : 'unpinned'} by the owner in the panel`)
    orca.panels.post('proposals.changed', {})
    return view()
  })

  // The desk path (option B): the owner clicks Approve or Reject in the Projects panel.
  orca.panels.handle('proposals.decide', async (input): Promise<ProposalDecision> => {
    const hash = typeof input?.hash === 'string' ? input.hash : ''
    if (typeof input?.approve !== 'boolean') throw Object.assign(new Error('approve must be true or false'), { code: 'invalid_params' })
    const pending = decision?.pending.find((p) => p.found.hash === hash)
    const closedNow = await closed()
    if (!pending || closedNow[hash]) return { ok: false, reason: `no pending proposal ${hash || '(none)'}`, view: await view() }
    const found = pending.found
    const actor: Actor = { kind: 'owner-panel' }
    const base = { repo: found.proposal.repo, item: found.item, question: found.question, answer: null, actor, hash, fields: fieldsOf(found) }
    if (!input.approve) {
      await close(hash, 'rejected')
      await writeLog([{ key: `rejected:${hash}`, outcome: 'rejected', ...base }])
      orca.panels.post('proposals.changed', {})
      return { ok: true, outcome: 'rejected', view: await view() }
    }
    if (deps.now() > Date.parse(found.proposal.expiresAt)) {
      await close(hash, 'expired')
      await writeLog([{ key: `expired:${hash}`, outcome: 'expired', why: `expired at ${found.proposal.expiresAt}`, ...base }])
      return { ok: false, reason: 'the proposal expired', view: await view() }
    }
    const result = await apply(found, actor, null)
    orca.panels.post('proposals.changed', {})
    return result.outcome === 'applied' ? { ok: true, outcome: 'applied', view: await view() } : { ok: false, reason: result.why ?? 'refused', view: await view() }
  })

  if (deps.timers) {
    void refresh()
    timer = setInterval(() => void refresh(), deps.refreshMs)
  }
  return {
    refresh,
    stop: () => {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}
