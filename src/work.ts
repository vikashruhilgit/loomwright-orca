// Who is working what, per set-up project: its dev bot and pr-merge (from `orca bot list`), each
// open PR with its claim, the parked label, and the handoff round / last reply from the handoff
// log (src/handoff-log.ts), with the warnings that need someone. Pure, except `listOpenPulls`,
// which is one REST read. docs/WORK.md.
import { CLAIM_LABEL, isLive, PARKED_LABEL, parseLeaseUntil, winner, type Claim, type ClaimKind } from './claim'
import type { GhRunner } from './gh'
import { type DecisionLogEntry, handoffsOf, type LogEntry, latestByPr, type PrHandoffs } from './handoff-log'
import { MAX_FIX_ROUNDS } from './merge'
import { botsServing, PR_MERGE_BOT, type BotRow } from './project'

/** The highest round a dev bot hands off (handoff-step's MAX_ROUND): after it the owner decides. */
export const LAST_ROUND = MAX_FIX_ROUNDS + 1
/** Open PRs shown per repo, and how many of them get their comments read for a claim. */
export const MAX_PRS = 30
export const MAX_CLAIM_READS = 20

export type OpenPull = {
  number: number
  title: string
  url: string
  branch: string
  draft: boolean
  labels: string[]
  author: string
}

/** Open PRs, from the REST pulls list (not search, whose label index lags: src/gh.ts). */
export async function listOpenPulls(run: GhRunner, repo: string): Promise<OpenPull[]> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`invalid repo: ${repo}`)
  const out = await run(['api', '--paginate', '--slurp', `repos/${repo}/pulls?state=open&per_page=100`])
  return parsePulls(out)
}

export function parsePulls(stdout: string): OpenPull[] {
  type RestPull = { number: number; title: string; html_url: string; draft?: boolean; head: { ref: string }; labels: { name: string }[]; user?: { login?: string } | null }
  const parsed = JSON.parse(stdout) as RestPull[] | RestPull[][]
  const pulls = (Array.isArray(parsed[0]) ? (parsed as RestPull[][]).flat() : (parsed as RestPull[])).filter(Boolean)
  return pulls
    .map((p) => ({
      number: p.number,
      title: p.title,
      url: p.html_url,
      branch: p.head.ref,
      draft: p.draft === true,
      labels: (p.labels ?? []).map((l) => l.name),
      author: p.user?.login ?? ''
    }))
    .sort((a, b) => b.number - a.number)
}

/** Whose comments get read: PRs carrying either label, then PRs the handoff log knows. Others
 *  are shown without a comment read (the label is how tools find claims: docs/CLAIM.md). */
export function claimCandidates(pulls: readonly OpenPull[], logged: (pr: number) => boolean): number[] {
  const labelled = pulls.filter((p) => p.labels.includes(CLAIM_LABEL) || p.labels.includes(PARKED_LABEL)).map((p) => p.number)
  const fromLog = pulls.filter((p) => !labelled.includes(p.number) && logged(p.number)).map((p) => p.number)
  return [...labelled, ...fromLog].slice(0, MAX_CLAIM_READS)
}

export type ClaimView = {
  holder: string
  kind: ClaimKind
  leaseUntil: string
  live: boolean
  /** Minutes until the lease ends (negative: ended that long ago). */
  minutesLeft: number
  /** Markers on the PR that count (live and expired). */
  markers: number
}

export type PrWork = {
  pr: number
  title: string
  url: string
  branch: string
  draft: boolean
  claimedLabel: boolean
  parked: boolean
  /** `read`: comments read; `not-read`: no label and no log entry, so not looked at; `error`. */
  claimRead: 'read' | 'not-read' | 'error'
  claimError?: string
  /** The live holder, else the newest expired marker; null: no marker. */
  claim: ClaimView | null
  /** The live holder is pr-merge. */
  handedToPrMerge: boolean
  handoffs: PrHandoffs | null
}

export type BotPresence = {
  name: string | null
  /** Where the name came from: the project's settings, or a bot whose description names the repo. */
  source: 'settings' | 'bot-list' | null
  /** In `orca bot list`; null when the list could not be read (or no name). */
  exists: boolean | null
}

