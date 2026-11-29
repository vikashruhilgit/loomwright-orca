// The handoff log: one JSON line per handoff and per pr-merge reply, appended by the dev bot's
// CLIs (`handoff-step.js`, `reply-step.js`), per merge decision pr-merge's `merge-step.js` makes as
// a claim holder or with --apply, and per parked PR picked up through `claim-step.js` (take on a
// `loomwright:parked` PR, or unpark), to `handoff-log.jsonl` in the plugin's own store folder
// (beside storage.json, docs/PROJECTS.md). The Work panel reads it to show each PR's round, last
// reply and last decision (docs/WORK.md). Pure: the CLIs pass the file system in
// (cli/src/log-writer.ts).
//
// Why a log at all: the handoff and the replies are Orca orchestration messages. Orca's
// `orchestration inbox` can list them, but pr-merge's replies (`merged <sha>`, `fix-needed …`)
// carry no repo or PR, so a reader cannot tie a reply to its PR; the round is only in the
// handoff body. GitHub has neither.
//
// Agents append to it only through those CLIs: the settings guard (src/settings-guard.ts)
// refuses any agent tool call that writes into the store folder, this file included, and the CLIs'
// own command lines do not name the folder. Nothing edits or rewrites a line once written.
import { isValidHolder } from './claim'

export const HANDOFF_LOG_FILE = 'handoff-log.jsonl'
/** The reader looks at most at this many trailing bytes (about 1500 entries). */
export const LOG_TAIL_BYTES = 512 * 1024
const MAX_TEXT = 300

export type HandoffLogEntry = {
  v: 1
  /** ISO time of the write. */
  at: string
  event: 'handoff'
  repo: string
  pr: number
  round: number
  devBot: string
  /** The merge bot handed to. */
  to: string
  head: string | null
  /** True when the claim moved and the handoff was sent. */
  ok: boolean
  refused?: string
  /** The orchestration type the handoff was sent as: `status` when Orca refused `handoff` from a
   *  dispatched worker (docs/HANDOFF.md §1). Absent: not sent, or logged before this field. */
  sentAs?: 'handoff' | 'status'
  reason: string
}

export type ReplyLogEntry = {
  v: 1
  at: string
  event: 'reply'
  repo: string
  pr: number
  /** The round the reply answers. */
  round: number
  devBot: string
  reply: 'merged' | 'fix-needed' | 'waiting-owner'
  /** The merge SHA, or the reason. */
  detail: string
  /** GitHub agreed with the reply (reply-step's check). */
  verified: boolean
}

export const DECISIONS = ['merge', 'ask-owner', 'fix', 'wait', 'stop'] as const

/** One merge-step evaluation, logged when it ran as the live claim holder or with --apply. */
export type DecisionLogEntry = {
  v: 1
  at: string
  event: 'decision'
  repo: string
  pr: number
  /** The head SHA evaluated; null when the PR was not read (the repo is not set up). */
  head: string | null
  decision: (typeof DECISIONS)[number]
  reason: string
  /** The round evaluated (`--fix-rounds` + 1). */
  round: number
  /** Who ran it (LOOMWRIGHT_CLAIM_HOLDER / --holder); null with --apply and no holder. */
  holder: string | null
  /** True when --apply merged the PR. */
  applied: boolean
  /** Why --apply did not merge (merge-step's `applied.refused`); absent without --apply. */
  refused?: string
  /** The merge commit, when merged and read back. */
  mergeSha: string | null
}

/** A `loomwright:parked` PR picked up: `take` removed the label, or the holder ran `unpark`. */
export type ParkedPickupLogEntry = {
  v: 1
  at: string
  event: 'parked-pickup'
  repo: string
  pr: number
  holder: string
  via: 'take' | 'unpark'
}

export type LogEntry = HandoffLogEntry | ReplyLogEntry | DecisionLogEntry | ParkedPickupLogEntry

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/
const SHA_RE = /^[0-9a-f]{40}$/
const REPLIES = ['merged', 'fix-needed', 'waiting-owner'] as const
const REFUSALS = ['not-merge', 'no-holder', 'not-merger', 'not-holder', 'stale-sha', 'merge-failed'] as const

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > MAX_TEXT ? `${one.slice(0, MAX_TEXT - 1)}…` : one
}

/** One line (no newline) for an entry; throws on a field the reader would refuse. */
export function formatLogEntry(entry: LogEntry): string {
  const clean: LogEntry =
    entry.event === 'handoff'
      ? { ...entry, reason: clip(entry.reason), ...(entry.refused ? { refused: clip(entry.refused) } : {}) }
      : entry.event === 'reply'
        ? { ...entry, detail: clip(entry.detail) }
        : entry.event === 'decision'
          ? { ...entry, reason: clip(entry.reason) }
          : { ...entry }
  if (!validEntry(clean)) throw new Error(`invalid handoff log entry for ${entry.repo}#${entry.pr}`)
  return JSON.stringify(clean)
}

