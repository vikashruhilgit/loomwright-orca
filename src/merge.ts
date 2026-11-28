// The merge decision: given what GitHub says about one PR and the project's settings, what the
// `pr-merge` bot does next. Pure: no Orca or Node imports. cli/src/merge-step.ts reads the PR with
// `gh` and the settings from the plugin's store, then calls `decideMerge`. docs/HANDOFF.md is the
// contract; the table in `decideMerge` is its executable form.
import type { MergeMethod, ProjectSettings } from './project'

/** The most fix rounds the merge bot sends back to the dev bot before it asks the owner. */
export const MAX_FIX_ROUNDS = 2

export type CheckState = 'pass' | 'fail' | 'pending'
export type Check = { name: string; state: CheckState; detail: string }

/** One PR as merge-step reads it: `gh pr view --json …` plus the unresolved review threads. */
export type PrState = {
  number: number
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  /** `MERGEABLE`, `CONFLICTING`, or `UNKNOWN` while GitHub computes it. */
  mergeable: string
  /** `CLEAN`, `BLOCKED`, `BEHIND`, `DIRTY`, `DRAFT`, `HAS_HOOKS`, `UNSTABLE`, `UNKNOWN`. */
  mergeStateStatus: string
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or empty (no review policy). */
  reviewDecision: string
  checks: Check[]
  unresolvedThreads: number
  headSha: string
  headRefName: string
  baseRefName: string
}

/** The settings fields the decision reads. */
export type MergeProject = Pick<
  ProjectSettings,
  'repo' | 'baseBranch' | 'mergeRule' | 'effectiveRule' | 'requiredChecks' | 'mergeMethod' | 'deleteBranch' | 'protection'
>

export type FixKind = 'conflict' | 'failed-check' | 'requested-change' | 'unresolved-threads' | 'behind' | 'draft'

export type Decision =
  | { decision: 'merge'; reason: string; method: MergeMethod; deleteBranch: boolean; headSha: string }
  | { decision: 'ask-owner'; reason: string; headSha: string }
  | { decision: 'fix'; fix: FixKind; reason: string; headSha: string }
  | { decision: 'wait'; reason: string; headSha: string }
  | { decision: 'stop'; reason: string; headSha: string }

export type DecideInput = {
  pr: PrState
  project: MergeProject
  /** Fix rounds already sent back to the dev bot for this PR (0 on the first handoff). */
  fixRounds?: number
}

function names(checks: readonly Check[]): string {
  return checks.map((c) => `${c.name} (${c.detail})`).join(', ')
}

/** The checks the project requires, as their states. `all`: every reported check. A named list:
 *  those names, plus any the base branch's protection requires; a required name the PR has not
 *  reported yet counts as pending (CI may not have registered it). */
export function requiredCheckStates(pr: PrState, project: MergeProject): Check[] {
  const protectionNames = project.protection?.requiredChecks ?? []
  if (project.requiredChecks === 'all') {
    const out = [...pr.checks]
    for (const name of protectionNames) {
      if (!pr.checks.some((c) => c.name === name)) out.push({ name, state: 'pending', detail: 'not reported yet' })
    }
    return out
  }
  const wanted = [...new Set([...project.requiredChecks, ...protectionNames])]
  return wanted.map((name) => {
    const same = pr.checks.filter((c) => c.name === name)
    if (same.length === 0) return { name, state: 'pending', detail: 'not reported yet' }
    if (same.some((c) => c.state === 'pending')) return same.find((c) => c.state === 'pending')!
    return same.find((c) => c.state === 'fail') ?? same[0]
  })
}

/**
 * The decision table, top to bottom; the first row that matches decides (docs/HANDOFF.md):
 *
 *  1. closed or merged                          → stop
 *  2. base branch is not the project's          → ask-owner
 *  3. draft                                     → fix (draft)
 *  4. merge conflict                            → fix (conflict)
 *  5. a review requests changes                 → fix (requested-change)
 *  6. a required check failed                   → fix (failed-check)
 *  7. a required check is pending / missing     → wait
 *  8. no checks at all under `all`              → ask-owner (nothing to call green)
 *  9. unresolved review threads                 → fix (unresolved-threads)
 * 10. mergeability still being computed         → wait
 * 11. behind the base, and protection wants it  → fix (behind)
 * 12. an approving review is required, missing  → ask-owner
 * 13. GitHub still blocks it for another reason → ask-owner
 * 14. rule is `ask` (the owner's own choice)    → ask-owner
 * 15. otherwise                                 → merge
 *
 * A `fix` after MAX_FIX_ROUNDS rounds becomes ask-owner. A rule forced to `ask` only by
 * approval-required protection (the owner chose auto) merges once the PR is approved.
 */
