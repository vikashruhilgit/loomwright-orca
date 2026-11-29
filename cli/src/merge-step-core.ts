// What `node cli/lib/cli/src/merge-step.js` does, with GitHub and the store passed in so tests can
// fake them. Reads one PR and the project's settings, decides with src/merge.ts, and with
// `apply` merges, only as the claim holder and only the head SHA it evaluated. Each evaluation run
// with `apply`, or by the PR's live claim holder, is appended to the handoff log (docs/WORK.md);
// a read-only evaluation by anyone else is not. docs/HANDOFF.md.
import { allowedMergers, mayMerge, policyOf, PR_MERGE_HOLDER } from '../../src/policy'
import { checkClaim, releaseClaim, type GitHubClient } from '../../src/claim'
import type { GhRunner } from '../../src/gh'
import { decideMerge, parsePrView, projectFromStore, PR_VIEW_FIELDS, THREADS_QUERY, unresolvedFrom, type Decision } from '../../src/merge'
import type { ProjectSettings } from '../../src/project'
import type { DecisionLogEntry } from '../../src/handoff-log'
import type { LogOutcome, LogWriter } from './log-writer'

export type MergeStepArgs = {
  repo: string
  pr: number
  apply: boolean
  /** The head SHA the handoff named: anything else is not merged. */
  expectSha: string | null
  fixRounds: number
  /** Who is merging (LOOMWRIGHT_CLAIM_HOLDER, or --holder). Needed for --apply. */
  holder: string | null
}

export type StoreRead = { source: string; json: unknown } | { source: string; error: string }

export type MergeStepDeps = {
  /** gh, for `pr view`, the review-threads query and `pr merge`. */
  run: GhRunner
  /** The claim protocol's client (gh in real use). */
  github: GitHubClient
  readStore: () => StoreRead
  now: () => number
  /** The handoff log (cli/src/log-writer.ts); absent: nothing is logged. */
  log?: LogWriter
}

export type Applied =
  | { merged: true; mergeSha: string | null; claimReleased: boolean }
  | { merged: false; refused: 'not-merge' | 'no-holder' | 'not-merger' | 'not-holder' | 'stale-sha' | 'merge-failed'; reason: string }

export type MergeStepResult = {
  repo: string
  pr: number
  settingsSource: string
  project: Pick<ProjectSettings, 'mergeRule' | 'effectiveRule' | 'mergeMethod' | 'deleteBranch' | 'requiredChecks' | 'baseBranch' | 'devBot'> | null
  headSha: string | null
  decision: Decision
  applied?: Applied
  /** Whether the decision went into the handoff log. */
  log?: LogOutcome
}

