// The project policy half of the guard (docs/GUARD.md): for every repo set up in the Projects
// panel, who may merge its PRs, that nobody pushes straight to its base branch, and (opt-in) that
// every push waits for the owner's one-shot approval. Pure and synchronous like src/guard.ts:
// the Orca worker's hooks and the Claude Code PreToolUse hook (hooks/claim-guard) both call it,
// each handing it the project settings and a way to look up a cwd's repo.
//
// Which commands merge or push is src/guard.ts's `findWrites`; claims on PRs are `decide` there.
// This file adds the rules that come from the project settings, not from a claim.
import { findWrites, resolveCwd, type CommandContext, type WriteTarget } from './guard'

/** The shared merge bot's holder id (docs/HANDOFF.md). Always allowed to merge. */
export const PR_MERGE_HOLDER = 'pr-merge'

/** What the guard needs from one set-up project (src/project.ts `ProjectSettings`). */
export type ProjectPolicy = {
  repo: string
  baseBranch: string
  /** Holders besides `pr-merge` that may merge. */
  mergers: string[]
  askBeforePush: boolean
  /** A Loomwright project: Loomwright's trusted auto-merge merges first, so its holders
   *  (`loomwright@<host>[/<run_id>]`) may merge too. */
  loomwright: boolean
}

/** A holder id, or a prefix pattern ending in `*` (`loomwright@*`). */
const MERGER_RE = /^[A-Za-z0-9._:@/+-]{1,100}\*?$/
/** What a Loomwright project allows besides its listed mergers: Loomwright's claim holders. */
export const LOOMWRIGHT_MERGERS = 'loomwright@*'

/** The policy fields of one stored project, with defaults for settings saved before they existed
 *  (no mergers: pr-merge only; askBeforePush off). Null when the entry is not a project. */
export function policyOf(value: unknown): ProjectPolicy | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const p = value as Record<string, unknown>
  if (typeof p.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(p.repo)) return null
  if (typeof p.baseBranch !== 'string' || !p.baseBranch) return null
  const mergers = Array.isArray(p.mergers) ? p.mergers.filter((m): m is string => typeof m === 'string' && MERGER_RE.test(m)) : []
  return { repo: p.repo, baseBranch: p.baseBranch, mergers, askBeforePush: p.askBeforePush === true, loomwright: p.loomwright === true }
}

/** Every project in the plugin store's JSON (`storage.json`, keys `project:<owner>/<repo>`). */
export function policiesFromStore(store: unknown): ProjectPolicy[] {
  if (!store || typeof store !== 'object' || Array.isArray(store)) return []
  const out: ProjectPolicy[] = []
  for (const [key, value] of Object.entries(store as Record<string, unknown>)) {
    if (!key.startsWith('project:')) continue
    const policy = policyOf(value)
    if (policy) out.push(policy)
  }
  return out
}

/** Who may merge: pr-merge, the listed mergers, and on a Loomwright project `loomwright@*`. */
export function allowedMergers(policy: Pick<ProjectPolicy, 'mergers' | 'loomwright'>): string[] {
  const out = [PR_MERGE_HOLDER]
  for (const m of [...(policy.loomwright ? [LOOMWRIGHT_MERGERS] : []), ...policy.mergers]) if (!out.includes(m)) out.push(m)
  return out
}

/** Whether `holder` matches a merger entry: exact, or a prefix pattern ending in `*`. */
export function mergerMatches(entry: string, holder: string): boolean {
  return entry.endsWith('*') ? holder.startsWith(entry.slice(0, -1)) && holder.length > entry.length - 1 : entry === holder
}

export function mayMerge(policy: Pick<ProjectPolicy, 'mergers' | 'loomwright'>, holder: string | null): boolean {
  return !!holder && allowedMergers(policy).some((m) => mergerMatches(m, holder))
}

export type PolicyInput = {
  line: string
  context: CommandContext
  /** Resolves `cd <dir>` / `git -C <dir>` to its checkout, as in src/guard.ts. */
  contextOfPath: (path: string) => CommandContext | null
  /** The repo a named git remote points at, for `git push <remote>` other than origin. Absent or
   *  null: the checkout's origin repo is used. */
  remoteRepo?: (path: string | null, remote: string) => string | null
  projects: readonly ProjectPolicy[]
  /** Who the session is, from where the agent cannot change it: the Claude Code hook's
   *  LOOMWRIGHT_CLAIM_HOLDER environment, the Orca worker's holder id. Null when unset; then a
   *  `LOOMWRIGHT_CLAIM_HOLDER=` command prefix is taken as the identity (a declaration). */
  sessionHolder: string | null
}

export type PolicyRule = 'merge' | 'base-push' | 'ask-before-push'
export type PolicyDecision = { deny: string; rule: PolicyRule; target: WriteTarget; repo: string | null }

