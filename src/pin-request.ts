// Bootstrap pin (docs/PHONE-APPROVAL.md "First device from the phone"): while no device is
// pinned, the owner may pin the device he answers from, from that device, by answering a pin
// request on an Orca item. One time: once any device is pinned, this path is closed for good, and
// further pins and every unpin are desk-only (the Projects panel).
//
// Only devices FROZEN as seen-as-owner before this feature could exist qualify: owner-kind item
// events Orca dated before PR #29's merge (FREEZE_CUTOFF). A device paired later has a new device
// id, so it can never be on the list; writing Orca's items database defeats approvals themselves
// equally. So a bootstrap pin trusts exactly what an approval trusts, no less (the full argument:
// docs/PHONE-APPROVAL.md).
//
// The request is untrusted input, like a proposal: this module holds its one format and the one
// decision (item events + frozen list + clock → outcomes), shared by the `pin-request` CLI and
// the worker. Pure apart from sha256 and random bytes (node:crypto).
import { randomBytes } from 'node:crypto'
import {
  ANSWER_ARROW,
  canonicalJson,
  eventOrder,
  latestQuestion,
  shortHash,
  type Actor,
  type Item,
  type ItemEvent,
  type LogEntry,
  type Outcome
} from './proposal'

/** PR #29 (phone approval, cbe051c) merged at this time. Owner devices Orca saw before it are the
 *  only ones a phone answer may pin. Fixed in code: it never moves. */
export const FREEZE_CUTOFF = '2026-12-01T03:46:09.000Z'
/** Plugin storage keys (src/proposals-worker.ts writes them; the CLI only reads). */
export const PINNED_KEY = 'phone:pinnedDevices'
export const FROZEN_KEY = 'phone:bootstrapDevices'
export const BOOTSTRAP_KEY = 'phone:bootstrapPin'
export const PIN_FENCE = 'loomwright-pin-request v1'
export const PIN_PROMPT = 'Pin this device for Loomwright approvals?'
export const PIN_PREFIX = 'Pin '
export const DECLINE_LABEL = 'Cancel'
export const PIN_EXPIRY_HOURS = 24
export const PIN_CLOSED = 'a device is pinned: the phone pin is closed for good; pin and unpin in the Projects panel'
const DEVICE_RE = /^[A-Za-z0-9-]{8,64}$/
const NONCE_RE = /^[0-9a-f]{16}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
/** How far a request's createdAt may run ahead of the question's Orca time. */
const CLOCK_SKEW_MS = 10 * 60_000

/** `device` is optional: when set, only that device may answer (and is the one pinned). */
export type PinRequest = { createdAt: string; device?: string; expiresAt: string; nonce: string }

export function pinLabel(code: string): string {
  return `${PIN_PREFIX}${code}`
}

export function pinCode(request: PinRequest): string {
  return shortHash(canonicalJson(request))
}

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_RE.test(value)
}

/** The item text: what `pin-request` prints, the bot posts as the question's comment, and the
 *  worker re-renders to compare byte for byte. */
export function renderPinRequest(request: PinRequest): string {
  const code = pinCode(request)
  return [
    'Pin a device for Loomwright phone approvals',
    '',
    request.device
      ? `Answering from device ${request.device} pins that device, and only it.`
      : 'Answering pins the device you answer from, and only it. It must be one Orca saw answering as you before 2026-12-01.',
    'After the first pin, pins and unpins are made only in the Projects panel at the desk.',
    '',
    `Expires ${request.expiresAt}. Answer "${pinLabel(code)}" to pin; any other answer pins nothing.`,
    '',
    '```' + PIN_FENCE,
    canonicalJson(request),
    '```',
    `Code: ${code}`
  ].join('\n')
}

