// What `node cli/lib/cli/src/handoff-step.js` does, with GitHub and the Orca send passed in so tests
// can fake them: the dev bot's side of the handoff (docs/HANDOFF.md §1). In order:
//
//  1. ready?   the PR is open, not a draft, has no conflict, and every check it reports passed;
//     receiver? the merge bot accepts PR handoffs (src/receivers.ts; unknown counts as no). If not,
//              refused `not-accepting` before any claim write: the dev bot keeps the claim;
//  2. claim    handoverClaim dev bot → pr-merge (posts pr-merge's marker, then deletes the dev
//              bot's: no gap, never two holders);
//  3. head     the head is still the SHA read in 1 (else hand the claim back);
//  4. send     `orca orchestration send --to bot:pr-merge --type handoff` with the handoff body;
//              when Orca refuses that type because this session is a dispatched worker (it may
//              only report to the bot that started it), once more as `--type status`: pr-merge
//              takes any message whose body starts `loomwright-handoff v1` as its job.
//
// If 3 or 4 fails, the claim is handed back to the dev bot the same way (pr-merge's marker is
// live until the dev bot's new one is in place), so the PR is never left unclaimed. If even that
// fails, pr-merge's marker stays live (the lease expires on its own) and the result says so.
import { checkClaim, handoverClaim, isValidHolder, MAX_LEASE_MINUTES, type GitHubClient } from '../../src/claim'
import type { GhRunner } from '../../src/gh'
import { formatHandoff, NO_DEV_BOT, type Handoff } from '../../src/handoff'
import { MAX_FIX_ROUNDS, parsePrView, PR_VIEW_FIELDS, type PrState } from '../../src/merge'
import { PR_MERGE_BOT } from '../../src/project'
import { receiverStatus, type MirrorRead, type ReceiverStatus } from '../../src/receivers'
import type { LogOutcome, LogWriter } from './log-writer'

/** The highest round a dev bot hands off: pr-merge sends at most MAX_FIX_ROUNDS fixes back, so
 *  round MAX_FIX_ROUNDS + 1 is the last handoff; after that the owner decides. */
export const MAX_ROUND = MAX_FIX_ROUNDS + 1
export const HANDOFF_LEASE_MINUTES = 60

export type HandoffArgs = {
  repo: string
  pr: number
  project: string
  /** The dev bot's Orca bot name, and its claim holder id. */
  devBot: string
  round: number
  /** The merge bot to hand to (its bot name and its holder id). */
  to: string
  leaseMinutes: number
  /** Hand off a PR that reports no checks at all (a repo without CI). */
  allowNoChecks: boolean
}

/** The orchestration message types a handoff goes out as: `handoff`, else `status` when Orca
 *  refuses `handoff` from a dispatched worker (docs/HANDOFF.md §1). */
export type SendType = 'handoff' | 'status'
export type SendRequest = { to: string; subject: string; body: string; type: SendType }
/** What one send did. `workerRefused`: Orca refused the type because the session is a dispatched
 *  worker (`isWorkerRefusal`), so the same body may go again as `status`. */
export type SendOutcome = { ok: boolean; detail: string; workerRefused?: boolean }
/** Sends one handoff; throws (or returns ok false) when Orca refuses it. */
export type Sender = (request: SendRequest) => Promise<SendOutcome>

/** The lead of Orca's refusal when a dispatched worker sends `--type handoff` (seen live on
 *  studio-sandbox#39): "Giving the job away is the call of the bot that started you,
 *  so report to it, or send --type question or --type status". */
export const WORKER_REFUSAL_TEXT = 'Giving the job away is the call of the bot that started you'

/** True for that refusal: a failed run (non-zero exit) whose message carries the lead sentence,
 *  or, if Orca rewords the lead, both "the bot that started you" and the `--type status` it
 *  offers. Case and whitespace (line wraps) do not matter. Anything else is a real failure. */
export function isWorkerRefusal(message: string, exitCode: number | null | undefined): boolean {
  if (exitCode === 0) return false
  const text = message.replace(/\s+/g, ' ').toLowerCase()
  if (text.includes(WORKER_REFUSAL_TEXT.toLowerCase())) return true
  return text.includes('the bot that started you') && text.includes('--type status')
}

export type HandoffDeps = {
  run: GhRunner
  github: GitHubClient
  send: Sender
  now: () => number
  /** Appends the outcome to the handoff log the Work panel reads (cli/src/log-writer.ts). */
  log?: LogWriter
  /** Reads the handoff receivers mirror (cli/src/receiver-read.ts). Absent: every handoff is
   *  refused `not-accepting` (fail closed). */
  receivers?: () => MirrorRead
}