/** One write with its repo, branch and project worked out. */
export type ResolvedWrite = {
  target: WriteTarget
  repo: string | null
  /** The branch a push writes (null for a merge, `--all`, or a default-branch API write). */
  branch: string | null
  project: ProjectPolicy | null
}

function projectOf(projects: readonly ProjectPolicy[], repo: string | null): ProjectPolicy | null {
  if (!repo) return null
  const key = repo.toLowerCase()
  return projects.find((p) => p.repo.toLowerCase() === key) ?? null
}

export function resolveWrites(input: PolicyInput): ResolvedWrite[] {
  return findWrites(input.line).map((target) => {
    const at = target.cwd ? input.contextOfPath(resolveCwd(target.cwd, input.context.path)) : input.context
    let repo = target.repo
    if (!repo && target.remote && target.remote !== 'origin' && input.remoteRepo) {
      repo = input.remoteRepo(target.cwd ? resolveCwd(target.cwd, input.context.path) : input.context.path, target.remote)
    }
    // A GraphQL merge names no repo: the cwd's repo is only a guess, so it is not used.
    if (!repo && target.tool !== 'gh graphql') repo = at?.repo ?? null
    const branch = target.push ? (target.branch ?? (target.tool === 'git push' && !target.push.all ? at?.branch ?? null : null)) : null
    return { target, repo, branch, project: projectOf(input.projects, repo) }
  })
}

const HANDOFF =
  'Hand the PR to pr-merge instead (handoff-step.js, docs/HANDOFF.md in loomwright-orca); ' +
  "the owner can add a holder to the project's mergers in the Projects panel."

/** The first write the project settings refuse (merge by someone not allowed, a push to the
 *  base branch), or null. Ask-before-push is `approvalsNeeded`, checked last. */
export function policyDenial(input: PolicyInput): PolicyDecision | null {
  for (const write of resolveWrites(input)) {
    const { target, repo, project } = write
    if (target.merge) {
      // A merge whose repo is unknown (a GraphQL mutation, no checkout) could be any set-up
      // project's: with any project set up, it is held to the strictest rule.
      const rules = project ? [project] : repo === null ? [...input.projects] : []
      if (rules.length > 0) {
        const identity = input.sessionHolder ?? target.declaredHolder
        const refused = rules.find((p) => !mayMerge(p, identity))
        if (refused) {
          const where = project ? project.repo : `an unknown repo (could be ${refused.repo}, set up in the Projects panel)`
          return {
            rule: 'merge',
            target,
            repo,
            deny:
              `Loomwright guard: merging in ${where} is only for ${allowedMergers(refused).join(', ')}` +
              `${identity ? `, and this session is ${identity}` : ', and this session names no holder (LOOMWRIGHT_CLAIM_HOLDER)'}` +
              `, so \`${target.command}\` is refused. ${HANDOFF}`
          }
        }
      }
    }
    if (target.push && project) {
      const base = project.baseBranch
      const push = target.push
      const onBase = push.all || push.defaultBranch || write.branch === base
      if (onBase) {
        const how = push.all
          ? '`--all` / `--mirror` pushes every branch, the base among them'
          : push.defaultBranch
            ? 'a commit with no `branch` lands on the default branch'
            : push.delete
              ? `it deletes ${base}`
              : push.force
                ? `it force-pushes ${base}`
                : `it pushes straight to ${base}`
        return {
          rule: 'base-push',
          target,
          repo,
          deny:
            `Loomwright guard: ${project.repo}'s base branch is ${base}, and no agent pushes to it (${how}), ` +
            `so \`${target.command}\` is refused. Push a feature branch and open a PR; pr-merge merges it.`
        }
      }
    }
  }
  return null
}

/** The pushes that need an owner approval (projects with `askBeforePush`), one entry per repo
 *  with every branch the command pushes there. */
export function approvalsNeeded(input: PolicyInput): { repo: string; branches: (string | null)[]; command: string }[] {
  const out = new Map<string, { repo: string; branches: (string | null)[]; command: string }>()
  for (const write of resolveWrites(input)) {
    if (!write.target.push || !write.project?.askBeforePush) continue
    const key = write.project.repo.toLowerCase()
    const entry = out.get(key) ?? { repo: write.project.repo, branches: [], command: write.target.command }
    entry.branches.push(write.branch)
    out.set(key, entry)
  }
  return [...out.values()]
}

export function askBeforePushDenial(repo: string, branches: readonly (string | null)[], why: string): string {
  const named = branches.filter((b): b is string => !!b)
  return (
    `Loomwright guard: ${repo} asks before every push (askBeforePush), and ${why}, so this push` +
    `${named.length ? ` to ${[...new Set(named)].join(', ')}` : ''} is refused. Ask the owner to approve it: ` +
    `Projects panel → ${repo} → "Approve one push" (docs/GUARD.md in loomwright-orca), then retry the same command.`
  )
}