export function decideMerge(input: DecideInput): Decision {
  const { pr, project } = input
  const headSha = pr.headSha
  const rounds = input.fixRounds ?? 0
  const fix = (kind: FixKind, reason: string): Decision =>
    rounds >= MAX_FIX_ROUNDS
      ? { decision: 'ask-owner', reason: `${reason}; ${rounds} fix rounds already sent to the dev bot, so the owner decides`, headSha }
      : { decision: 'fix', fix: kind, reason, headSha }

  if (pr.state === 'MERGED') return { decision: 'stop', reason: 'already merged', headSha }
  if (pr.state === 'CLOSED') return { decision: 'stop', reason: 'closed without merging', headSha }
  if (pr.baseRefName !== project.baseBranch) {
    return {
      decision: 'ask-owner',
      reason: `PR targets ${pr.baseRefName}, but ${project.repo} is set up to merge into ${project.baseBranch}`,
      headSha
    }
  }
  if (pr.isDraft || pr.mergeStateStatus === 'DRAFT') return fix('draft', 'PR is a draft; mark it ready before handing off')
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') {
    return fix('conflict', `merge conflict with ${pr.baseRefName}`)
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return fix('requested-change', 'a review requests changes')

  const required = requiredCheckStates(pr, project)
  const failed = required.filter((c) => c.state === 'fail')
  if (failed.length > 0) return fix('failed-check', `required check failed: ${names(failed)}`)
  const pending = required.filter((c) => c.state === 'pending')
  if (pending.length > 0) return { decision: 'wait', reason: `checks pending: ${names(pending)}`, headSha }
  if (project.requiredChecks === 'all' && required.length === 0) {
    return { decision: 'ask-owner', reason: 'the PR reports no checks, so there is nothing to call green', headSha }
  }

  if (pr.unresolvedThreads > 0) return fix('unresolved-threads', `${pr.unresolvedThreads} unresolved review thread(s)`)
  if (pr.mergeable === 'UNKNOWN' || pr.mergeStateStatus === 'UNKNOWN') {
    return { decision: 'wait', reason: 'GitHub is still computing mergeability', headSha }
  }
  if (pr.mergeStateStatus === 'BEHIND') return fix('behind', `branch is behind ${pr.baseRefName} and protection requires it up to date`)

  const needsApproval = (project.protection?.approvingReviews ?? 0) > 0 || pr.reviewDecision === 'REVIEW_REQUIRED'
  if (needsApproval && pr.reviewDecision !== 'APPROVED') {
    return { decision: 'ask-owner', reason: 'an approving review is required and the PR has none', headSha }
  }
  if (pr.mergeStateStatus === 'BLOCKED') {
    return { decision: 'ask-owner', reason: 'GitHub reports the merge as blocked for a reason the checks and reviews do not explain', headSha }
  }
  // The owner's own `ask` holds even after approval; a rule forced to `ask` by approval-required
  // protection is satisfied by the approval just checked.
  if (project.mergeRule === 'ask') return { decision: 'ask-owner', reason: 'merge rule is ask: the owner approves every merge', headSha }
  if (project.effectiveRule === 'ask' && !needsApproval) {
    return { decision: 'ask-owner', reason: 'effective merge rule is ask', headSha }
  }
  return {
    decision: 'merge',
    reason: needsApproval ? 'green and approved' : 'green: checks pass, no conflicts, reviews resolved',
    method: project.mergeMethod,
    deleteBranch: project.deleteBranch,
    headSha
  }
}

// --- Reading gh's answers -----------------------------------------------------------------------

type RawCheck = {
  __typename?: string
  name?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  workflowName?: string
}

/** One `statusCheckRollup` entry (a CheckRun or a StatusContext) as a check state. */
export function checkFromRollup(raw: RawCheck): Check {
  if (raw.__typename === 'StatusContext' || (raw.context !== undefined && raw.name === undefined)) {
    const state = (raw.state ?? '').toUpperCase()
    const name = raw.context ?? '(status)'
    if (state === 'SUCCESS') return { name, state: 'pass', detail: 'success' }
    if (state === 'PENDING' || state === 'EXPECTED') return { name, state: 'pending', detail: state.toLowerCase() }
    return { name, state: 'fail', detail: state.toLowerCase() || 'unknown' }
  }
  const name = raw.name ?? '(check)'
  const status = (raw.status ?? '').toUpperCase()
  if (status !== 'COMPLETED') return { name, state: 'pending', detail: status.toLowerCase() || 'pending' }
  const conclusion = (raw.conclusion ?? '').toUpperCase()
  if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) return { name, state: 'pass', detail: conclusion.toLowerCase() }
  return { name, state: 'fail', detail: conclusion.toLowerCase() || 'no conclusion' }
}