export type WarningKind = 'no-pr-merge' | 'parked-unheld' | 'round-max' | 'expired-claim'
export type WorkWarning = { kind: WarningKind; repo: string; pr: number; text: string }
/** Most urgent first: work stuck with nobody to pick it up, then the owner's call, then stale marks. */
export const WARNING_ORDER: WarningKind[] = ['no-pr-merge', 'parked-unheld', 'round-max', 'expired-claim']

export type ProjectWork = {
  repo: string
  devBot: BotPresence
  prMerge: { exists: boolean | null }
  prs: PrWork[]
  /** Open PRs beyond MAX_PRS, not shown. */
  morePrs: number
  /** The pulls list could not be read: `prs` is empty. */
  error?: string
  warnings: WorkWarning[]
}

export type ProjectInput = {
  repo: string
  /** The `devBot` the project's settings name. */
  devBot: string | null | undefined
  /** `orca bot list`; null when it could not be read. */
  bots: BotRow[] | null
  pulls: OpenPull[] | { error: string }
  /** Counting markers per PR read (claimsFrom), or the read's error. */
  claims: Map<number, Claim[] | { error: string }>
  log: readonly LogEntry[]
  now: number
}

function minutesBetween(atMs: number, now: number): number {
  const ms = atMs - now
  return ms >= 0 ? Math.ceil(ms / 60_000) : -Math.ceil(-ms / 60_000)
}

export function claimView(claims: readonly Claim[], now: number): ClaimView | null {
  const held = winner(claims, now) ?? claims[claims.length - 1]
  if (!held) return null
  return {
    holder: held.holder,
    kind: held.kind,
    leaseUntil: held.leaseUntil,
    live: isLive(held, now),
    // held came through parseMarker, so its lease_until is in the strict form.
    minutesLeft: minutesBetween(parseLeaseUntil(held.leaseUntil) ?? now, now),
    markers: claims.length
  }
}

function devBotOf(input: ProjectInput): BotPresence {
  const names = input.bots?.map((b) => b.name.toLowerCase()) ?? null
  const set = input.devBot?.trim()
  if (set) return { name: set, source: 'settings', exists: names ? names.includes(set.toLowerCase()) : null }
  const serving = input.bots ? botsServing(input.bots, input.repo).filter((n) => n.toLowerCase() !== PR_MERGE_BOT) : []
  if (serving.length) return { name: serving[0], source: 'bot-list', exists: true }
  return { name: null, source: null, exists: null }
}

export function ago(minutes: number): string {
  const m = Math.abs(minutes)
  return m < 90 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}

export function buildProjectWork(input: ProjectInput): ProjectWork {
  const { repo, now } = input
  const prMergeExists = input.bots ? input.bots.some((b) => b.name.toLowerCase() === PR_MERGE_BOT) : null
  const base: ProjectWork = { repo, devBot: devBotOf(input), prMerge: { exists: prMergeExists }, prs: [], morePrs: 0, warnings: [] }
  if (!Array.isArray(input.pulls)) return { ...base, error: input.pulls.error }
  const byPr = latestByPr(input.log)
  const shown = input.pulls.slice(0, MAX_PRS)
  const prs: PrWork[] = shown.map((p) => {
    const read = input.claims.get(p.number)
    const claim = read && Array.isArray(read) ? claimView(read, now) : null
    return {
      pr: p.number,
      title: p.title,
      url: p.url,
      branch: p.branch,
      draft: p.draft,
      claimedLabel: p.labels.includes(CLAIM_LABEL),
      parked: p.labels.includes(PARKED_LABEL),
      claimRead: read === undefined ? 'not-read' : Array.isArray(read) ? 'read' : 'error',
      ...(read && !Array.isArray(read) ? { claimError: read.error } : {}),
      claim,
      handedToPrMerge: claim !== null && claim.live && claim.holder.toLowerCase() === PR_MERGE_BOT,
      handoffs: handoffsOf(byPr, repo, p.number)
    }
  })
  return { ...base, prs, morePrs: Math.max(0, input.pulls.length - shown.length), warnings: warningsOf(repo, prs, prMergeExists) }
}