// --- Push approvals ------------------------------------------------------------------------------
//
// An approval is one JSON file the owner creates through the Projects panel, in
// `<plugin store>/push-approvals/`. Agents cannot create one: that folder is inside the plugin's
// settings store, which the settings guard refuses agent writes to. A push consumes it by renaming
// it to `<file>.used-<hash of the command>.<ms>`, which is atomic, so one approval lets one push
// through. The identical command (same text) is let through again for `REUSE_MS` after, because
// in an Orca terminal both the Orca plugin hook and the Claude Code hook see the same call and
// must not need two approvals between them.

export const APPROVALS_DIR = 'push-approvals'
export const APPROVAL_DEFAULT_MINUTES = 30
export const APPROVAL_MAX_MINUTES = 24 * 60
export const REUSE_MS = 2 * 60_000

export type PushApproval = {
  v: 1
  repo: string
  /** The branch it allows a push to; null: any branch but the base (the base is never pushed). */
  branch: string | null
  createdAt: string
  expiresAt: string
  id: string
}

export function newApproval(repo: string, branch: string | null, now: number, minutes: number, id: string): PushApproval {
  const m = Math.min(Math.max(1, Math.round(minutes)), APPROVAL_MAX_MINUTES)
  return { v: 1, repo, branch, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + m * 60_000).toISOString(), id }
}

/** `<owner>__<repo>.` (lower-cased): every approval file for a repo starts with it. */
export function approvalPrefix(repo: string): string {
  return `${repo.toLowerCase().replace('/', '__')}.`
}

export function approvalFileName(approval: PushApproval): string {
  return `${approvalPrefix(approval.repo)}${approval.id}.json`
}

export function parseApproval(text: string): PushApproval | null {
  try {
    const a = JSON.parse(text) as Record<string, unknown>
    if (a.v !== 1 || typeof a.repo !== 'string' || typeof a.expiresAt !== 'string' || typeof a.id !== 'string') return null
    if (a.branch !== null && typeof a.branch !== 'string') return null
    if (!Number.isFinite(Date.parse(a.expiresAt))) return null
    return a as unknown as PushApproval
  } catch {
    return null
  }
}

/** Whether `approval` covers a push of `branches` to `repo` at `now`. */
export function approvalCovers(approval: PushApproval, repo: string, branches: readonly (string | null)[], now: number): boolean {
  if (approval.repo.toLowerCase() !== repo.toLowerCase()) return false
  if (Date.parse(approval.expiresAt) <= now) return false
  return approval.branch === null || branches.every((b) => b === approval.branch)
}

/** A short, stable hash of a command (FNV-1a, 2 × 32 bits) for the `.used-<hash>` name. */
export function commandHash(text: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ text.length
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c ^ (i & 0xff), 0x01000193) >>> 0
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

/** What consuming an approval needs from the file system (src/approvals-fs.ts wires node:fs). */
export type ApprovalStore = {
  list(): string[]
  read(name: string): string | null
  /** Atomic rename within the folder; false when the source is gone (someone else took it). */
  rename(from: string, to: string): boolean
  remove(name: string): void
}

/** Consumes one approval covering this push, or says why there is none. The identical command
 *  within REUSE_MS of a consumed approval is let through without another. */
export function consumeApproval(
  store: ApprovalStore,
  need: { repo: string; branches: readonly (string | null)[]; line: string },
  now: number
): { ok: true; used: string } | { ok: false; why: string } {
  let names: string[]
  try {
    names = store.list()
  } catch {
    return { ok: false, why: 'no approval folder could be read' }
  }
  const prefix = approvalPrefix(need.repo)
  const hash = commandHash(need.line)
  // `<approval>.used-<hash>.<ms>`: which command used it, and when.
  for (const name of names) {
    const used = /\.used-([0-9a-f]{16})\.(\d+)$/.exec(name)
    if (!name.startsWith(prefix) || !used) continue
    if (now - Number(used[2]) > REUSE_MS) {
      store.remove(name)
      continue
    }
    if (used[1] === hash) return { ok: true, used: name }
  }
  const candidates = names.filter((n) => n.startsWith(prefix) && n.endsWith('.json')).sort()
  let expired = 0
  let other = 0
  for (const name of candidates) {
    const text = store.read(name)
    const approval = text === null ? null : parseApproval(text)
    if (!approval) continue
    if (Date.parse(approval.expiresAt) <= now) {
      expired += 1
      store.remove(name)
      continue
    }
    if (!approvalCovers(approval, need.repo, need.branches, now)) {
      other += 1
      continue
    }
    const used = `${name}.used-${hash}.${now}`
    if (store.rename(name, used)) return { ok: true, used }
  }
  const why =
    other > 0
      ? `the owner's approvals are for another branch (${other})`
      : expired > 0
        ? 'the owner approval expired'
        : 'there is no owner approval for it'
  return { ok: false, why }
}
