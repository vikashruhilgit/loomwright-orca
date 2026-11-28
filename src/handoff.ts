// The dev bot → pr-merge handoff, and pr-merge's replies: the message bodies both bots send with
// `orca orchestration send`. Pure. docs/HANDOFF.md is the contract.
import { isValidHolder } from './claim'

export const HANDOFF_HEADER = 'loomwright-handoff v1'
/** `dev-bot: none`: the sender does not know the project's dev bot (a parked Loomwright PR). */
export const NO_DEV_BOT = 'none'

export type Handoff = {
  repo: string
  pr: number
  /** The project name, as the dev bot knows it (e.g. the repo name). */
  project: string
  /** The dev bot's Orca bot name; it is also its claim holder id. Null (`dev-bot: none`) when the
   *  sender does not know it: pr-merge then takes it from the project's settings (replyRecipient). */
  devBot: string | null
  /** The head SHA the dev bot handed off; pr-merge never merges another one. */
  head: string
  /** 1 on the first handoff, +1 after each fix-needed round. */
  round: number
}

export type Reply =
  | { kind: 'merged'; sha: string }
  | { kind: 'fix-needed'; reason: string }
  | { kind: 'waiting-owner'; reason: string }

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/
const SHA_RE = /^[0-9a-f]{40}$/
/** The fields read. Other `key: value` lines (Loomwright adds `holder:` and `reason:` to a park's
 *  handoff, for people) are skipped. */
const FIELDS = ['repo', 'pr', 'project', 'dev-bot', 'head', 'round'] as const

export function formatHandoff(h: Handoff): string {
  const problems = handoffProblems(h)
  if (problems.length) throw new Error(`invalid handoff: ${problems.join('; ')}`)
  return [
    HANDOFF_HEADER,
    `repo: ${h.repo}`,
    `pr: ${h.pr}`,
    `project: ${h.project}`,
    `dev-bot: ${h.devBot ?? NO_DEV_BOT}`,
    `head: ${h.head}`,
    `round: ${h.round}`
  ].join('\n')
}

function handoffProblems(h: Handoff): string[] {
  const out: string[] = []
  if (!REPO_RE.test(h.repo)) out.push(`repo must be owner/name, got ${JSON.stringify(h.repo)}`)
  if (!Number.isInteger(h.pr) || h.pr <= 0) out.push(`pr must be a positive number, got ${h.pr}`)
  if (!/^[^\s].{0,99}$/.test(h.project) || /\n/.test(h.project)) out.push('project must be one line of 1-100 chars')
  if (h.devBot !== null && (!isValidHolder(h.devBot) || h.devBot.toLowerCase() === NO_DEV_BOT)) out.push(`dev-bot must be a valid holder id (letters, digits, . _ : @ / + -), got ${JSON.stringify(h.devBot)}`)
  if (!SHA_RE.test(h.head)) out.push('head must be a full 40-char lower-case SHA')
  if (!Number.isInteger(h.round) || h.round < 1) out.push(`round must be 1 or more, got ${h.round}`)
  return out
}

/** Parses a handoff body. The header line must be first (blank lines and surrounding text
 *  before it, as a mail client may add, are skipped); then `key: value` lines in any order,
 *  each once. `round` may be left out (1). Throws with every problem found. */
export function parseHandoff(body: string): Handoff {
  const lines = body.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim())
  const start = lines.indexOf(HANDOFF_HEADER)
  if (start < 0) throw new Error(`not a handoff: no "${HANDOFF_HEADER}" line`)
  const seen = new Map<string, string>()
  const problems: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line === '') continue
    const match = /^([a-z-]+):\s*(.*)$/.exec(line)
    if (!match) continue // trailing prose is ignored
    const [, key, value] = match
    if (!(FIELDS as readonly string[]).includes(key)) continue
    if (seen.has(key)) problems.push(`${key} given twice`)
    seen.set(key, value.trim())
  }
  for (const key of FIELDS) if (key !== 'round' && !seen.has(key)) problems.push(`${key} is missing`)
  if (problems.length) throw new Error(`invalid handoff: ${problems.join('; ')}`)
  const num = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN)
  const handoff: Handoff = {
    repo: seen.get('repo')!,
    pr: num(seen.get('pr')!.replace(/^#/, '')),
    project: seen.get('project')!,
    devBot: seen.get('dev-bot')!.toLowerCase() === NO_DEV_BOT ? null : seen.get('dev-bot')!,
    head: seen.get('head')!.toLowerCase(),
    round: seen.has('round') ? num(seen.get('round')) : 1
  }
  const more = handoffProblems(handoff)
  if (more.length) throw new Error(`invalid handoff: ${more.join('; ')}`)
  return handoff
}

export type Recipient = { kind: 'bot'; bot: string } | { kind: 'owner'; reason: string }

/** Who pr-merge answers: the dev bot the handoff names; else (`dev-bot: none`) the project's dev
 *  bot from its settings (docs/PROJECTS.md `devBot`); else the owner, on a Needs you item. */
export function replyRecipient(handoffDevBot: string | null, projectDevBot: string | null | undefined): Recipient {
  if (handoffDevBot) return { kind: 'bot', bot: handoffDevBot }
  if (projectDevBot && isValidHolder(projectDevBot) && projectDevBot.toLowerCase() !== NO_DEV_BOT) return { kind: 'bot', bot: projectDevBot }
  return { kind: 'owner', reason: 'the handoff names no dev bot and the project settings name none' }
}

export function formatReply(reply: Reply): string {
  if (reply.kind === 'merged') {
    if (!SHA_RE.test(reply.sha)) throw new Error('merged needs the full merge commit SHA')
    return `merged ${reply.sha}`
  }
  const reason = reply.reason.replace(/\s+/g, ' ').trim()
  if (!reason) throw new Error(`${reply.kind} needs a reason`)
  return `${reply.kind} ${reason}`
}

/** Parses a reply body: its first non-blank line is `merged <sha>`, `fix-needed <reason>` or
 *  `waiting-owner <why>`. Anything after that line is detail for people. */
export function parseReply(body: string): Reply {
  const first = body.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).find((l) => l !== '') ?? ''
  const match = /^(merged|fix-needed|waiting-owner)(?:\s+(.*))?$/.exec(first)
  if (!match) throw new Error(`not a pr-merge reply: ${JSON.stringify(first.slice(0, 80))}`)
  const [, kind, rest = ''] = match
  if (kind === 'merged') {
    const sha = rest.trim().toLowerCase()
    if (!SHA_RE.test(sha)) throw new Error('merged reply without a full SHA')
    return { kind, sha }
  }
  if (!rest.trim()) throw new Error(`${kind} reply without a reason`)
  return { kind: kind as 'fix-needed' | 'waiting-owner', reason: rest.trim() }
}
