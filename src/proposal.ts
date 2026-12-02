// Phone-approvable project setup (docs/PHONE-APPROVAL.md; the requirement is
// docs/requirements/phone-approval.md). A bot proposes a project's settings as an Orca item
// question; the plugin worker reads the item itself and applies the settings only on an
// Orca-stamped `owner` answer, from a pinned device, that names the proposal's hash.
//
// The proposal is untrusted input. This module holds the one format (canonical JSON, the hash, the
// item text) and the one decision (item events + store + pinned devices + clock → outcomes), both
// used by the `propose` CLI and the worker, so what the owner reads is what the worker applies.
//
// Pure apart from sha256 (node:crypto): the worker and the CLI pass plain data in.
import { createHash } from 'node:crypto'
import { draftProblems, isRepo, storageKey, type ProjectDraft } from './project'
import { isReceiverName, RECEIVERS_STORAGE_KEY, receiversFrom } from './receivers'

/** The PROJECTS.md fields the panel saves, besides `repo` (the proposal's own key). */
export const PROJECT_FIELDS = [
  'baseBranch',
  'mergeRule',
  'mergeMethod',
  'deleteBranch',
  'requiredChecks',
  'loomwright',
  'devBot',
  'askVia',
  'mergers',
  'askBeforePush'
] as const
export type ProjectField = (typeof PROJECT_FIELDS)[number]
/** The bots that accept PR handoffs (src/receivers.ts), as `{bot: on}`. */
export const RECEIVERS_FIELD = 'acceptingReceivers'
export const FENCE = 'loomwright-proposal v1'
export const ASK_PROMPT = 'Apply this project setup?'
export const APPROVE_PREFIX = 'Approve '
export const REJECT_LABEL = 'Reject'
export const DEFAULT_EXPIRY_HOURS = 24
export const MAX_EXPIRY_HOURS = 72
/** Orca joins a question's prompt and the owner's reply with this in the answer's text. */
export const ANSWER_ARROW = ' → '
export const NO_PINNED = 'no pinned devices: approve in the panel or pin a device'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type ProposalAfter = { [K in ProjectField]?: Json } & { acceptingReceivers?: Record<string, boolean> }
export type Proposal = { repo: string; after: ProposalAfter; beforeHash: string; createdAt: string; expiresAt: string }
/** What a proposal changes from: the stored project's fields (null: a new project), and whether
 *  each bot it names accepts handoffs now. */
export type Before = { project: Record<string, Json> | null; receivers: Record<string, boolean> }
export type Change = { field: string; from: string; to: string }

/** `pinned`: a bootstrap pin request (src/pin-request.ts) pinned the answering device. */
export type Outcome = 'seen' | 'applied' | 'pinned' | 'rejected' | 'expired' | 'superseded' | 'stale' | 'ignored' | 'refused'
/** Outcomes that close a proposal or a pin request: it is never looked at again. */
export const FINAL: readonly Outcome[] = ['applied', 'pinned', 'rejected', 'expired', 'superseded', 'stale', 'refused']

const HASH_RE = /^[0-9a-f]{12}$/
/** How far a proposal's createdAt may run ahead of the question's Orca time. */
const CLOCK_SKEW_MS = 10 * 60_000
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

// --- Format --------------------------------------------------------------------------------------

/** JSON with every object's keys sorted and no whitespace; `undefined` members dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('not JSON: a non-finite number')
    if (value === undefined || typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol') throw new Error('not JSON')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
}

/** sha256 of the text, first 12 hex digits. */
export function shortHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
}

export function proposalHash(proposal: Proposal): string {
  return shortHash(canonicalJson(proposal))
}

export function approveLabel(hash: string): string {
  return `${APPROVE_PREFIX}${hash}`
}

/** The bots a proposal switches, sorted. */
export function receiverBots(after: ProposalAfter): string[] {
  return Object.keys(after.acceptingReceivers ?? {}).sort()
}