export type Refusal = 'not-ready' | 'not-accepting' | 'claim' | 'head-moved' | 'send-failed'

export type HandoffResult = {
  ok: boolean
  repo: string
  pr: number
  round: number
  head: string | null
  /** Who holds the claim when handoff-step exits (read from GitHub). */
  holder: string | null
  refused?: Refusal
  reason: string
  /** Set when the claim had been handed over and had to come back. */
  restored?: boolean
  body?: string
  sent?: string
  /** The message type the handoff went out as (set when it was sent). */
  sentAs?: SendType
  /** Whether the handoff log got this attempt (absent: not logged, e.g. refused not-ready). */
  log?: LogOutcome
  /** The receiver check's answer, when it refused the handoff. */
  receiver?: ReceiverStatus
}

export function parseHandoffArgs(argv: readonly string[], env: Record<string, string | undefined>): HandoffArgs {
  const out: HandoffArgs = {
    repo: '',
    pr: 0,
    project: '',
    devBot: '',
    round: 1,
    to: PR_MERGE_BOT,
    leaseMinutes: HANDOFF_LEASE_MINUTES,
    allowNoChecks: false
  }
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
    else if (flag === '--project') out.project = value().trim()
    else if (flag === '--dev-bot') out.devBot = value().trim()
    else if (flag === '--round') out.round = Number(value())
    else if (flag === '--to') out.to = value().trim()
    else if (flag === '--lease-minutes') out.leaseMinutes = Number(value())
    else if (flag === '--allow-no-checks') out.allowNoChecks = true
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(out.repo)) throw new Error('--repo owner/name is required')
  if (!Number.isInteger(out.pr) || out.pr <= 0) throw new Error('--pr <number> is required')
  if (!out.project) throw new Error('--project <name> is required')
  const envHolder = (env.LOOMWRIGHT_CLAIM_HOLDER ?? '').trim()
  if (!out.devBot) out.devBot = envHolder
  if (!out.devBot || !isValidHolder(out.devBot) || out.devBot.toLowerCase() === NO_DEV_BOT) {
    throw new Error('--dev-bot <bot name> is required (letters, digits, . _ : @ / + -; not "none")')
  }
  // The claim guard reads LOOMWRIGHT_CLAIM_HOLDER; a different --dev-bot would hand over a claim
  // the session is not known by.
  if (envHolder && envHolder !== out.devBot) throw new Error(`LOOMWRIGHT_CLAIM_HOLDER=${envHolder} but --dev-bot ${out.devBot}: they must be the same bot`)
  if (!isValidHolder(out.to) || out.to === out.devBot) throw new Error('--to must be another bot name (default pr-merge)')
  if (!Number.isInteger(out.round) || out.round < 1) throw new Error('--round must be 1 or more')
  if (!Number.isInteger(out.leaseMinutes) || out.leaseMinutes < 1 || out.leaseMinutes > MAX_LEASE_MINUTES) {
    throw new Error(`--lease-minutes must be 1-${MAX_LEASE_MINUTES} (the soft lease cap)`)
  }
  return out
}

/** Why the PR is not ready to hand off from the dev bot's side, or null when it is. pr-merge
 *  still decides on its own (reviews, protection, the owner's rule); this only keeps a dev bot from
 *  handing off work that is plainly not finished. */
export function notReady(pr: PrState, allowNoChecks: boolean): string | null {
  if (pr.state !== 'OPEN') return `PR is ${pr.state.toLowerCase()}`
  if (pr.isDraft || pr.mergeStateStatus === 'DRAFT') return 'PR is a draft: mark it ready for review first'
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return `merge conflict with ${pr.baseRefName}: rebase or merge ${pr.baseRefName} first`
  const failed = pr.checks.filter((c) => c.state === 'fail')
  if (failed.length) return `checks failed: ${failed.map((c) => `${c.name} (${c.detail})`).join(', ')}`
  const pending = pr.checks.filter((c) => c.state === 'pending')
  if (pending.length) return `checks still running: ${pending.map((c) => `${c.name} (${c.detail})`).join(', ')}; hand off once they pass`
  if (pr.checks.length === 0 && !allowNoChecks) return 'the PR reports no checks, so nothing says it is green (pass --allow-no-checks for a repo without CI)'
  return null
}

