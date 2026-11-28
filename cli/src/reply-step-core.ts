// What `node cli/lib/cli/src/reply-step.js` does: the dev bot's side of pr-merge's reply
// (docs/HANDOFF.md §2). It parses the reply (`parseReply`), checks it against GitHub, read-only
// (never act on the message alone), and prints the close-out checklist as the exact commands the
// dev bot runs. Its one write is a line in the plugin's handoff log (cli/src/log-writer.ts), for
// the Work panel; it never writes to GitHub.
//
//   merged <sha>          the PR is merged at that SHA → pull the base, remove the worktree (or ask
//                         the owner), close the item;
//   fix-needed <reason>   the dev bot holds the claim again → fix, push, hand off with round + 1;
//   waiting-owner <why>   the owner decides → set the item to Waiting, nothing on the PR.
import { checkClaim, type GitHubClient } from '../../src/claim'
import type { GhRunner } from '../../src/gh'
import { parseReply, type Reply } from '../../src/handoff'
import { PR_MERGE_BOT } from '../../src/project'
import { MAX_ROUND } from './handoff-step-core'
import type { LogOutcome, LogWriter } from './log-writer'

export type ReplyArgs = {
  body: string
  repo: string
  pr: number
  devBot: string
  project: string
  /** The round just handed off; a fix-needed hands off round + 1. */
  round: number
  /** The dev bot's item for this PR (`orca bot item`), when it has one. */
  item: string | null
  /** The worktree that built the PR, as an `orca worktree rm --worktree` selector. */
  worktree: string | null
  /** A checkout of the repo to pull the base into. */
  checkout: string | null
}

export type ReplyDeps = {
  run: GhRunner
  github: GitHubClient
  now: () => number
  /** Where handoff-step.js lives, for the next-round command. */
  cliDir: string
  /** Appends the reply and whether GitHub agreed to the handoff log (cli/src/log-writer.ts). */
  log?: LogWriter
}

export type Step = { do: string; command?: string }

export type ReplyResult = {
  reply: Reply
  repo: string
  pr: number
  /** True when GitHub agrees with the reply; false: do not close out, tell the owner. */
  verified: boolean
  finding: string
  steps: Step[]
  /** Whether the handoff log got this reply. */
  log?: LogOutcome
}

export function parseReplyArgs(argv: readonly string[], env: Record<string, string | undefined>, readFile: (path: string) => string): ReplyArgs {
  const out: ReplyArgs = { body: '', repo: '', pr: 0, devBot: '', project: '', round: 1, item: null, worktree: null, checkout: null }
  let haveBody = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null]
    const value = () => {
      if (inline !== null) return inline
      const next = argv[++i]
      if (next === undefined) throw new Error(`${flag} needs a value`)
      return next
    }
    if (flag === '--body') {
      out.body = value()
      haveBody = true
    } else if (flag === '--body-file') {
      out.body = readFile(value())
      haveBody = true
    } else if (flag === '--repo') out.repo = value()
    else if (flag === '--pr') out.pr = Number(value().replace(/^#/, ''))
    else if (flag === '--dev-bot') out.devBot = value().trim()
    else if (flag === '--project') out.project = value().trim()
    else if (flag === '--round') out.round = Number(value())
    else if (flag === '--item') out.item = value().trim()
    else if (flag === '--worktree') out.worktree = value().trim()
    else if (flag === '--checkout') out.checkout = value().trim()
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!haveBody) throw new Error('--body <reply> or --body-file <path|-> is required')
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(out.repo)) throw new Error('--repo owner/name is required')
  if (!Number.isInteger(out.pr) || out.pr <= 0) throw new Error('--pr <number> is required')
  if (!out.devBot) out.devBot = (env.LOOMWRIGHT_CLAIM_HOLDER ?? '').trim()
  if (!out.devBot) throw new Error('--dev-bot <bot name> is required (or LOOMWRIGHT_CLAIM_HOLDER)')
  if (!out.project) out.project = out.repo.split('/')[1]
  if (!Number.isInteger(out.round) || out.round < 1) throw new Error('--round must be 1 or more')
  if (out.item !== null && !/^\d+$/.test(out.item)) throw new Error('--item must be the item number')
  return out
}