/** The stored state a proposal for `repo` naming `bots` changes from, out of the store's
 *  key → value map (storage.json, or the worker's storage reads). */
export function beforeOf(store: Record<string, unknown>, repo: string, bots: readonly string[]): Before {
  const raw = store[storageKey(repo)]
  let project: Record<string, Json> | null = null
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    project = {}
    for (const field of PROJECT_FIELDS) {
      const v = (raw as Record<string, unknown>)[field]
      if (v !== undefined) project[field] = v as Json
    }
  }
  const on = new Set(receiversFrom(store[RECEIVERS_STORAGE_KEY]).receivers.map((r) => r.bot))
  const receivers: Record<string, boolean> = {}
  for (const bot of [...bots].sort()) receivers[bot] = on.has(bot)
  return { project, receivers }
}

export function beforeHash(before: Before): string {
  return shortHash(canonicalJson(before))
}

/** The project draft a proposal saves: the stored fields with the proposed ones over them. */
export function mergedDraft(repo: string, before: Before, after: ProposalAfter): ProjectDraft {
  const fields: Record<string, unknown> = { ...(before.project ?? {}) }
  for (const field of PROJECT_FIELDS) if (after[field] !== undefined) fields[field] = after[field]
  return { ...fields, repo } as ProjectDraft
}

function show(value: Json | undefined): string {
  if (value === undefined || value === null) return '(none)'
  if (typeof value === 'string') return value
  return canonicalJson(value)
}

/** Each field the proposal changes, in a fixed order: project fields, then receivers. */
export function changesOf(before: Before, after: ProposalAfter): Change[] {
  const out: Change[] = []
  for (const field of PROJECT_FIELDS) {
    if (after[field] === undefined) continue
    const from = before.project?.[field]
    if (from !== undefined && canonicalJson(from) === canonicalJson(after[field])) continue
    out.push({ field, from: show(from), to: show(after[field]) })
  }
  for (const bot of receiverBots(after)) {
    const to = after.acceptingReceivers![bot]
    const from = before.receivers[bot] ?? false
    if (from !== to) out.push({ field: `${RECEIVERS_FIELD}.${bot}`, from: from ? 'on' : 'off', to: to ? 'on' : 'off' })
  }
  return out
}

/** The item text: what `propose` prints, the bot posts as the question's comment (its context),
 *  and the worker re-renders to compare, byte for byte, before it applies. */
export function renderProposal(proposal: Proposal, before: Before): string {
  const hash = proposalHash(proposal)
  const changes = changesOf(before, proposal.after)
  return [
    `Project setup proposal: ${proposal.repo}${before.project ? '' : ' (new project)'}`,
    '',
    'Changes:',
    ...changes.map((c) => `- ${c.field}: ${c.from} → ${c.to}`),
    '',
    `Expires ${proposal.expiresAt}. Answer "${approveLabel(hash)}" to write exactly this; any other answer writes nothing.`,
    '',
    '```' + FENCE,
    canonicalJson(proposal),
    '```',
    `Hash: ${hash}`
  ].join('\n')
}

// --- Validation ----------------------------------------------------------------------------------

/** The proposed fields' problems; empty when they are well formed. Unknown fields are refused. */
export function afterProblems(after: unknown): string[] {
  if (!after || typeof after !== 'object' || Array.isArray(after)) return ['the proposed fields must be an object']
  const problems: string[] = []
  const allowed = new Set<string>([...PROJECT_FIELDS, RECEIVERS_FIELD])
  for (const key of Object.keys(after)) {
    if (key === 'repo') problems.push('repo is the proposal’s own key, not a field to change')
    else if (!allowed.has(key)) problems.push(`${key} is not a field a proposal can carry (allowed: ${[...allowed].join(', ')})`)
  }
  const receivers = (after as ProposalAfter).acceptingReceivers
  if (receivers !== undefined) {
    if (!receivers || typeof receivers !== 'object' || Array.isArray(receivers)) problems.push(`${RECEIVERS_FIELD} must be an object of bot name → true/false`)
    else {
      for (const [bot, on] of Object.entries(receivers)) {
        if (!isReceiverName(bot)) problems.push(`${RECEIVERS_FIELD}: ${JSON.stringify(bot).slice(0, 60)} is not a bot name`)
        if (typeof on !== 'boolean') problems.push(`${RECEIVERS_FIELD}.${bot} must be true or false`)
      }
    }
  }
  return problems
}