export function warningsOf(repo: string, prs: readonly PrWork[], prMergeExists: boolean | null): WorkWarning[] {
  const out: WorkWarning[] = []
  for (const p of prs) {
    const live = p.claim?.live === true
    const sentAwaiting = p.handoffs?.awaitingReply === true
    if (prMergeExists === false && (p.handedToPrMerge || sentAwaiting)) {
      out.push({
        kind: 'no-pr-merge',
        repo,
        pr: p.pr,
        text: `#${p.pr} is handed to pr-merge${p.handedToPrMerge ? ` (it holds the claim, ${ago(p.claim!.minutesLeft)} left)` : ' (per the handoff log)'}, but there is no pr-merge bot: nobody will merge or answer it`
      })
    }
    if (p.parked && !live && p.claimRead !== 'error') {
      out.push({ kind: 'parked-unheld', repo, pr: p.pr, text: `#${p.pr} is loomwright:parked and nobody holds it: pr-merge has not picked it up` })
    }
    const round = Math.max(p.handoffs?.round ?? 0, p.handoffs?.reply?.round ?? 0)
    const merged = p.handoffs?.reply?.reply === 'merged' || p.handoffs?.decision?.applied === true
    if (round >= LAST_ROUND && !merged) {
      out.push({ kind: 'round-max', repo, pr: p.pr, text: `#${p.pr} is at round ${round} of ${LAST_ROUND}: no more fix rounds, the owner decides` })
    }
    if (p.claim && !live && (p.claimedLabel || p.claim.markers > 0)) {
      out.push({
        kind: 'expired-claim',
        repo,
        pr: p.pr,
        text: `#${p.pr}: ${p.claim.holder}'s lease ended ${ago(p.claim.minutesLeft)} ago but the PR is still marked${p.claimedLabel ? ' (loomwright:claimed label and marker)' : ' (marker)'}`
      })
    } else if (!p.claim && p.claimedLabel && p.claimRead === 'read') {
      out.push({ kind: 'expired-claim', repo, pr: p.pr, text: `#${p.pr} carries loomwright:claimed but has no claim marker` })
    }
  }
  return out
}

export function sortWarnings(list: readonly WorkWarning[]): WorkWarning[] {
  return [...list].sort((a, b) => WARNING_ORDER.indexOf(a.kind) - WARNING_ORDER.indexOf(b.kind) || a.repo.localeCompare(b.repo) || a.pr - b.pr)
}

/** One line for the PR's handoff state, or null when the log knows nothing of it. */
export function handoffLine(h: PrHandoffs | null, now: number): string | null {
  if (!h) return null
  const parts: string[] = []
  // Log and GitHub timestamps (toISOString, with milliseconds), not lease_until: plain Date.parse.
  const since = (iso: string) => `${ago(minutesBetween(Date.parse(iso), now))} ago`
  if (h.lastSent) parts.push(`round ${h.lastSent.round} of ${LAST_ROUND} handed off ${since(h.lastSent.at)}`)
  else if (h.round !== null) parts.push(`round ${h.round} of ${LAST_ROUND} (no dev-bot handoff logged)`)
  if (h.handoff && !h.handoff.ok) parts.push(`last attempt refused (${h.handoff.refused ?? 'refused'}) ${since(h.handoff.at)}`)
  if (h.parkedPickup) parts.push(`parked PR picked up by ${h.parkedPickup.holder} (${h.parkedPickup.via}) ${since(h.parkedPickup.at)}`)
  if (h.decision) parts.push(`${decisionText(h.decision)} ${since(h.decision.at)}`)
  if (h.reply) {
    const what = h.reply.reply === 'merged' ? `merged ${h.reply.detail.slice(0, 7)}` : `${h.reply.reply}: ${h.reply.detail}`
    parts.push(`last reply ${what}${h.reply.verified ? '' : ' (GitHub disagreed)'} ${since(h.reply.at)}`)
  }
  if (h.awaitingReply) parts.push('waiting for pr-merge')
  return parts.join(' · ') || null
}

/** merge-step's last decision: who, what, and for a merge whether it was applied. */
export function decisionText(d: DecisionLogEntry): string {
  const who = d.holder ?? 'merge-step'
  if (d.decision === 'merge') {
    if (d.applied) return `last decision ${who}: merged${d.mergeSha ? ` ${d.mergeSha.slice(0, 7)}` : ''}`
    return `last decision ${who}: merge${d.refused ? `, not applied (${d.refused})` : ', not applied yet'}`
  }
  return `last decision ${who}: ${d.decision}: ${d.reason}`
}