async function holderNow(deps: HandoffDeps, repo: string, pr: number): Promise<string | null> {
  try {
    const claim = await checkClaim({ github: deps.github, now: deps.now }, repo, pr)
    return claim.status === 'held' ? claim.claim.holder : null
  } catch {
    return null
  }
}

/** Runs the handoff, then logs every attempt that got past the readiness check (a claim write
 *  may have happened): the round, the outcome, and the head. */
export async function handoffStep(args: HandoffArgs, deps: HandoffDeps): Promise<HandoffResult> {
  const result = await runHandoff(args, deps)
  if (!deps.log || result.refused === 'not-ready') return result
  const log = deps.log({
    v: 1,
    at: new Date(deps.now()).toISOString(),
    event: 'handoff',
    repo: args.repo,
    pr: args.pr,
    round: args.round,
    devBot: args.devBot,
    to: args.to,
    head: result.head && /^[0-9a-f]{40}$/.test(result.head) ? result.head : null,
    ok: result.ok,
    ...(result.refused ? { refused: result.refused } : {}),
    ...(result.sentAs ? { sentAs: result.sentAs } : {}),
    reason: result.reason
  })
  return { ...result, log }
}

async function runHandoff(args: HandoffArgs, deps: HandoffDeps): Promise<HandoffResult> {
  const { repo, pr, round } = args
  const base = { repo, pr, round }
  const options = { github: deps.github, now: deps.now }
  const leaseMs = args.leaseMinutes * 60_000

  if (round > MAX_ROUND) {
    return {
      ...base,
      ok: false,
      head: null,
      holder: await holderNow(deps, repo, pr),
      refused: 'not-ready',
      reason: `round ${round}: pr-merge has already sent ${MAX_FIX_ROUNDS} fix rounds back, so the owner decides; tell them instead of handing off again`
    }
  }

  // 1. Ready, from the dev bot's side.
  const view = parsePrView(JSON.parse(await deps.run(['pr', 'view', String(pr), '-R', repo, '--json', PR_VIEW_FIELDS])) as unknown, 0)
  const why = notReady(view, args.allowNoChecks)
  if (why) return { ...base, ok: false, head: view.headSha, holder: await holderNow(deps, repo, pr), refused: 'not-ready', reason: why }

  // 1b. The receiver must be accepting handoffs, asked before any claim write: a claim handed to
  //     a merge bot that is not taking work sits there with nobody acting on it (loomwright#1065).
  //     Unknown (no mirror) counts as not accepting. Like a failed send, the dev bot keeps the claim.
  const answer = receiverStatus(args.to, deps.receivers ? deps.receivers() : { text: null, why: 'no receivers reader' })
  if (answer.exit !== 0) {
    return {
      ...base,
      ok: false,
      head: view.headSha,
      holder: await holderNow(deps, repo, pr),
      refused: 'not-accepting',
      receiver: answer.status,
      reason: `${answer.status.reason}. Nothing was handed over: ${args.devBot} keeps the claim; tell the owner the PR is ready and waiting for ${args.to}`
    }
  }

  // The body is built before any write, so a bad field can never strand a handed-over claim.
  const handoff: Handoff = { repo, pr, project: args.project, devBot: args.devBot, head: view.headSha, round }
  const body = formatHandoff(handoff)

  // Once pr-merge's marker holds the PR, any failure hands it back before exiting.
  const giveBack = async (refused: Refusal, reason: string): Promise<HandoffResult> => {
    let restored = false
    let restoreNote = ''
    try {
      const back = await handoverClaim(options, { repo, pr, from: args.to, to: args.devBot, toKind: 'orca-bot', leaseMs })
      restored = back.ok
      if (!back.ok) restoreNote = `; handing the claim back failed (${back.reason}), so ${args.to}'s marker stays until its lease ends: tell the owner`
    } catch (error) {
      restoreNote = `; handing the claim back failed (${String((error as Error).message).split('\n')[0]}), so ${args.to}'s marker stays until its lease ends: tell the owner`
    }
    return {
      ...base,
      ok: false,
      head: view.headSha,
      holder: await holderNow(deps, repo, pr),
      refused,
      restored,
      reason: `${reason}${restored ? `; the claim is back with ${args.devBot}` : restoreNote}`
    }
  }

  // 2. Hand the claim over (it checks the dev bot is the live holder first).
  let over: Awaited<ReturnType<typeof handoverClaim>>
  try {
    over = await handoverClaim(options, { repo, pr, from: args.devBot, to: args.to, toKind: 'orca-bot', leaseMs })
  } catch (error) {
    // A GitHub error part-way: if pr-merge's marker already won, hand it back; else the dev
    // bot's older marker still holds the PR.
    const reason = `handing the claim over failed: ${String((error as Error).message).split('\n')[0]}`
    if ((await holderNow(deps, repo, pr)) === args.to) return giveBack('claim', reason)
    return { ...base, ok: false, head: view.headSha, holder: await holderNow(deps, repo, pr), refused: 'claim', reason }
  }
  if (!over.ok) {
    const held = over.heldBy ? `${over.heldBy.holder} holds it until ${over.heldBy.leaseUntil}` : 'nobody holds it'
    const hint =
      over.reason === 'not-held'
        ? `take it first: claim-step.js take as ${args.devBot}`
        : over.heldBy?.holder === args.to
          ? `already handed over: ${args.to} has it, nothing to do`
          : over.reason === 'lost-race'
            ? 'someone else wrote a marker at the same moment: check, then retry once'
            : 'tell the owner'
    return {
      ...base,
      ok: false,
      head: view.headSha,
      holder: await holderNow(deps, repo, pr),
      refused: 'claim',
      reason: `${args.devBot} could not hand ${repo}#${pr} over (${over.reason}; ${held}): ${hint}`
    }
  }

  // 3. The head must still be the SHA judged ready (the guard now refuses the dev bot's pushes).
  let headNow: string | undefined
  try {
    headNow = (JSON.parse(await deps.run(['pr', 'view', String(pr), '-R', repo, '--json', 'headRefOid'])) as { headRefOid?: string }).headRefOid
  } catch (error) {
    return giveBack('head-moved', `could not re-read the head: ${String((error as Error).message).split('\n')[0]}`)
  }
  if (headNow !== view.headSha) {
    return giveBack('head-moved', `head moved while handing over: ${view.headSha.slice(0, 12)} → ${String(headNow).slice(0, 12)}; check it, then hand off again`)
  }

  // 4. Send the handoff: as `handoff`, and once more as `status` when Orca refuses `handoff`
  //    because this session is a dispatched worker. Any other failure hands the claim back.
  const sendAs = async (type: SendType): Promise<SendOutcome> => {
    try {
      return await deps.send({ to: args.to, subject: `handoff ${repo}#${pr}`, body, type })
    } catch (error) {
      return { ok: false, detail: String((error as Error).message).split('\n')[0] }
    }
  }
  let sentAs: SendType = 'handoff'
  let sent = await sendAs('handoff')
  if (!sent.ok && sent.workerRefused) {
    const first = sent.detail
    sentAs = 'status'
    sent = await sendAs('status')
    if (!sent.ok) sent = { ok: false, detail: `as handoff: ${first}; as status: ${sent.detail}` }
  }
  if (!sent.ok) return { ...(await giveBack('send-failed', `the handoff to bot:${args.to} was not sent: ${sent.detail}`)), body }

  return {
    ...base,
    ok: true,
    head: view.headSha,
    holder: over.claim.holder,
    reason: `handed ${repo}#${pr} at ${view.headSha.slice(0, 12)} to ${args.to} (round ${round}${
      sentAs === 'status' ? ', sent as --type status: Orca refuses --type handoff from a dispatched worker' : ''
    }); stop writing to the PR and wait for its reply`,
    body,
    sent: sent.detail,
    sentAs
  }
}