/** The whole proposal's problems against the state it changes from (empty: it can be proposed). */
export function proposalProblems(proposal: Proposal, before: Before): string[] {
  if (!isRepo(proposal.repo)) return [`repo must be owner/name, got ${JSON.stringify(proposal.repo ?? null)}`]
  const problems = afterProblems(proposal.after)
  if (problems.length) return problems
  problems.push(...draftProblems(mergedDraft(proposal.repo, before, proposal.after)))
  if (!problems.length && changesOf(before, proposal.after).length === 0) problems.push('the proposal changes nothing')
  return problems
}

/** A new proposal: `after` checked, `beforeHash` of the state it changes from, 24 h expiry. */
export function newProposal(
  input: { repo: string; after: ProposalAfter; now: number; expiryHours?: number },
  store: Record<string, unknown>
): { ok: true; proposal: Proposal; hash: string; text: string; before: Before } | { ok: false; problems: string[] } {
  const hours = input.expiryHours ?? DEFAULT_EXPIRY_HOURS
  if (!(hours > 0 && hours <= MAX_EXPIRY_HOURS)) return { ok: false, problems: [`expiry must be between 0 and ${MAX_EXPIRY_HOURS} hours`] }
  const shape = afterProblems(input.after)
  if (shape.length || !isRepo(input.repo)) return { ok: false, problems: isRepo(input.repo) ? shape : [`repo must be owner/name, got ${JSON.stringify(input.repo ?? null)}`, ...shape] }
  const before = beforeOf(store, input.repo, receiverBots(input.after))
  const proposal: Proposal = {
    repo: input.repo,
    after: JSON.parse(canonicalJson(input.after)) as ProposalAfter,
    beforeHash: beforeHash(before),
    createdAt: new Date(input.now).toISOString(),
    expiresAt: new Date(input.now + hours * 3_600_000).toISOString()
  }
  const problems = proposalProblems(proposal, before)
  if (problems.length) return { ok: false, problems }
  return { ok: true, proposal, hash: proposalHash(proposal), text: renderProposal(proposal, before), before }
}

/** The proposal in an item question's context: exactly one fenced block, holding canonical JSON
 *  of a well-formed proposal. */
export function parseProposal(context: string): { ok: true; proposal: Proposal; hash: string } | { ok: false; why: string } {
  const fences = context.split('```' + FENCE).length - 1
  if (fences !== 1) return { ok: false, why: fences ? 'more than one proposal block' : 'no proposal block' }
  const match = context.match(new RegExp('```' + FENCE + '\\n([^\\n]*)\\n```'))
  if (!match) return { ok: false, why: 'the proposal block is not one line of JSON' }
  let raw: unknown
  try {
    raw = JSON.parse(match[1])
  } catch {
    return { ok: false, why: 'the proposal block is not JSON' }
  }
  const p = raw as Partial<Proposal>
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'the proposal is not an object' }
  const keys = Object.keys(raw).sort().join(',')
  if (keys !== 'after,beforeHash,createdAt,expiresAt,repo') return { ok: false, why: `the proposal has keys ${keys}` }
  if (!isRepo(p.repo)) return { ok: false, why: 'the proposal’s repo is not owner/name' }
  const shape = afterProblems(p.after)
  if (shape.length) return { ok: false, why: shape.join('; ') }
  if (typeof p.beforeHash !== 'string' || !HASH_RE.test(p.beforeHash)) return { ok: false, why: 'beforeHash is not 12 hex digits' }
  if (typeof p.createdAt !== 'string' || !ISO_RE.test(p.createdAt) || typeof p.expiresAt !== 'string' || !ISO_RE.test(p.expiresAt)) {
    return { ok: false, why: 'createdAt / expiresAt are not ISO times' }
  }
  const span = Date.parse(p.expiresAt) - Date.parse(p.createdAt)
  if (!(span > 0 && span <= MAX_EXPIRY_HOURS * 3_600_000)) return { ok: false, why: `expiresAt is not within ${MAX_EXPIRY_HOURS} h after createdAt` }
  const proposal = raw as Proposal
  if (canonicalJson(proposal) !== match[1]) return { ok: false, why: 'the proposal block is not canonical JSON' }
  return { ok: true, proposal, hash: proposalHash(proposal) }
}