export function parseArgs(argv: readonly string[], env: Record<string, string | undefined>): MergeStepArgs & { store: string | null } {
  const out = { repo: '', pr: 0, apply: false, expectSha: null as string | null, fixRounds: 0, holder: null as string | null, store: null as string | null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null]
    const value = () => {
      if (inline !== null) return inline
      const next = argv[++i]
      if (next === undefined) throw new Error(`${flag} needs a value`)
      return next
    }
    if (flag === '--repo') out.repo = value()
    else if (flag === '--pr') out.pr = Number(value().replace(/^#/, ''))
    else if (flag === '--apply') out.apply = true
    else if (flag === '--expect-sha') out.expectSha = value().toLowerCase()
    else if (flag === '--fix-rounds') out.fixRounds = Number(value())
    else if (flag === '--holder') out.holder = value()
    else if (flag === '--store') out.store = value()
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(out.repo)) throw new Error('--repo owner/name is required')
  if (!Number.isInteger(out.pr) || out.pr <= 0) throw new Error('--pr <number> is required')
  if (out.expectSha !== null && !/^[0-9a-f]{40}$/.test(out.expectSha)) throw new Error('--expect-sha must be a full 40-char SHA')
  if (!Number.isInteger(out.fixRounds) || out.fixRounds < 0) throw new Error('--fix-rounds must be 0 or more')
  out.holder = (out.holder ?? env.LOOMWRIGHT_CLAIM_HOLDER ?? '').trim() || null
  return out
}

async function readPr(deps: MergeStepDeps, repo: string, pr: number) {
  const view = JSON.parse(await deps.run(['pr', 'view', String(pr), '-R', repo, '--json', PR_VIEW_FIELDS])) as unknown
  const [owner, name] = repo.split('/')
  const threads = JSON.parse(
    await deps.run(['api', 'graphql', '-f', `query=${THREADS_QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${pr}`])
  ) as unknown
  return parsePrView(view, unresolvedFrom(threads))
}

export async function mergeStep(args: MergeStepArgs, deps: MergeStepDeps): Promise<MergeStepResult> {
  const result = await evaluate(args, deps)
  if (!deps.log) return result
  const why = await logWorthy(args, deps)
  if (why !== true) return { ...result, log: { written: false, file: null, note: why } }
  return { ...result, log: deps.log(decisionEntry(args, result, deps.now())) }
}

/** True when this run goes into the log: with --apply, or as the PR's live claim holder (one
 *  claim read, only when a holder is named). Otherwise why not. */
async function logWorthy(args: MergeStepArgs, deps: MergeStepDeps): Promise<true | string> {
  if (args.apply) return true
  if (!args.holder) return 'not logged: a read-only evaluation (no --apply, no holder)'
  try {
    const claim = await checkClaim({ github: deps.github, now: deps.now }, args.repo, args.pr)
    if (claim.status === 'held' && claim.claim.holder === args.holder) return true
    return `not logged: a read-only evaluation by ${args.holder}, who does not hold the claim`
  } catch (error) {
    return `not logged: the claim could not be read (${String((error as Error).message).split('\n')[0].slice(0, 200)})`
  }
}

export function decisionEntry(args: MergeStepArgs, result: MergeStepResult, now: number): DecisionLogEntry {
  const applied = result.applied
  return {
    v: 1,
    at: new Date(now).toISOString(),
    event: 'decision',
    repo: args.repo,
    pr: args.pr,
    head: result.headSha && /^[0-9a-f]{40}$/.test(result.headSha) ? result.headSha : null,
    decision: result.decision.decision,
    reason: result.decision.reason,
    round: args.fixRounds + 1,
    holder: args.holder,
    applied: applied?.merged === true,
    ...(applied && !applied.merged ? { refused: applied.refused } : {}),
    mergeSha: applied?.merged && applied.mergeSha && /^[0-9a-f]{40}$/.test(applied.mergeSha) ? applied.mergeSha : null
  }
}

async function evaluate(args: MergeStepArgs, deps: MergeStepDeps): Promise<MergeStepResult> {
  const { repo, pr } = args
  const store = deps.readStore()
  const settled = 'json' in store ? projectFromStore(store.json, repo) : { ok: false as const, reason: `plugin store unreadable: ${store.error}` }
  const base = { repo, pr, settingsSource: store.source }

  if (!settled.ok) {
    // No settings, no rule to apply: the owner decides. Nothing is read from or written to the PR.
    const decision: Decision = { decision: 'ask-owner', reason: settled.reason, headSha: '' }
    return { ...base, project: null, headSha: null, decision, ...(args.apply ? { applied: notMerge(decision) } : {}) }
  }
  const project = settled.project
  const summary = {
    mergeRule: project.mergeRule,
    effectiveRule: project.effectiveRule,
    mergeMethod: project.mergeMethod,
    deleteBranch: project.deleteBranch,
    requiredChecks: project.requiredChecks,
    baseBranch: project.baseBranch,
    // Who pr-merge answers when a handoff says `dev-bot: none` (src/handoff.ts replyRecipient).
    devBot: project.devBot ?? null
  }

  const state = await readPr(deps, repo, pr)
  let decision = decideMerge({ pr: state, project, fixRounds: args.fixRounds })
  if (args.expectSha && state.state === 'OPEN' && state.headSha !== args.expectSha) {
    decision = {
      decision: 'ask-owner',
      reason: `head moved since the handoff: handed off ${args.expectSha.slice(0, 12)}, now ${state.headSha.slice(0, 12)}; someone pushed to a PR pr-merge holds`,
      headSha: state.headSha
    }
    const result: MergeStepResult = { ...base, project: summary, headSha: state.headSha, decision }
    if (args.apply) result.applied = { merged: false, refused: 'stale-sha', reason: decision.reason }
    return result
  }
  const result: MergeStepResult = { ...base, project: summary, headSha: state.headSha, decision }
  if (!args.apply) return result
  if (decision.decision !== 'merge') {
    result.applied = notMerge(decision)
    return result
  }
  result.applied = await applyMerge(args, deps, decision, project)
  return result
}

function notMerge(decision: Decision): Applied {
  return { merged: false, refused: 'not-merge', reason: `decision is ${decision.decision}: nothing merged` }
}

async function applyMerge(
  args: MergeStepArgs,
  deps: MergeStepDeps,
  decision: Extract<Decision, { decision: 'merge' }>,
  project: ProjectSettings
): Promise<Applied> {
  const { repo, pr } = args
  if (!args.holder) {
    return { merged: false, refused: 'no-holder', reason: '--apply needs LOOMWRIGHT_CLAIM_HOLDER (or --holder): only the claim holder merges' }
  }
  // 0. Only pr-merge, or a holder the project lists, merges (docs/GUARD.md rule 1). The claim
  //    guard refuses the command first; this holds when merge-step runs outside a hooked session.
  const policy = policyOf(project)
  const mergers = policy ? allowedMergers(policy) : [PR_MERGE_HOLDER]
  if (!(policy ? mayMerge(policy, args.holder) : args.holder === PR_MERGE_HOLDER)) {
    return {
      merged: false,
      refused: 'not-merger',
      reason: `${args.holder} may not merge ${repo}: merges are for ${mergers.join(', ')} (the project's mergers); hand the PR to pr-merge`
    }
  }
  // 1. The caller must hold the live claim (docs/CLAIM.md: re-check before each destructive step).
  const claim = await checkClaim({ github: deps.github, now: deps.now }, repo, pr)
  if (claim.status !== 'held' || claim.claim.holder !== args.holder) {
    const who = claim.status === 'held' ? `${claim.claim.holder} holds it until ${claim.claim.leaseUntil}` : 'nobody holds it'
    return { merged: false, refused: 'not-holder', reason: `${args.holder} does not hold ${repo}#${pr} (${who}); take the claim first` }
  }
  // 2. The head must still be the SHA just evaluated.
  const now = JSON.parse(await deps.run(['pr', 'view', String(pr), '-R', repo, '--json', 'headRefOid,state'])) as { headRefOid?: string; state?: string }
  if (now.headRefOid !== decision.headSha) {
    return {
      merged: false,
      refused: 'stale-sha',
      reason: `head moved after evaluation: evaluated ${decision.headSha.slice(0, 12)}, now ${String(now.headRefOid).slice(0, 12)}; run merge-step again`
    }
  }
  // 3. Merge that SHA only: GitHub refuses --match-head-commit when the head moved in between.
  const methodFlag = decision.method === 'squash' ? '--squash' : decision.method === 'rebase' ? '--rebase' : '--merge'
  const mergeArgs = ['pr', 'merge', String(pr), '-R', repo, methodFlag, '--match-head-commit', decision.headSha]
  if (decision.deleteBranch) mergeArgs.push('--delete-branch')
  try {
    await deps.run(mergeArgs)
  } catch (error) {
    const message = String((error as Error).message)
    const stale = /head branch was modified|expected head sha|does not match|Head branch is out of date/i.test(message)
    return { merged: false, refused: stale ? 'stale-sha' : 'merge-failed', reason: message.split('\n')[0].slice(0, 400) }
  }
  // 4. Read the merge commit back, then release the claim (the PR is done).
  let mergeSha: string | null = null
  try {
    const after = JSON.parse(await deps.run(['pr', 'view', String(pr), '-R', repo, '--json', 'state,mergeCommit'])) as {
      state?: string
      mergeCommit?: { oid?: string } | null
    }
    mergeSha = after.mergeCommit?.oid ?? null
  } catch {
    mergeSha = null
  }
  let claimReleased = false
  try {
    claimReleased = (await releaseClaim({ github: deps.github, now: deps.now }, { repo, pr, holder: args.holder })).released
  } catch {
    claimReleased = false // A merged PR with a leftover marker expires on its own.
  }
  return { merged: true, mergeSha, claimReleased }
}