/** The Sender over `orca orchestration send --json`. A refused send exits non-zero, so `run`
 *  throws (src/orca-cli.ts puts stderr in the message and the exit status in `exitCode`); the
 *  worker refusal comes back as `workerRefused`, every other throw goes on up. */
export function orcaSender(run: (args: string[]) => Promise<string>): Sender {
  return async ({ to, subject, body, type }) => {
    let out: string
    try {
      out = await run(['orchestration', 'send', '--to', `bot:${to}`, '--type', type, '--subject', subject, '--body', body, '--json'])
    } catch (error) {
      const message = String((error as Error).message)
      const exitCode = (error as { exitCode?: number | null }).exitCode
      if (isWorkerRefusal(message, exitCode ?? null)) return { ok: false, detail: message.split('\n')[0], workerRefused: true }
      throw error
    }
    let parsed: { ok?: boolean; error?: { message?: string } } = {}
    try {
      parsed = JSON.parse(out) as typeof parsed
    } catch {
      return { ok: false, detail: `orca printed no JSON: ${out.slice(0, 200)}` }
    }
    if (parsed.ok !== true) return { ok: false, detail: parsed.error?.message ?? 'orca said ok: false' }
    return { ok: true, detail: `sent to bot:${to} as --type ${type}` }
  }
}