/** Single-quotes a value for a POSIX shell. */
export function sh(value: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/** Checks the reply, then appends it to the handoff log: the only write reply-step makes, and
 *  never to GitHub or the PR. */
export async function replyStep(args: ReplyArgs, deps: ReplyDeps): Promise<ReplyResult> {
  const result = await checkReply(args, deps)
  if (!deps.log) return result
  const log = deps.log({
    v: 1,
    at: new Date(deps.now()).toISOString(),
    event: 'reply',
    repo: args.repo,
    pr: args.pr,
    round: args.round,
    devBot: args.devBot,
    reply: result.reply.kind,
    detail: result.reply.kind === 'merged' ? result.reply.sha : result.reply.reason,
    verified: result.verified
  })
  return { ...result, log }
}

async function checkReply(args: ReplyArgs, deps: ReplyDeps): Promise<ReplyResult> {
  const reply = parseReply(args.body)
  const { repo, pr } = args
  const item = args.item ?? '<item>'
  const holderPrefix = `LOOMWRIGHT_CLAIM_HOLDER=${sh(args.devBot)}`
  const base = { reply, repo, pr }

  if (reply.kind === 'merged') {
    const view = JSON.parse(await deps.run(['pr', 'view', String(pr), '-R', repo, '--json', 'state,mergeCommit,baseRefName,headRefName'])) as {
      state?: string
      mergeCommit?: { oid?: string } | null
      baseRefName?: string
      headRefName?: string
    }
    const oid = (view.mergeCommit?.oid ?? '').toLowerCase()
    if (view.state !== 'MERGED' || oid !== reply.sha) {
      const finding = `reply says merged ${reply.sha.slice(0, 12)}, but GitHub says ${String(view.state).toLowerCase()}${oid ? ` at ${oid.slice(0, 12)}` : ''}`
      return {
        ...base,
        verified: false,
        finding,
        steps: [
          { do: 'Do not close out: keep the item and the worktree.' },
          { do: 'Tell the owner on the item what GitHub says.', command: `orca bot item comment ${item} --text ${sh(`pr-merge replied merged for ${repo}#${pr}, but ${finding}`)}` }
        ]
      }
    }
    const baseBranch = view.baseRefName || 'main'
    const steps: Step[] = [
      {
        do: `Pull ${baseBranch} so the next work starts from the merge.`,
        command: args.checkout ? `git -C ${sh(args.checkout)} pull --ff-only origin ${sh(baseBranch)}` : `git -C <checkout> pull --ff-only origin ${sh(baseBranch)}`
      },
      args.worktree
        ? {
            do: `Remove the PR's worktree (its branch ${view.headRefName ?? ''} is merged).`,
            command: `orca worktree rm --worktree ${sh(args.worktree)}`
          }
        : { do: 'Ask the owner before removing the worktree that built the PR (no --worktree given), or leave it.' },
      { do: 'Close the item.', command: `orca bot item done ${item} --note ${sh(`merged ${repo}#${pr} at ${reply.sha}`)}` }
    ]
    return { ...base, verified: true, finding: `GitHub confirms ${repo}#${pr} merged at ${reply.sha.slice(0, 12)}`, steps }
  }

  if (reply.kind === 'fix-needed') {
    const claim = await checkClaim({ github: deps.github, now: deps.now }, repo, pr)
    const holder = claim.status === 'held' ? claim.claim.holder : null
    if (holder !== args.devBot) {
      const finding = `fix-needed, but ${holder ? `${holder} holds ${repo}#${pr}` : `nobody holds ${repo}#${pr}`}, not ${args.devBot}`
      const steps: Step[] = [{ do: 'Do not push: the claim is not yours.' }]
      if (holder === null) {
        steps.push({
          do: 'The PR is free (pr-merge released it, or the lease ran out): take it, then fix.',
          command: `${holderPrefix} node ${deps.cliDir}/claim-step.js take --repo ${repo} --pr ${pr}`
        })
      } else {
        steps.push({
          do: `Ask ${holder === PR_MERGE_BOT ? 'pr-merge to hand the claim back' : 'the owner who should have it'}.`,
          command: `orca bot item comment ${item} --text ${sh(finding)}`
        })
      }
      return { ...base, verified: false, finding, steps }
    }
    const next = args.round + 1
    const steps: Step[] = [{ do: `Fix: ${reply.reason}` }, { do: 'Push the fix, wait for the PR\'s checks to pass.', command: `${holderPrefix} git push` }]
    if (next > MAX_ROUND) {
      steps.push({
        do: `This was round ${args.round}: pr-merge will not take another round, so the owner decides. Do not hand off again.`,
        command: `orca bot item set ${item} --status needs-you --note ${sh(`${repo}#${pr}: ${args.round} rounds done; last fix-needed: ${reply.reason}`)}`
      })
    } else {
      steps.push({
        do: `Hand off again as round ${next}.`,
        command: `${holderPrefix} node ${deps.cliDir}/handoff-step.js --repo ${repo} --pr ${pr} --project ${sh(args.project)} --dev-bot ${sh(args.devBot)} --round ${next}`
      })
    }
    return { ...base, verified: true, finding: `${args.devBot} holds ${repo}#${pr} again`, steps }
  }

  return {
    ...base,
    verified: true,
    finding: `pr-merge is waiting on the owner: ${reply.reason}`,
    steps: [
      { do: 'Set the item to Waiting; write nothing to the PR. pr-merge and the owner take it from here.', command: `orca bot item set ${item} --status waiting --note ${sh(`pr-merge: ${reply.reason}`)}` }
    ]
  }
}
