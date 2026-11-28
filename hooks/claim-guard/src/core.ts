// The Claude Code PreToolUse half of the claim guard: decides one Bash tool call from GitHub
// directly, so it works in every Claude Code session — Orca terminal, Orca chat / structured
// worker, Orca bot, or plain `claude` — where the plugin's agent.tool.before hook does not reach
// (Orca hooks terminal agents only; see vikashruhilgit/loomwright-orca#3). It also refuses agent
// writes to the plugin's settings store (src/settings-guard.ts), on Bash and the file tools.
//
// It guards only repos whose owner is in `owners` (default vikashruhilgit, env
// LOOMWRIGHT_CLAIM_OWNERS). A write to any other repo, or one whose repo cannot be resolved, is
// allowed at once without calling GitHub, so a GitHub outage cannot block work elsewhere.
//
// Which commands write to which PR, and whether a claim refuses them, is NOT decided here: that
// is src/guard.ts (`findWrites`, `decide`), the same code the Orca worker runs, so the two cannot
// drift. This file only gathers what `decide` needs — the command's git context and the live
// claims on the repos it touches — and turns the answer into a hook decision.
import { claimsFrom, CLAIM_LABEL, winner, type IssueComment } from '../../../src/claim'
import { decide, findWrites, resolveCwd, type CommandContext, type IndexedClaim } from '../../../src/guard'
import {
  approvalsNeeded,
  askBeforePushDenial,
  consumeApproval,
  policyDenial,
  type ApprovalStore,
  type ProjectPolicy
} from '../../../src/policy'
import { settingsWriteDenial, type GuardPaths } from '../../../src/settings-guard'

/** The PreToolUse fields this hook reads (Claude Code sends more). */
export type HookPayload = {
  hook_event_name?: string
  tool_name?: string
  tool_input?: unknown
  cwd?: string
}

export type LabeledPr = { number: number; title: string; headRefName: string }

/** What the hook reaches outside itself; main.ts wires `gh`/`git` and a file cache, tests fake it. */
export type HookDeps = {
  /** repo, branch and checkout root of a directory, or null when it is not a git checkout. */
  gitContext(path: string): Promise<CommandContext | null>
  /** Open PRs in `repo` carrying the claim label. */
  labeledPrs(repo: string): Promise<LabeledPr[]>
  comments(repo: string, pr: number): Promise<IssueComment[]>
  /** LOOMWRIGHT_CLAIM_HOLDER of the session: writes to PRs it holds are allowed. */
  holder: string | null
  /** Repo owners (GitHub users / orgs) the guard applies to, compared case-insensitively. */
  owners: readonly string[]
  now: () => number
  /** The projects set up in the Projects panel (the plugin store, read-only). Absent: none. */
  projects?: () => ProjectPolicy[]
  /** The repo a named git remote points at, for `git push <remote>`. */
  remoteRepo?: (path: string | null, remote: string) => Promise<string | null>
  /** Owner push approvals (`<store>/push-approvals/`); absent: none can be found. */
  approvals?: ApprovalStore | null
  /** What the settings guard protects; absent: the root-agnostic patterns only. */
  paths?: GuardPaths
  /** Follows symlinks for the settings guard (null when the path does not resolve). */
  realpath?: (path: string) => string | null
}

export const DEFAULT_OWNERS = ['vikashruhilgit'] as const

/** LOOMWRIGHT_CLAIM_OWNERS: comma- or space-separated owners. Unset or blank: the default. */
export function parseOwners(value: string | undefined): string[] {
  const owners = (value ?? '').split(/[\s,]+/).map((o) => o.trim()).filter(Boolean)
  return owners.length > 0 ? owners : [...DEFAULT_OWNERS]
}

/** Whether the guard applies to `repo` (`owner/name`). An unknown repo is not ours to guard. */
export function ownedBy(owners: readonly string[], repo: string | null): boolean {
  if (!repo || !repo.includes('/')) return false
  const owner = repo.slice(0, repo.indexOf('/')).toLowerCase()
  return owners.some((o) => o.toLowerCase() === owner)
}

export type HookDecision =
  | { decision: 'allow'; why: string }
  | { decision: 'deny'; reason: string }

