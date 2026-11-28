// The handoff log: one JSON line per handoff and per pr-merge reply, appended by the dev bot's
// CLIs (`handoff-step.js`, `reply-step.js`) to `handoff-log.jsonl` in the plugin's own store folder
// (beside storage.json, docs/PROJECTS.md). The Work panel reads it to show each PR's round and
// last reply (docs/WORK.md). Pure: the CLIs pass the file system in (cli/src/log-writer.ts).
//
// Why a log at all: the handoff and the replies are Orca orchestration messages. Orca's
// `orchestration inbox` can list them, but pr-merge's replies (`merged <sha>`, `fix-needed …`)
// carry no repo or PR, so a reader cannot tie a reply to its PR; the round is only in the
// handoff body. GitHub has neither.
//
// Agents append to it only through the two CLIs: the settings guard (src/settings-guard.ts)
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

export type LogEntry = HandoffLogEntry | ReplyLogEntry

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/
const REPLIES = ['merged', 'fix-needed', 'waiting-owner'] as const

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > MAX_TEXT ? `${one.slice(0, MAX_TEXT - 1)}…` : one
}

/** One line (no newline) for an entry; throws on a field the reader would refuse. */
export function formatLogEntry(entry: LogEntry): string {
  const clean: LogEntry =
    entry.event === 'handoff'
      ? { ...entry, reason: clip(entry.reason), ...(entry.refused ? { refused: clip(entry.refused) } : {}) }
      : { ...entry, detail: clip(entry.detail) }
  if (!validEntry(clean)) throw new Error(`invalid handoff log entry for ${entry.repo}#${entry.pr}`)
  return JSON.stringify(clean)
}

function validEntry(value: unknown): value is LogEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const e = value as Record<string, unknown>
  if (e.v !== 1 || typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) return false
  if (typeof e.repo !== 'string' || !REPO_RE.test(e.repo)) return false
  if (typeof e.pr !== 'number' || !Number.isInteger(e.pr) || e.pr <= 0) return false
  if (typeof e.round !== 'number' || !Number.isInteger(e.round) || e.round < 1) return false
  if (typeof e.devBot !== 'string' || !isValidHolder(e.devBot)) return false
  if (e.event === 'handoff') {
    return (
      typeof e.to === 'string' &&
      isValidHolder(e.to) &&
      (e.head === null || (typeof e.head === 'string' && /^[0-9a-f]{40}$/.test(e.head))) &&
      typeof e.ok === 'boolean' &&
      (e.refused === undefined || typeof e.refused === 'string') &&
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
  /** A successful handoff with no reply logged after it: pr-merge has it. */
  awaitingReply: boolean
}

const prKey = (repo: string, pr: number) => `${repo.toLowerCase()}#${pr}`

/** The newest handoff and reply per PR (`owner/repo#n`, repo lower-cased). Entries are ordered by
 *  their position in the file, which is append order. */
export function latestByPr(entries: readonly LogEntry[]): Map<string, PrHandoffs> {
  const out = new Map<string, PrHandoffs & { order: { sent: number; reply: number } }>()
  entries.forEach((entry, i) => {
    const key = prKey(entry.repo, entry.pr)
    const row = out.get(key) ?? { handoff: null, lastSent: null, reply: null, awaitingReply: false, order: { sent: -1, reply: -1 } }
    if (entry.event === 'handoff') {
      row.handoff = entry
      if (entry.ok) {
        row.lastSent = entry
        row.order.sent = i
      }
    } else {
      row.reply = entry
      row.order.reply = i
    }
    row.awaitingReply = row.order.sent > row.order.reply
    out.set(key, row)
  })
  const result = new Map<string, PrHandoffs>()
  for (const [key, { order: _order, ...row }] of out) result.set(key, row)
  return result
}

export function handoffsOf(map: Map<string, PrHandoffs>, repo: string, pr: number): PrHandoffs | null {
  return map.get(prKey(repo, pr)) ?? null
}