function validEntry(value: unknown): value is LogEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const e = value as Record<string, unknown>
  if (e.v !== 1 || typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) return false
  if (typeof e.repo !== 'string' || !REPO_RE.test(e.repo)) return false
  if (typeof e.pr !== 'number' || !Number.isInteger(e.pr) || e.pr <= 0) return false
  const round = typeof e.round === 'number' && Number.isInteger(e.round) && e.round >= 1
  if (e.event === 'parked-pickup') {
    return typeof e.holder === 'string' && isValidHolder(e.holder) && (e.via === 'take' || e.via === 'unpark')
  }
  if (e.event === 'decision') {
    return (
      round &&
      (DECISIONS as readonly unknown[]).includes(e.decision) &&
      typeof e.reason === 'string' &&
      (e.head === null || (typeof e.head === 'string' && SHA_RE.test(e.head))) &&
      (e.holder === null || (typeof e.holder === 'string' && isValidHolder(e.holder))) &&
      typeof e.applied === 'boolean' &&
      (e.refused === undefined || (REFUSALS as readonly unknown[]).includes(e.refused)) &&
      (e.mergeSha === null || (typeof e.mergeSha === 'string' && SHA_RE.test(e.mergeSha)))
    )
  }
  if (!round || typeof e.devBot !== 'string' || !isValidHolder(e.devBot)) return false
  if (e.event === 'handoff') {
    return (
      typeof e.to === 'string' &&
      isValidHolder(e.to) &&
      (e.head === null || (typeof e.head === 'string' && SHA_RE.test(e.head))) &&
      typeof e.ok === 'boolean' &&
      (e.refused === undefined || typeof e.refused === 'string') &&
      (e.sentAs === undefined || e.sentAs === 'handoff' || e.sentAs === 'status') &&
      typeof e.reason === 'string'
    )
  }
  if (e.event === 'reply') {
    return (REPLIES as readonly unknown[]).includes(e.reply) && typeof e.detail === 'string' && typeof e.verified === 'boolean'
  }
  return false
}

export type ParsedLog = { entries: LogEntry[]; skipped: number }

/** Every valid line, in file order. A torn first line (the tail cut it) and lines that are not
 *  entries are skipped and counted. */
export function parseLog(text: string): ParsedLog {
  const entries: LogEntry[] = []
  let skipped = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line) as unknown
      if (validEntry(value)) entries.push(value)
      else skipped += 1
    } catch {
      skipped += 1
    }
  }
  return { entries, skipped }
}

export type PrHandoffs = {
  /** The newest handoff attempt that was logged. */
  handoff: HandoffLogEntry | null
  /** The newest successful handoff (its round is the PR's current round). */
  lastSent: HandoffLogEntry | null
  /** The newest reply. */
  reply: ReplyLogEntry | null
  /** merge-step's newest logged decision. */
  decision: DecisionLogEntry | null
  /** The newest parked pickup (a Loomwright park that pr-merge, or someone, picked up). */
  parkedPickup: ParkedPickupLogEntry | null
  /** The PR's round: the last successful handoff's, else (no dev-bot handoff logged, e.g. a
   *  Loomwright park) the last decision's; null when neither is logged. */
  round: number | null
  /** A successful handoff with nothing after it that answers it (a reply, or a decision that
   *  settles pr-merge's part: fix, ask-owner, stop, or a merge it applied): pr-merge has it. */
  awaitingReply: boolean
}

const prKey = (repo: string, pr: number) => `${repo.toLowerCase()}#${pr}`

/** A decision after which pr-merge is no longer working the handoff (it merged, handed back,
 *  asked the owner, or the PR closed). `wait`, and a merge not applied yet, keep it with pr-merge. */
export function decisionSettles(d: DecisionLogEntry): boolean {
  return d.decision === 'fix' || d.decision === 'ask-owner' || d.decision === 'stop' || (d.decision === 'merge' && d.applied)
}

/** The newest handoff, reply, decision and parked pickup per PR (`owner/repo#n`, repo
 *  lower-cased). Entries are ordered by their position in the file, which is append order. */
export function latestByPr(entries: readonly LogEntry[]): Map<string, PrHandoffs> {
  type Row = PrHandoffs & { order: { sent: number; answered: number } }
  const out = new Map<string, Row>()
  entries.forEach((entry, i) => {
    const key = prKey(entry.repo, entry.pr)
    const row: Row =
      out.get(key) ??
      { handoff: null, lastSent: null, reply: null, decision: null, parkedPickup: null, round: null, awaitingReply: false, order: { sent: -1, answered: -1 } }
    if (entry.event === 'handoff') {
      row.handoff = entry
      if (entry.ok) {
        row.lastSent = entry
        row.order.sent = i
      }
    } else if (entry.event === 'reply') {
      row.reply = entry
      row.order.answered = i
    } else if (entry.event === 'decision') {
      row.decision = entry
      if (decisionSettles(entry)) row.order.answered = i
    } else {
      row.parkedPickup = entry
    }
    row.round = row.lastSent?.round ?? row.decision?.round ?? null
    row.awaitingReply = row.order.sent > row.order.answered
    out.set(key, row)
  })
  const result = new Map<string, PrHandoffs>()
  for (const [key, { order: _order, ...row }] of out) result.set(key, row)
  return result
}

export function handoffsOf(map: Map<string, PrHandoffs>, repo: string, pr: number): PrHandoffs | null {
  return map.get(prKey(repo, pr)) ?? null
}