const MARKER = '<!-- loomwright-claim v1'

function commandOf(payload: HookPayload): string | null {
  if (payload.tool_name !== 'Bash') return null
  const input = payload.tool_input
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const command = (input as { command?: unknown }).command
  return typeof command === 'string' ? command : null
}

function unknownAt(path: string | null): CommandContext {
  return { repo: null, branch: null, path }
}

/** The claims on `repo` that hold a PR now: labeled open PRs, plus `extraPrs` read directly
 *  (a marker without the label still counts for a PR the command names). */
async function liveClaims(deps: HookDeps, repo: string, extraPrs: Set<number>): Promise<IndexedClaim[]> {
  const out: IndexedClaim[] = []
  const now = deps.now()
  const prs = await deps.labeledPrs(repo)
  const seen = new Set<number>()
  const add = async (pr: number, branch: string, title: string) => {
    if (seen.has(pr)) return
    seen.add(pr)
    const held = winner(claimsFrom(await deps.comments(repo, pr)), now)
    if (held) out.push({ repo, pr, branch, title, claim: held })
  }
  for (const pr of prs) await add(pr.number, pr.headRefName, pr.title)
  for (const pr of extraPrs) {
    const labeled = prs.find((p) => p.number === pr)
    await add(pr, labeled?.headRefName ?? '', labeled?.title ?? '')
  }
  return out
}

/** Decides one PreToolUse call, in this order: the settings guard (any tool, any repo, no
 *  GitHub call), the project policy (merges, pushes to the base branch: from the plugin store, no
 *  GitHub call), claims (GitHub, fails closed), and last ask-before-push (consumes an approval
 *  only when everything else let the command through). */
export async function evaluate(payload: HookPayload, deps: HookDeps): Promise<HookDecision> {
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : null
  // Settings files (Claude Code's, Orca's, the plugin store, the guard itself) are read-only to
  // agents, for every tool and every repo; decided from the tool call alone.
  const settingsDeny = settingsWriteDenial(
    payload.tool_name,
    payload.tool_input,
    deps.paths ? { paths: deps.paths, cwd, realpath: deps.realpath } : undefined
  )
  if (settingsDeny) return { decision: 'deny', reason: settingsDeny }
  const command = commandOf(payload)
  if (command === null) return { decision: 'allow', why: 'not a Bash command' }
  const writes = findWrites(command)
  if (writes.length === 0) return { decision: 'allow', why: 'no PR write' }

  let context: CommandContext
  const byPath = new Map<string, CommandContext | null>()
  const remotes = new Map<string, string | null>()
  try {
    context = (cwd ? await deps.gitContext(cwd) : null) ?? unknownAt(cwd)
    // Every `cd <dir>` / `git -C <dir>` path decide() will ask about, resolved the same way.
    for (const target of writes) {
      const path = target.cwd ? resolveCwd(target.cwd, context.path) : null
      if (path !== null && !byPath.has(path)) byPath.set(path, await deps.gitContext(path))
      if (target.remote && target.remote !== 'origin' && deps.remoteRepo) {
        const at = path ?? context.path
        const key = `${at ?? ''}\u0000${target.remote}`
        if (!remotes.has(key)) remotes.set(key, await deps.remoteRepo(at, target.remote))
      }
    }
  } catch (error) {
    return { decision: 'deny', reason: `Loomwright claim guard could not read git (${firstLine((error as Error).message)}); refusing this write.` }
  }
  const projects = deps.projects?.() ?? []
  const policyInput = {
    line: command,
    context,
    contextOfPath: (path: string) => byPath.get(path) ?? null,
    remoteRepo: (path: string | null, remote: string) => remotes.get(`${path ?? ''}\u0000${remote}`) ?? null,
    projects,
    sessionHolder: deps.holder
  }
  const policy = policyDenial(policyInput)
  if (policy) return { decision: 'deny', reason: policy.deny }

  // The claim protocol's own writes (posting or renewing a marker) are never refused by a claim.
  if (!command.includes(MARKER)) {
    const claimDeny = await claimDenial(deps, command, writes, context, byPath, projects)
    if (claimDeny) return claimDeny
  }

  for (const need of approvalsNeeded(policyInput)) {
    const used = deps.approvals ? consumeApproval(deps.approvals, { ...need, line: command }, deps.now()) : { ok: false as const, why: 'no approval folder is known' }
    if (!used.ok) return { decision: 'deny', reason: askBeforePushDenial(need.repo, need.branches, used.why) }
  }
  return { decision: 'allow', why: 'checked' }
}