/** A new request, expiring in 24 h. */
export function newPinRequest(input: { now: number; device?: string; nonce?: string }): { ok: true; request: PinRequest; code: string; text: string } | { ok: false; problems: string[] } {
  if (input.device !== undefined && !isDeviceId(input.device)) return { ok: false, problems: ['device must be an Orca device id'] }
  const request: PinRequest = {
    createdAt: new Date(input.now).toISOString(),
    ...(input.device ? { device: input.device } : {}),
    expiresAt: new Date(input.now + PIN_EXPIRY_HOURS * 3_600_000).toISOString(),
    nonce: input.nonce ?? randomBytes(8).toString('hex')
  }
  return { ok: true, request, code: pinCode(request), text: renderPinRequest(request) }
}

/** The request in a question's context: exactly one fenced block of canonical JSON. */
export function parsePinRequest(context: string): { ok: true; request: PinRequest; code: string } | { ok: false; why: string } {
  const fences = context.split('```' + PIN_FENCE).length - 1
  if (fences !== 1) return { ok: false, why: fences ? 'more than one pin request block' : 'no pin request block' }
  const match = context.match(new RegExp('```' + PIN_FENCE + '\\n([^\\n]*)\\n```'))
  if (!match) return { ok: false, why: 'the pin request block is not one line of JSON' }
  let raw: unknown
  try {
    raw = JSON.parse(match[1])
  } catch {
    return { ok: false, why: 'the pin request block is not JSON' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'the pin request is not an object' }
  const r = raw as Partial<PinRequest>
  const keys = Object.keys(raw).sort().join(',')
  if (keys !== 'createdAt,expiresAt,nonce' && keys !== 'createdAt,device,expiresAt,nonce') return { ok: false, why: `the pin request has keys ${keys}` }
  if (r.device !== undefined && !isDeviceId(r.device)) return { ok: false, why: 'the pin request’s device is not a device id' }
  if (typeof r.nonce !== 'string' || !NONCE_RE.test(r.nonce)) return { ok: false, why: 'nonce is not 16 hex digits' }
  if (typeof r.createdAt !== 'string' || !ISO_RE.test(r.createdAt) || typeof r.expiresAt !== 'string' || !ISO_RE.test(r.expiresAt)) {
    return { ok: false, why: 'createdAt / expiresAt are not ISO times' }
  }
  const span = Date.parse(r.expiresAt) - Date.parse(r.createdAt)
  if (!(span > 0 && span <= PIN_EXPIRY_HOURS * 3_600_000)) return { ok: false, why: `expiresAt is not within ${PIN_EXPIRY_HOURS} h after createdAt` }
  const request = raw as PinRequest
  if (canonicalJson(request) !== match[1]) return { ok: false, why: 'the pin request block is not canonical JSON' }
  return { ok: true, request, code: pinCode(request) }
}

/** A pin request question found on an item. */
export type PinFound = { item: number; bot: string | null; question: string; at: number; context: string; request: PinRequest; code: string }

type Ask = { context?: unknown; questions?: unknown }

function askOf(event: ItemEvent): Ask | null {
  if (event.kind !== 'commented' || !event.data) return null
  const ask = event.data.ask
  return ask && typeof ask === 'object' ? (ask as Ask) : null
}

/** The pin request questions on an item, and the malformed ones (each with why). */
export function pinRequestsOn(item: Item): { found: PinFound[]; bad: { item: number; question: string; why: string }[] } {
  const found: PinFound[] = []
  const bad: { item: number; question: string; why: string }[] = []
  for (const e of item.events) {
    const ask = askOf(e)
    if (!ask || typeof ask.context !== 'string' || !ask.context.includes('```' + PIN_FENCE)) continue
    const parsed = parsePinRequest(ask.context)
    if (!parsed.ok) {
      bad.push({ item: item.number, question: e.id, why: parsed.why })
      continue
    }
    const qs = Array.isArray(ask.questions) ? (ask.questions as { prompt?: unknown; options?: { label?: unknown }[] }[]) : []
    const labels = qs.length === 1 && Array.isArray(qs[0].options) ? qs[0].options.map((o) => o?.label) : []
    if (qs.length !== 1 || qs[0].prompt !== PIN_PROMPT || labels.length !== 2 || labels[0] !== pinLabel(parsed.code) || labels[1] !== DECLINE_LABEL) {
      bad.push({ item: item.number, question: e.id, why: `the question is not "${PIN_PROMPT}" with options "${pinLabel(parsed.code)}" and "${DECLINE_LABEL}"` })
      continue
    }
    const at = typeof e.at === 'number' ? e.at : 0
    if (Date.parse(parsed.request.createdAt) > at + CLOCK_SKEW_MS) {
      bad.push({ item: item.number, question: e.id, why: `createdAt ${parsed.request.createdAt} is after the question was asked` })
      continue
    }
    found.push({ item: item.number, bot: item.bot, question: e.id, at, context: ask.context, request: parsed.request, code: parsed.code })
  }
  return { found, bad }
}

/** The owner devices Orca dated before the cutoff, from item events (events with no time do not
 *  count) and from the seen-devices record (a last-seen time before the cutoff means it answered
 *  before then). The worker stores this once and never grows it. */
export function frozenDevices(items: readonly Item[], seen: Record<string, number>, cutoff: number = Date.parse(FREEZE_CUTOFF)): string[] {
  const out = new Set<string>()
  for (const item of items) {
    for (const e of item.events) {
      const device = e.actor?.kind === 'owner' ? e.actor.device : undefined
      if (isDeviceId(device) && typeof e.at === 'number' && e.at > 0 && e.at < cutoff) out.add(device)
    }
  }
  for (const [device, at] of Object.entries(seen)) if (isDeviceId(device) && typeof at === 'number' && at > 0 && at < cutoff) out.add(device)
  return [...out].sort()
}

/** The reply in a pin answer's text, or null when the text is not one. */
export function pinReplyOf(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const head = `${PIN_PROMPT}${ANSWER_ARROW}`
  if (!text.startsWith(head) || text.includes('\n')) return null
  return text.slice(head.length)
}

export type PinDecideInput = {
  items: readonly Item[]
  /** The stored frozen list; null while it has not been built (nothing can be pinned then). */
  frozen: readonly string[] | null
  /** True once any device has been pinned, by phone or at the desk: the path is closed for good. */
  closedForGood: boolean
  /** Codes already closed. */
  closed: ReadonlySet<string>
  /** Answers already ignored, as `<item>:<event id>`: they stay ignored. */
  ignoredAnswers?: ReadonlySet<string>
  now: number
}

export type PinDecision = {
  log: LogEntry[]
  settle: { hash: string; outcome: Outcome }[]
  /** At most one: the device to pin, the request and the answer. */
  pin: { device: string; found: PinFound; answer: ItemEvent } | null
  /** Open requests, for the panel. */
  pending: PinFound[]
}

const entry = (f: PinFound, outcome: Outcome, extra: Partial<LogEntry> = {}): LogEntry => ({
  key: `pin:${outcome}:${f.code}`,
  outcome,
  kind: 'pin',
  repo: '',
  item: f.item,
  question: f.question,
  answer: null,
  actor: null,
  hash: f.code,
  fields: [],
  ...extra
})

/** The bootstrap pin decision over every item read this round. */
export function decidePin(input: PinDecideInput): PinDecision {
  const out: PinDecision = { log: [], settle: [], pin: null, pending: [] }
  const all: { found: PinFound; events: readonly ItemEvent[] }[] = []
  for (const item of input.items) {
    const { found, bad } = pinRequestsOn(item)
    for (const b of bad) {
      out.log.push({ key: `pin:ignored:bad:${b.item}:${b.question}`, outcome: 'ignored', kind: 'pin', why: b.why, repo: '', item: b.item, question: b.question, answer: null, actor: null, hash: '', fields: [] })
    }
    for (const f of found) all.push({ found: f, events: item.events })
  }
  const closed = new Set(input.closed)
  const close = (f: PinFound, outcome: Outcome, extra: Partial<LogEntry> = {}) => {
    closed.add(f.code)
    out.settle.push({ hash: f.code, outcome })
    out.log.push(entry(f, outcome, extra))
  }
  for (const { found } of all) if (!closed.has(found.code)) out.log.push(entry(found, 'seen', { key: `pin:seen:${found.code}:${found.item}:${found.question}` }))
  const frozen = new Set(input.frozen ?? [])
  // Oldest question first, so of two answered requests the earlier answer pins.
  all.sort((a, b) => a.found.at - b.found.at || a.found.item - b.found.item || eventOrder(a.found.question) - eventOrder(b.found.question))

  for (const { found, events } of all) {
    if (closed.has(found.code)) continue
    if (input.closedForGood || out.pin) {
      close(found, 'refused', { why: PIN_CLOSED })
      continue
    }
    const pin = pinLabel(found.code)
    const latest = latestQuestion(events)
    const expiresAt = Date.parse(found.request.expiresAt)
    const answers = events
      .filter((e) => e.kind === 'commented' && eventOrder(e.id) > eventOrder(found.question))
      .filter((e) => e.data?.answers === found.question || (typeof e.data?.text === 'string' && e.data.text.includes(pin)))
      .sort((a, b) => eventOrder(a.id) - eventOrder(b.id))
    let decided = false
    for (const answer of answers) {
      if (input.ignoredAnswers?.has(`${found.item}:${answer.id}`)) continue
      const actor: Actor | null = answer.actor ?? null
      const at = { answer: answer.id, actor }
      const ignore = (why: string) => out.log.push(entry(found, 'ignored', { key: `pin:ignored:${found.item}:${answer.id}`, why, ...at }))
      if (actor?.kind !== 'owner') {
        ignore(`answered by ${actor?.kind ?? 'unknown'}${actor?.botId ? ` ${actor.botId}` : ''}, not the owner`)
        continue
      }
      if (answer.data?.answers !== found.question) {
        ignore('not an answer to the pin request question')
        continue
      }
      if (latest !== found.question) {
        ignore(`answers ${found.question}, but the item's latest question is ${latest}`)
        continue
      }
      const reply = pinReplyOf(answer.data?.text)
      if (reply === DECLINE_LABEL) {
        close(found, 'rejected', at)
        decided = true
        break
      }
      if (reply !== pin) {
        ignore(`the reply is not "${pin}" or "${DECLINE_LABEL}"`)
        continue
      }
      if (input.now > expiresAt || (typeof answer.at === 'number' && answer.at > expiresAt)) {
        close(found, 'expired', { ...at, why: `expired at ${found.request.expiresAt}` })
        decided = true
        break
      }
      const device = actor.device
      if (!isDeviceId(device)) {
        ignore('the answer carries no device id')
        continue
      }
      if (found.request.device && found.request.device !== device) {
        ignore(`the request is for device ${found.request.device}; device ${device} answered (a device pins only itself)`)
        continue
      }
      if (input.frozen === null) {
        ignore('the frozen list of owner devices is not built yet')
        continue
      }
      if (!frozen.has(device)) {
        ignore(`device ${device} is not on the frozen list (owner devices Orca saw before ${FREEZE_CUTOFF}): pin it in the Projects panel`)
        continue
      }
      if (renderPinRequest(found.request) !== found.context.replace(/\s+$/, '')) {
        ignore('the item text differs from what pin-request renders for this request')
        continue
      }
      out.pin = { device, found, answer }
      decided = true
      break
    }
    if (decided) continue
    if (input.now > expiresAt) {
      close(found, 'expired', { why: `expired at ${found.request.expiresAt}` })
      continue
    }
    out.pending.push(found)
  }
  return out
}