// --- Items ----------------------------------------------------------------------------------------

export type Actor = { kind?: string; device?: string; botId?: string; chatId?: string }
export type ItemEvent = { id: string; kind: string; actor?: Actor; data?: Record<string, unknown>; at?: number }
export type Item = { number: number; bot: string | null; events: ItemEvent[] }

type Ask = { context?: unknown; questions?: unknown }

function askOf(event: ItemEvent): Ask | null {
  if (event.kind !== 'commented' || !event.data) return null
  const ask = event.data.ask
  return ask && typeof ask === 'object' ? (ask as Ask) : null
}

/** `e12` → 12, for ordering events within an item. */
export function eventOrder(id: string): number {
  const n = Number(String(id).replace(/^e/, ''))
  return Number.isFinite(n) ? n : -1
}

/** The id of the item's newest question event. */
export function latestQuestion(events: readonly ItemEvent[]): string | null {
  let best: ItemEvent | null = null
  for (const e of events) if (askOf(e) && (!best || eventOrder(e.id) > eventOrder(best.id))) best = e
  return best ? best.id : null
}

/** Each owner device in the events, with the last time it answered (ms). */
export function ownerDevices(events: readonly ItemEvent[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const e of events) {
    const device = e.actor?.kind === 'owner' ? e.actor.device : undefined
    if (typeof device !== 'string' || !device) continue
    out.set(device, Math.max(out.get(device) ?? 0, typeof e.at === 'number' ? e.at : 0))
  }
  return out
}

/** A proposal question found on an item. */
export type Found = {
  item: number
  bot: string | null
  question: string
  at: number
  context: string
  proposal: Proposal
  hash: string
}

/** The proposal questions on an item, and the ones that look like proposals but are not well
 *  formed (each with why: logged `ignored`). */
export function proposalsOn(item: Item): { found: Found[]; bad: { item: number; question: string; why: string }[] } {
  const found: Found[] = []
  const bad: { item: number; question: string; why: string }[] = []
  for (const e of item.events) {
    const ask = askOf(e)
    if (!ask || typeof ask.context !== 'string' || !ask.context.includes('```' + FENCE)) continue
    const parsed = parseProposal(ask.context)
    if (!parsed.ok) {
      bad.push({ item: item.number, question: e.id, why: parsed.why })
      continue
    }
    const qs = Array.isArray(ask.questions) ? (ask.questions as { prompt?: unknown; options?: { label?: unknown }[] }[]) : []
    const labels = qs.length === 1 && Array.isArray(qs[0].options) ? qs[0].options.map((o) => o?.label) : []
    if (qs.length !== 1 || qs[0].prompt !== ASK_PROMPT || labels.length !== 2 || labels[0] !== approveLabel(parsed.hash) || labels[1] !== REJECT_LABEL) {
      bad.push({ item: item.number, question: e.id, why: `the question is not "${ASK_PROMPT}" with options "${approveLabel(parsed.hash)}" and "${REJECT_LABEL}"` })
      continue
    }
    const at = typeof e.at === 'number' ? e.at : 0
    if (Date.parse(parsed.proposal.createdAt) > at + CLOCK_SKEW_MS) {
      bad.push({ item: item.number, question: e.id, why: `createdAt ${parsed.proposal.createdAt} is after the question was asked` })
      continue
    }
    found.push({ item: item.number, bot: item.bot, question: e.id, at, context: ask.context, proposal: parsed.proposal, hash: parsed.hash })
  }
  return { found, bad }
}