/** Claims on the PRs the command writes to, read from GitHub for guarded owners' repos and set-up
 *  projects. A deny, or null to go on. Fails closed when the claims cannot be read. */
async function claimDenial(
  deps: HookDeps,
  command: string,
  writes: ReturnType<typeof findWrites>,
  context: CommandContext,
  byPath: Map<string, CommandContext | null>,
  projects: readonly ProjectPolicy[]
): Promise<HookDecision | null> {
  const inScope = (repo: string | null) =>
    ownedBy(deps.owners, repo) || (!!repo && projects.some((p) => p.repo.toLowerCase() === repo.toLowerCase()))
  const repoOf = (target: (typeof writes)[number]): string | null => {
    if (target.repo) return target.repo
    const at = target.cwd ? byPath.get(resolveCwd(target.cwd, context.path)) ?? null : context
    return at?.repo ?? null
  }
  // GitHub repo names are case-insensitive: one lookup per repo, under its first spelling.
  const repos = new Map<string, { name: string; prs: Set<number> }>()
  for (const target of writes) {
    if (target.tool === 'gh graphql') continue
    const repo = repoOf(target)
    if (!repo || !inScope(repo)) continue
    const key = repo.toLowerCase()
    if (!repos.has(key)) repos.set(key, { name: repo, prs: new Set() })
    if (target.pr !== null) repos.get(key)!.prs.add(target.pr)
  }
  // Nothing in scope: every write goes to another owner's repo, or to one that cannot be
  // resolved (not a checkout, no -R, no PR URL). Allowed without a GitHub call.
  if (repos.size === 0) return null
  try {
    const claims: IndexedClaim[] = []
    for (const { name, prs } of repos.values()) claims.push(...(await liveClaims(deps, name, prs)))
    const denied = decide({
      line: command,
      context,
      contextOfPath: (path) => byPath.get(path) ?? null,
      claims,
      localHolder: deps.holder ?? '',
      now: deps.now(),
      inScope
    })
    if (!denied) return null
    return {
      decision: 'deny',
      reason:
        `${denied.deny} If this session is the holder, set LOOMWRIGHT_CLAIM_HOLDER=${denied.claim.claim.holder} ` +
        'in its environment (or prefix the command with it).'
    }
  } catch (error) {
    return {
      decision: 'deny',
      reason:
        `Loomwright claim guard could not read PR claims (${firstLine((error as Error).message)}), so this PR ` +
        'write is refused: the guard fails closed. Retry once GitHub (`gh auth status`) is reachable; the owner ' +
        `can turn the guard off for a session with LOOMWRIGHT_CLAIM_GUARD=off. Label: ${CLAIM_LABEL}.`
    }
  }
}

function firstLine(text: string): string {
  return text.split('\n')[0].slice(0, 300)
}

/** The PreToolUse output Claude Code honours for a deny: `hookSpecificOutput.permissionDecision`.
 *  (`{"ok": false}` is the prompt-hook response shape and is ignored by command hooks.) */
export function denyOutput(reason: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason
    }
  })
}

// --- Cache -------------------------------------------------------------------------------------

export type CacheStore = {
  read(key: string): { at: number; value: unknown } | null
  write(key: string, entry: { at: number; value: unknown }): void
}

/** Reads through a short-lived cache: an entry younger than `ttlMs` is reused, anything else is
 *  fetched again. Fetch errors are never cached, so a failure is retried on the next call. */
export async function cached<T>(
  store: CacheStore,
  key: string,
  ttlMs: number,
  now: number,
  fetch: () => Promise<T>
): Promise<T> {
  if (ttlMs > 0) {
    const hit = store.read(key)
    if (hit && now - hit.at >= 0 && now - hit.at < ttlMs) return hit.value as T
  }
  const value = await fetch()
  if (ttlMs > 0) store.write(key, { at: now, value })
  return value
}
