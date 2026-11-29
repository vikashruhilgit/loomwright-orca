// Fixtures for the Work view. PULLS is `GET repos/{o}/{r}/pulls?state=open` as `gh api --paginate
// --slurp` prints it (one array per page), trimmed to the fields read; the field names and nesting
// are those of a real capture of vikashruhilgit/studio-sandbox (2026-11-28). The comments are
// marker comments in the exact format src/claim.ts writes.
import { claimCommentBody, isoSeconds, type IssueComment } from '../claim'
import type { LogEntry } from '../handoff-log'
import type { BotRow } from '../project'

export const REPO = 'acme/widgets'
export const NOW = Date.parse('2026-11-28T12:00:00Z')
export const SHA = 'a'.repeat(40)
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`
const pull = (number: number, title: string, ref: string, labels: string[], draft = false) => ({
  number,
  title,
  html_url: url(number),
  state: 'open',
  draft,
  head: { ref, sha: SHA },
  base: { ref: 'main' },
  labels: labels.map((name, i) => ({ id: 100 + i, name, color: 'ededed' })),
  user: { login: 'vikashruhilgit' },
  author_association: 'OWNER'
})

/** #41 held by the dev bot; #42 handed to pr-merge; #43 claim expired but still labelled;
 *  #44 parked and free; #45 round 3 waiting on the owner; #46 no label at all. */
export const PULLS = [
  [
    pull(46, 'Docs typo', 'docs-typo', []),
    pull(45, 'Retry the flaky step', 'retry', ['loomwright:claimed']),
    pull(44, 'Parked by Loomwright', 'lw-park', ['loomwright:parked']),
    pull(43, 'Stale claim', 'stale', ['loomwright:claimed']),
    pull(42, 'Ready to merge', 'ready', ['loomwright:claimed', 'enhancement']),
    pull(41, 'Work in progress', 'wip', ['loomwright:claimed'], true)
  ]
]

let nextId = 5000
function marker(holder: string, leaseMinutes: number, createdMinutesAgo = 10): IssueComment {
  return {
    id: nextId++,
    body: claimCommentBody({ holder, kind: holder.startsWith('loomwright@') ? 'loomwright' : 'orca-bot', leaseUntil: isoSeconds(NOW + leaseMinutes * 60_000) }),
    createdAt: new Date(NOW - createdMinutesAgo * 60_000).toISOString(),
    author: 'vikashruhilgit',
    authorAssociation: 'OWNER'
  }
}

export const COMMENTS: Record<number, IssueComment[]> = {
  41: [marker('widgets-dev', 25)],
  42: [marker('pr-merge', 48)],
  43: [marker('widgets-dev', -20, 60)],
  44: [],
  45: [marker('pr-merge', 30)],
  46: []
}

export const BOTS: BotRow[] = [
  { name: 'widgets-dev', agent: 'claude', paused: false, specialty: 'github acme/widgets dev bot' },
  { name: 'pr-merge', agent: 'claude', paused: false, specialty: 'merges handed-off PRs' }
]

const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()
const handoff = (pr: number, round: number, minutesAgo: number, ok = true, refused?: string): LogEntry => ({
  v: 1,
  at: at(minutesAgo),
  event: 'handoff',
  repo: REPO,
  pr,
  round,
  devBot: 'widgets-dev',
  to: 'pr-merge',
  head: SHA,
  ok,
  ...(refused ? { refused } : {}),
  reason: ok ? `handed ${REPO}#${pr} to pr-merge (round ${round})` : `refused: ${refused}`
})
const reply = (pr: number, round: number, kind: 'merged' | 'fix-needed' | 'waiting-owner', detail: string, minutesAgo: number): LogEntry => ({
  v: 1,
  at: at(minutesAgo),
  event: 'reply',
  repo: REPO,
  pr,
  round,
  devBot: 'widgets-dev',
  reply: kind,
  detail,
  verified: true
})

export const LOG: LogEntry[] = [
  handoff(42, 1, 50),
  reply(42, 1, 'fix-needed', 'required check failed: ci (failure)', 45),
  handoff(42, 2, 12),
  handoff(45, 1, 300),
  reply(45, 1, 'fix-needed', 'unresolved review threads', 290),
  handoff(45, 2, 200),
  reply(45, 2, 'fix-needed', 'merge conflict with main', 190),
  handoff(45, 3, 30),
  reply(45, 3, 'waiting-owner', '2 fix rounds already sent to the dev bot', 25)
]

export const LOG_TEXT = `${LOG.map((e) => JSON.stringify(e)).join('\n')}\n`

/** pr-merge's side and a Loomwright park: #44 (no dev-bot handoff) picked up by pr-merge with a
 *  take, then evaluated (wait); #42 evaluated after its round-2 handoff (fix). Shaped exactly as
 *  claim-step.js and merge-step.js write them. */
export const DECISION_SHA = 'd'.repeat(40)
const decision = (pr: number, kind: 'merge' | 'ask-owner' | 'fix' | 'wait' | 'stop', reason: string, round: number, minutesAgo: number, applied = false): LogEntry => ({
  v: 1,
  at: at(minutesAgo),
  event: 'decision',
  repo: REPO,
  pr,
  head: SHA,
  decision: kind,
  reason,
  round,
  holder: 'pr-merge',
  applied,
  ...(kind === 'merge' && applied ? {} : { refused: 'not-merge' as const }),
  mergeSha: applied ? DECISION_SHA : null
})
export const PR_MERGE_LOG: LogEntry[] = [
  { v: 1, at: at(20), event: 'parked-pickup', repo: REPO, pr: 44, holder: 'pr-merge', via: 'take' },
  decision(44, 'wait', 'required check ci is pending', 1, 15),
  decision(42, 'fix', 'required check failed: ci (failure)', 2, 5)
]
export const decisionEntry = decision