// --- The decision ---------------------------------------------------------------------------------

/** One audit line (S4): written once per `key`. */
export type LogEntry = {
  key: string
  outcome: Outcome
  /** `pin`: a bootstrap pin request's line (src/pin-request.ts); absent: a proposal's. */
  kind?: 'pin'
  why?: string
  repo: string
  item: number
  question: string
  answer: string | null
  actor: Actor | null
  hash: string
  fields: string[]
}

export type Decision = {
  /** Lines to log (the worker skips keys already logged). */
  log: LogEntry[]
  /** Proposals closed now, with their final outcome (except `applied`, decided by the save). */
  settle: { hash: string; outcome: Outcome }[]
  /** At most one per repo: the owner approved it and every check passed. */
  apply: { found: Found; answer: ItemEvent }[]
  /** Open proposals for the panel (the newest per repo, not closed, not expired). */
  pending: { found: Found; stale: boolean; newProject: boolean; changes: Change[] }[]
}

export type DecideInput = {
  items: readonly Item[]
  /** The store (key → value) as it is now. */
  store: Record<string, unknown>
  pinned: ReadonlySet<string>
  /** Hashes already closed (FINAL outcomes). */
  closed: ReadonlySet<string>
  /** Answers already ignored, as `<item>:<event id>`: an ignored answer stays ignored, also after a device is
   *  pinned later (fail closed). */
  ignoredAnswers?: ReadonlySet<string>
  now: number
}

/** The field names a proposal sets, for the audit log. */
export function fieldsOf(found: Found): string[] {
  return [...PROJECT_FIELDS.filter((f) => found.proposal.after[f] !== undefined), ...receiverBots(found.proposal.after).map((b) => `${RECEIVERS_FIELD}.${b}`)]
}

/** Newest by when Orca says the question was asked (`createdAt` is the proposer's word). */
function newer(a: Found, b: Found): boolean {
  if (a.at !== b.at) return a.at > b.at
  return a.item !== b.item ? a.item > b.item : eventOrder(a.question) > eventOrder(b.question)
}

/** The reply to the one question in an answer's text, or null when the text is not one. */
export function replyOf(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const head = `${ASK_PROMPT}${ANSWER_ARROW}`
  if (!text.startsWith(head) || text.includes('\n')) return null
  return text.slice(head.length)
}