/** The `gh pr view --json` fields merge-step asks for. */
export const PR_VIEW_FIELDS =
  'number,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,headRefOid,headRefName,baseRefName'

export function parsePrView(json: unknown, unresolvedThreads: number): PrState {
  const raw = (json ?? {}) as Record<string, unknown>
  const state = String(raw.state ?? '').toUpperCase()
  if (state !== 'OPEN' && state !== 'CLOSED' && state !== 'MERGED') throw new Error(`gh pr view: unexpected state ${JSON.stringify(raw.state)}`)
  if (typeof raw.headRefOid !== 'string' || !/^[0-9a-f]{40}$/.test(raw.headRefOid)) throw new Error('gh pr view: no head SHA')
  const rollup = Array.isArray(raw.statusCheckRollup) ? (raw.statusCheckRollup as RawCheck[]) : []
  return {
    number: Number(raw.number),
    url: String(raw.url ?? ''),
    state,
    isDraft: raw.isDraft === true,
    mergeable: String(raw.mergeable ?? 'UNKNOWN').toUpperCase(),
    mergeStateStatus: String(raw.mergeStateStatus ?? 'UNKNOWN').toUpperCase(),
    reviewDecision: String(raw.reviewDecision ?? '').toUpperCase(),
    checks: rollup.map(checkFromRollup),
    unresolvedThreads,
    headSha: raw.headRefOid,
    headRefName: String(raw.headRefName ?? ''),
    baseRefName: String(raw.baseRefName ?? '')
  }
}

/** The GraphQL query for review threads (gh pr view has no field for them). */
export const THREADS_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){totalCount nodes{isResolved}}}}}'

/** Unresolved threads from THREADS_QUERY's answer. More than 100 threads: the unseen ones count
 *  as unresolved, so a huge PR is never called resolved by a partial read. */
export function unresolvedFrom(json: unknown): number {
  const threads = (json as {
    data?: { repository?: { pullRequest?: { reviewThreads?: { totalCount?: number; nodes?: { isResolved?: boolean }[] } } } }
  })?.data?.repository?.pullRequest?.reviewThreads
  if (!threads || !Array.isArray(threads.nodes)) throw new Error('review threads: unexpected answer')
  const unseen = Math.max(0, (threads.totalCount ?? threads.nodes.length) - threads.nodes.length)
  return threads.nodes.filter((t) => t.isResolved !== true).length + unseen
}

/** The project's settings out of the plugin store's JSON (`storage.json`, key `project:<repo>`),
 *  or why they cannot be used. */
export function projectFromStore(store: unknown, repo: string): { ok: true; project: ProjectSettings } | { ok: false; reason: string } {
  if (!store || typeof store !== 'object' || Array.isArray(store)) return { ok: false, reason: 'the plugin store is not a JSON object' }
  const value = (store as Record<string, unknown>)[`project:${repo.toLowerCase()}`]
  if (!value || typeof value !== 'object') return { ok: false, reason: `${repo} is not set up (no project:${repo.toLowerCase()} in the store); set it up in the Projects panel` }
  const p = value as Record<string, unknown>
  const rules = ['ask', 'auto-when-green']
  const methods = ['squash', 'merge', 'rebase']
  if (!rules.includes(p.mergeRule as string) || !rules.includes(p.effectiveRule as string)) return { ok: false, reason: `${repo}: stored merge rule is malformed` }
  if (!methods.includes(p.mergeMethod as string)) return { ok: false, reason: `${repo}: stored merge method is malformed` }
  if (typeof p.baseBranch !== 'string' || !p.baseBranch) return { ok: false, reason: `${repo}: stored base branch is missing` }
  if (p.requiredChecks !== 'all' && !(Array.isArray(p.requiredChecks) && p.requiredChecks.every((c) => typeof c === 'string'))) {
    return { ok: false, reason: `${repo}: stored required checks are malformed` }
  }
  return { ok: true, project: value as ProjectSettings }
}