/** The S2 decision over every item read this round. */
export function decide(input: DecideInput): Decision {
  const out: Decision = { log: [], settle: [], apply: [], pending: [] }
  const all: { found: Found; events: readonly ItemEvent[] }[] = []
  for (const item of input.items) {
    const { found, bad } = proposalsOn(item)
    for (const b of bad) {
      out.log.push({ key: `ignored:bad:${b.item}:${b.question}`, outcome: 'ignored', why: b.why, repo: '', item: b.item, question: b.question, answer: null, actor: null, hash: '', fields: [] })
    }
    for (const f of found) all.push({ found: f, events: item.events })
  }
  const base = (f: Found) => ({ repo: f.proposal.repo, item: f.item, question: f.question, hash: f.hash, fields: fieldsOf(f) })
  for (const { found } of all) out.log.push({ key: `seen:${found.hash}:${found.item}:${found.question}`, outcome: 'seen', answer: null, actor: null, ...base(found) })

  // One proposal per project: the newest wins; the rest are superseded.
  const newest = new Map<string, Found>()
  for (const { found } of all) {
    const key = found.proposal.repo.toLowerCase()
    const cur = newest.get(key)
    if (!cur || newer(found, cur)) newest.set(key, found)
  }
  const closedNow = new Set(input.closed)
  const close = (found: Found, outcome: Outcome, extra: Partial<LogEntry> = {}) => {
    closedNow.add(found.hash)
    out.settle.push({ hash: found.hash, outcome })
    out.log.push({ key: `${outcome}:${found.hash}`, outcome, answer: null, actor: null, ...base(found), ...extra })
  }
  for (const { found } of all) {
    const winner = newest.get(found.proposal.repo.toLowerCase())!
    if (winner === found || winner.hash === found.hash || closedNow.has(found.hash)) continue
    close(found, 'superseded', { why: `item #${winner.item} proposes ${winner.hash} for ${found.proposal.repo}` })
  }

  for (const { found, events } of all) {
    if (newest.get(found.proposal.repo.toLowerCase()) !== found || closedNow.has(found.hash)) continue
    const approve = approveLabel(found.hash)
    const latest = latestQuestion(events)
    const expired = input.now > Date.parse(found.proposal.expiresAt)
    const answers = events
      .filter((e) => e.kind === 'commented' && eventOrder(e.id) > eventOrder(found.question))
      .filter((e) => e.data?.answers === found.question || (typeof e.data?.text === 'string' && e.data.text.includes(approve)))
      .sort((a, b) => eventOrder(a.id) - eventOrder(b.id))
    let decided = false
    for (const answer of answers) {
      if (input.ignoredAnswers?.has(`${found.item}:${answer.id}`)) continue
      const actor = answer.actor ?? null
      const at = { answer: answer.id, actor }
      const ignore = (why: string) => out.log.push({ key: `ignored:${found.item}:${answer.id}`, outcome: 'ignored', why, ...base(found), ...at })
      if (actor?.kind !== 'owner') {
        ignore(`answered by ${actor?.kind ?? 'unknown'}${actor?.botId ? ` ${actor.botId}` : ''}, not the owner`)
        continue
      }
      if (answer.data?.answers !== found.question) {
        ignore('not an answer to the proposal question')
        continue
      }
      if (!actor.device || !input.pinned.has(actor.device)) {
        ignore(input.pinned.size === 0 ? NO_PINNED : `device ${actor.device ?? '(none)'} is not pinned`)
        continue
      }
      if (latest !== found.question) {
        ignore(`answers ${found.question}, but the item's latest question is ${latest}`)
        continue
      }
      const reply = replyOf(answer.data?.text)
      if (reply === REJECT_LABEL) {
        close(found, 'rejected', at)
        decided = true
        break
      }
      if (reply !== approve) {
        ignore(`the reply is not "${approve}" or "${REJECT_LABEL}"`)
        continue
      }
      if (expired || (typeof answer.at === 'number' && answer.at > Date.parse(found.proposal.expiresAt))) {
        close(found, 'expired', { ...at, why: `expired at ${found.proposal.expiresAt}` })
        decided = true
        break
      }
      const before = beforeOf(input.store, found.proposal.repo, receiverBots(found.proposal.after))
      if (beforeHash(before) !== found.proposal.beforeHash) {
        close(found, 'stale', { ...at, why: 'the stored settings changed since it was proposed' })
        decided = true
        break
      }
      // Byte for byte, but for trailing whitespace (a file the text was saved to ends in a newline).
      if (renderProposal(found.proposal, before) !== found.context.replace(/\s+$/, '')) {
        ignore('the item text differs from what propose renders for this proposal')
        continue
      }
      const problems = proposalProblems(found.proposal, before)
      if (problems.length) {
        close(found, 'refused', { ...at, why: problems.join('; ') })
        decided = true
        break
      }
      out.apply.push({ found, answer })
      decided = true
      break
    }
    if (decided) continue
    if (expired) {
      close(found, 'expired', { why: `expired at ${found.proposal.expiresAt}` })
      continue
    }
    const before = beforeOf(input.store, found.proposal.repo, receiverBots(found.proposal.after))
    out.pending.push({ found, stale: beforeHash(before) !== found.proposal.beforeHash, newProject: before.project === null, changes: changesOf(before, found.proposal.after) })
  }
  return out
}
