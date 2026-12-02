// The plugin's worker: answers the panel's claim.* requests over GitHub (through `gh`), and guards
// Orca agents with the agent.tool.before and terminal.send hooks. Hooks must decide without an
// awaited call, so the worker keeps an in-memory index of live claims for the repos of this
// machine's workspaces, refreshed in the background (setting `refreshSeconds`) and right after
// every take / renew / release it makes. Orca keeps a worker that lists hooks running while the
// plugin is enabled, which is what keeps the index warm.
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, hostname, platform, tmpdir } from 'node:os'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'

type JsonObject = { [key: string]: JsonValue }
declare const process: { env: Record<string, string | undefined> }
import {
  checkClaim,
  CLAIM_LABEL,
  claimsFrom,
  isClaimKind,
  isLive,
  isValidHolder,
  releaseClaim,
  renewClaim,
  takeClaim,
  winner,
  type ClaimKind,
  type ClaimOptions,
  type GitHubClient
} from './claim'
import {
  branchExists,
  branchProtection,
  branchRules,
  ghClient,
  ghRunner,
  gitRunner,
  listLabeledPrs,
  prInfo,
  repoInfo,
  repoOfPath,
  type LabeledPr,
  type RepoInfo
} from './gh'
import { decide, findWrites, type CommandContext, type IndexedClaim } from './guard'
import { listBots, orcaCli } from './orca-cli'
import {
  botsServing,
  draftProblems,
  isRepo,
  nextSteps,
  parseProtection,
  reposNamed,
  settle,
  storageKey,
  STORAGE_PREFIX,
  type BotRow,
  type MergeMethod,
  type ProjectDraft,
  type ProjectSettings,
  type RepoProbe
} from './project'
import type { BotList, ClaimList, ClaimRow, ProjectList, ProjectSaveResult } from './protocol'
import { realRunsDeps, registerRuns, type RunsDeps } from './runs-worker'
import { approvalsDir, fsApprovalStore, writeApproval } from './approvals-fs'
import {
  APPROVAL_DEFAULT_MINUTES,
  approvalsNeeded,
  askBeforePushDenial,
  consumeApproval,
  newApproval,
  policyDenial,
  policyOf,
  type ApprovalStore,
  type ProjectPolicy,
  type PushApproval
} from './policy'
import {
  guardPaths,
  installedGuardDirs,
  settingsLineDenial,
  settingsWriteDenial,
  type GuardPaths
} from './settings-guard'
import { resolveStoreOnDisk, storeDirOrThrow } from './store-path'
import { TEMP_DIR_NAME } from './budget-migrate'
import { harnessBudgetDeps, isPluginHarness, nodeBudgetFs, PROBE_ARGS, probeFailureText, PROBE_TIMEOUT_MS, probeEnv, registerBudget, type BudgetDeps } from './budget-worker'
import { runBudget } from '../cli/src/budget-core'
import { nodeBudgetDeps } from '../cli/src/budget-fs'
import { listOpenPulls } from './work'
import { hostChildEnv, loginName } from './child-env'
import { registerWork, type WorkDeps } from './work-worker'
import { registerReceivers, type ReceiversDeps } from './receivers-worker'
import { parseItemList, parseItemShow, registerProposals, type ProposalsDeps } from './proposals-worker'
import { registerBilling, type BillingDeps } from './billing-worker'
import { callModels, keyPresentWith, nodeBillingFs, readUserSettings, runWith, testHelperWith } from './billing-node'

/** How often the worker reads the bots' items for phone-approval answers. */
const PROPOSALS_REFRESH_MS = 60_000

/** What the worker reaches outside Orca; tests pass a fake. */
export type Backend = {
  github: GitHubClient
  listLabeledPrs(repo: string): Promise<LabeledPr[]>
  prInfo(repo: string, pr: number): Promise<LabeledPr>
  repoOfPath(path: string): Promise<string | null>
  /** Project setup reads (GET only). */
  repoInfo(repo: string): Promise<RepoInfo | null>
  branchExists(repo: string, branch: string): Promise<boolean>
  branchProtection: (repo: string, branch: string) => ReturnType<typeof branchProtection>
  branchRules(repo: string, branch: string): Promise<unknown[]>
  /** `orca bot list --json`. */
  listBots(): Promise<BotRow[]>
}

export type WorkerDeps = {
  backend: (settings: { ghPath?: string }) => Backend
  now: () => number
  hostname: () => string
  /** Background refresh; tests turn it off and call the requests instead. */
  timers: boolean
  /** The folder the settings guard protects, as shown in the panel. */
  storeDir: () => string
  /** The Runs panel's `runs.status` (src/runs-worker.ts); absent: not registered. */
  runs?: RunsDeps
  /** The Work panel's `work.status` (src/work-worker.ts); absent: not registered. */
  work?: WorkDeps
  /** The daily usage budget: probe timer, settings mirror, `budget.status` (src/budget-worker.ts);
   *  absent: not registered. */
  budget?: BudgetDeps
  /** Billing source per bot: the sanctioned bot-home writer (src/billing-worker.ts, S13). Absent
   *  under `orca plugin check` (never the real bot homes or store) and in tests that do not ask. */
  billing?: BillingDeps
  /** The handoff receivers list and its mirror (src/receivers-worker.ts); absent: not registered. */
  receivers?: ReceiversDeps
  /** Phone approval: the item reads and the audit log (src/proposals-worker.ts); absent: not
   *  registered. */
  proposals?: ProposalsDeps
  /** What the settings guard protects (src/settings-guard.ts); absent: the patterns only. */
  guardPaths?: () => GuardPaths
  /** Push approvals (src/policy.ts): where they are consumed, and how the panel's button writes
   *  one. Absent: no approval can be found, so askBeforePush refuses every push. */
  approvals?: { store: () => ApprovalStore; write: (approval: PushApproval) => string }
  /** Random approval ids (tests pass a fixed one). */
  newId?: () => string
}

export function realBackend(settings: { ghPath?: string }): Backend {
  const run = ghRunner(settings.ghPath || undefined)
  const git = gitRunner()
  const cli = orcaCli()
  return {
    github: ghClient(run),
    listLabeledPrs: (repo) => listLabeledPrs(run, repo, CLAIM_LABEL),
    prInfo: (repo, pr) => prInfo(run, repo, pr),
    repoOfPath: (path) => repoOfPath(path, git),
    repoInfo: (repo) => repoInfo(run, repo),
    branchExists: (repo, branch) => branchExists(run, repo, branch),
    branchProtection: (repo, branch) => branchProtection(run, repo, branch),
    branchRules: (repo, branch) => branchRules(run, repo, branch),
    listBots: () => listBots(cli)
  }
}

type Workspace = { id: string; path: string; branch: string | null; name: string; repo: string | null }

const DEFAULT_LEASE_MINUTES = 30
const DEFAULT_REFRESH_SECONDS = 60
const MAX_WATCHED_REPOS = 20
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

function checkTarget(input: { repo: string; pr: number }): void {
  if (!REPO_RE.test(input.repo)) throw invalid(`repo must be owner/name, got ${input.repo}`)
  if (!Number.isInteger(input.pr) || input.pr <= 0) throw invalid(`pr must be a PR number, got ${input.pr}`)
}

export function shortBranch(branch: string | null): string | null {
  return branch ? branch.replace(/^refs\/heads\//, '') : null
}

function isLocal(workspace: { hostId: string | null; path: string }): boolean {
  if (workspace.hostId !== null && workspace.hostId !== 'local') return false
  return !/^(\\\\wsl\.localhost\\|\\\\wsl\$\\|\/\/wsl\.localhost\/)/i.test(workspace.path)
}

export function activateWith(orca: OrcaWorkerApi, deps: WorkerDeps): () => void {
  let holder = `orca-bot@${deps.hostname()}`.replace(/[^A-Za-z0-9._:@/+-]/g, '-').slice(0, 100)
  let leaseMinutes = DEFAULT_LEASE_MINUTES
  let refreshSeconds = DEFAULT_REFRESH_SECONDS
  let backend = deps.backend({})
  let workspaces: Workspace[] = []
  const terminalWorkspace = new Map<string, string>()
  const repoOfPathCache = new Map<string, string | null>()
  /** repo -> claimed PRs, live or expired, as last read. */
  const index = new Map<string, ClaimRow[]>()
  /** Repos looked at through the panel, guarded as well as the workspaces' own. */
  const extraRepos = new Set<string>()
  let refreshedAt: number | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  async function loadSettings(): Promise<void> {
    if (!orca.grantedCapabilities.includes('settings:own')) return
    try {
      const settings = await orca.settings.get()
      const configured = typeof settings.holderId === 'string' ? settings.holderId.trim() : ''
      if (configured && isValidHolder(configured)) holder = configured
      if (typeof settings.leaseMinutes === 'number' && settings.leaseMinutes > 0) {
        leaseMinutes = settings.leaseMinutes
      }
      if (typeof settings.refreshSeconds === 'number' && settings.refreshSeconds >= 15) {
        refreshSeconds = settings.refreshSeconds
      }
      backend = deps.backend({
        ghPath: typeof settings.ghPath === 'string' ? settings.ghPath : undefined
      })
    } catch (error) {
      orca.log(`settings unreadable, using defaults: ${(error as Error).message}`)
    }
  }

  const options = (): ClaimOptions => ({ github: backend.github, now: deps.now })

  // --- Index -----------------------------------------------------------------------------------

  async function readRepo(repo: string): Promise<ClaimRow[]> {
    const prs = await backend.listLabeledPrs(repo)
    const rows: ClaimRow[] = []
    for (const pr of prs) rows.push(...(await readPr(repo, pr)))
    index.set(repo, rows)
    return rows
  }

  async function readPr(repo: string, pr: LabeledPr): Promise<ClaimRow[]> {
    const claims = claimsFrom(await backend.github.listComments(repo, pr.number))
    const now = deps.now()
    const held = winner(claims, now) ?? claims[claims.length - 1]
    if (!held) return []
    return [
      {
        pr: pr.number,
        title: pr.title,
        branch: pr.headRefName,
        url: pr.url,
        holder: held.holder,
        kind: held.kind,
        leaseUntil: held.leaseUntil,
        live: isLive(held, now),
        mine: held.holder === holder
      }
    ]
  }

  /** After this worker changed a PR's claim: re-read just that PR into the index. */
  async function reindexPr(repo: string, pr: number): Promise<void> {
    try {
      const info = await backend.prInfo(repo, pr)
      const rows = (index.get(repo) ?? []).filter((row) => row.pr !== pr)
      rows.push(...(await readPr(repo, info)))
      index.set(repo, rows.sort((a, b) => a.pr - b.pr))
      extraRepos.add(repo)
    } catch (error) {
      orca.log(`reindex ${repo}#${pr} failed: ${(error as Error).message}`)
    }
    orca.panels.post('claim.changed', { repo })
  }

  async function refreshWorkspaces(): Promise<void> {
    if (!orca.host.has('workspace.list')) return
    try {
      const listed = await orca.host.call('workspace.list', {})
      const next: Workspace[] = []
      for (const row of listed.workspaces) {
        if (row.kind !== 'worktree' || !isLocal(row)) continue
        if (!repoOfPathCache.has(row.path)) {
          repoOfPathCache.set(row.path, await backend.repoOfPath(row.path))
        }
        next.push({
          id: row.id,
          path: row.path,
          // Orca reports `refs/heads/<name>`; claims index the PR's bare head ref name.
          branch: shortBranch(row.branch),
          name: row.name,
          repo: repoOfPathCache.get(row.path) ?? null
        })
      }
      workspaces = next
      if (orca.host.has('terminal.list')) {
        terminalWorkspace.clear()
        for (const workspace of next.slice(0, 50)) {
          try {
            const { terminals } = await orca.host.call('terminal.list', { workspaceId: workspace.id })
            for (const terminal of terminals) terminalWorkspace.set(terminal.id, workspace.id)
          } catch {
            // A workspace that went away between the two calls.
          }
        }
      }
    } catch (error) {
      orca.log(`workspace.list failed: ${(error as Error).message}`)
    }
  }

  function watchedRepos(): string[] {
    const repos = new Set<string>()
    for (const workspace of workspaces) if (workspace.repo) repos.add(workspace.repo)
    for (const repo of extraRepos) repos.add(repo)
    return [...repos].slice(0, MAX_WATCHED_REPOS)
  }

  let refreshing: Promise<void> | null = null
  function refreshAll(): Promise<void> {
    refreshing ??= (async () => {
      await refreshWorkspaces()
      for (const repo of watchedRepos()) {
        try {
          await readRepo(repo)
        } catch (error) {
          // Keep the last good rows: a GitHub hiccup must not drop a claim from the guard.
          orca.log(`claim refresh ${repo} failed: ${(error as Error).message}`)
        }
      }
      refreshedAt = deps.now()
    })().finally(() => {
      refreshing = null
    })
    return refreshing
  }

  // --- Guard -----------------------------------------------------------------------------------

  function liveClaims(): IndexedClaim[] {
    const out: IndexedClaim[] = []
    for (const [repo, rows] of index) {
      for (const row of rows) {
        out.push({
          repo,
          pr: row.pr,
          branch: row.branch,
          title: row.title,
          claim: {
            holder: row.holder,
            kind: row.kind,
            leaseUntil: row.leaseUntil,
            commentId: 0,
            createdAt: '',
            author: ''
          }
        })
      }
    }
    return out
  }

  /** The hook's `workspaceId` is Orca's worktree id, `<repoId>::<path>`, which is not the id
   *  `workspace.list` gives (seen in the real-Orca run); match it by id, then by its path. */
  function workspaceOfHookId(id: string | null): Workspace | undefined {
    if (!id) return undefined
    const path = id.includes('::') ? id.slice(id.indexOf('::') + 2) : null
    return workspaces.find((w) => w.id === id) ?? (path ? workspaces.find((w) => w.path === path) : undefined)
  }

  function contextOf(workspace: Workspace | undefined): CommandContext {
    return workspace
      ? { repo: workspace.repo, branch: workspace.branch, path: workspace.path }
      : { repo: null, branch: null, path: null }
  }

  function contextOfPath(path: string): CommandContext | null {
    const found = workspaces
      .filter((workspace) => path === workspace.path || path.startsWith(`${workspace.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0]
    return found ? contextOf(found) : null
  }

  /** Set-up projects' policy fields, kept in memory for the hooks (which cannot await storage). */
  let policies: ProjectPolicy[] = []
  async function refreshPolicies(): Promise<void> {
    if (!hasStorage()) return
    try {
      policies = (await readProjects()).map(policyOf).filter((p): p is ProjectPolicy => p !== null)
    } catch (error) {
      orca.log(`project policies unreadable: ${(error as Error).message}`)
    }
  }

  function settingsContext(cwd: string | null) {
    return deps.guardPaths ? { paths: deps.guardPaths(), cwd } : undefined
  }

  function guard(line: string, context: CommandContext): { deny: string } | undefined {
    // The project policy (merges, the base branch) first: it needs no claim index.
    const policyInput = { line, context, contextOfPath, projects: policies, sessionHolder: holder }
    const policy = policyDenial(policyInput)
    if (policy) {
      orca.log(`denied (${policy.rule}): ${policy.target.command}`)
      return { deny: policy.deny }
    }
    const decision = line.includes('<!-- loomwright-claim v1')
      ? null
      : decide({
          line,
          context,
          contextOfPath,
          claims: liveClaims(),
          localHolder: holder,
          now: deps.now()
        })
    if (decision) {
      orca.log(`denied: ${decision.target.command} (${decision.claim.repo}#${decision.claim.pr} held by ${decision.claim.claim.holder})`)
      return { deny: decision.deny }
    }
    // Ask-before-push last, so an approval is spent only on a push that would otherwise run.
    for (const need of approvalsNeeded(policyInput)) {
      let used: ReturnType<typeof consumeApproval>
      try {
        used = deps.approvals ? consumeApproval(deps.approvals.store(), { ...need, line }, deps.now()) : { ok: false, why: 'no approval folder is known' }
      } catch (error) {
        used = { ok: false, why: `approvals unreadable (${(error as Error).message})` }
      }
      if (!used.ok) {
        orca.log(`denied (ask-before-push): ${need.command}`)
        return { deny: askBeforePushDenial(need.repo, need.branches, used.why) }
      }
      orca.log(`push approved by the owner: ${need.command} (${used.used})`)
    }
    return undefined
  }

  const budget = deps.budget ? registerBudget(orca, deps.budget) : null
  const billing = deps.billing ? registerBilling(orca, deps.billing) : null

  orca.hooks.on('agent.tool.before', (event) => {
    const byId = workspaceOfHookId(event.workspaceId)
    const workspace =
      byId ?? workspaces.find((w) => w.id === terminalWorkspace.get(event.terminalId ?? ''))
    const settingsDeny = settingsWriteDenial(event.tool, event.input, settingsContext(workspace?.path ?? null))
    if (settingsDeny) {
      orca.log(`denied: ${event.tool} on a protected settings file`)
      return { deny: settingsDeny }
    }
    if (event.tool !== 'Bash') return undefined
    const input = event.input
    const command =
      input && typeof input === 'object' && !Array.isArray(input) ? input.command : undefined
    if (typeof command !== 'string') return undefined
    // The daily usage budget: an unattended terminal starting new work over the cap (docs/BUDGET.md).
    const budgetDeny = budget?.toolDenial(event.terminalId, command)
    if (budgetDeny) {
      orca.log('denied (budget): a work-starting command in an unattended terminal')
      return budgetDeny
    }
    if (findWrites(command).length > 0) {
      // Which id the hook carries, and whether workspace.list knows it: see docs/CLAIM.md.
      orca.log(
        `agent.tool.before write: workspaceId=${event.workspaceId ?? 'null'} terminalId=${event.terminalId ?? 'none'} ` +
          `matched=${byId ? 'workspaceId' : workspace ? 'terminal map' : 'none'} repo=${workspace?.repo ?? 'unknown'} ` +
          `branch=${workspace?.branch ?? 'unknown'}`
      )
    }
    return guard(command, contextOf(workspace))
  })

  orca.hooks.on('terminal.send', (event) => {
    const workspace = workspaces.find((w) => w.id === terminalWorkspace.get(event.terminalId))
    const settingsDeny = settingsLineDenial(event.text, settingsContext(workspace?.path ?? null))
    if (settingsDeny) {
      orca.log('denied: terminal text on a protected settings file')
      return { deny: settingsDeny }
    }
    return guard(event.text, contextOf(workspace))
  })

  for (const name of ['workspace.created', 'workspace.removed', 'workspace.changed'] as const) {
    orca.events.on(name, () => {
      void refreshAll()
    })
  }

  // --- Requests --------------------------------------------------------------------------------

  orca.panels.handle('claim.check', async (input) => {
    checkTarget(input)
    await loadSettings()
    return checkClaim(options(), input.repo, input.pr)
  })

  orca.panels.handle('claim.take', async (input) => {
    checkTarget(input)
    await loadSettings()
    const who = input.holder ?? holder
    const kind: ClaimKind = input.kind ?? 'orca-bot'
    if (!isValidHolder(who)) throw invalid(`invalid holder id: ${who}`)
    if (!isClaimKind(kind)) throw invalid(`invalid kind: ${String(kind)}`)
    const result = await takeClaim(options(), {
      repo: input.repo,
      pr: input.pr,
      holder: who,
      kind,
      leaseMs: (input.leaseMinutes ?? leaseMinutes) * 60_000
    })
    await reindexPr(input.repo, input.pr)
    return result
  })

  orca.panels.handle('claim.renew', async (input) => {
    checkTarget(input)
    await loadSettings()
    const who = input.holder ?? holder
    const result = await renewClaim(options(), {
      repo: input.repo,
      pr: input.pr,
      holder: who,
      leaseMs: (input.leaseMinutes ?? leaseMinutes) * 60_000
    })
    await reindexPr(input.repo, input.pr)
    return result
  })

  orca.panels.handle('claim.release', async (input) => {
    checkTarget(input)
    await loadSettings()
    const result = await releaseClaim(options(), {
      repo: input.repo,
      pr: input.pr,
      holder: input.holder ?? holder
    })
    await reindexPr(input.repo, input.pr)
    return result
  })

  orca.panels.handle('claim.context', async () => {
    await loadSettings()
    if (workspaces.length === 0) await refreshWorkspaces()
    let focused: Workspace | undefined
    if (orca.host.has('workspace.readContext')) {
      try {
        const context = await orca.host.call('workspace.readContext', {})
        if (context) {
          focused =
            workspaces.find((w) => w.id === context.workspaceId) ??
            workspaces.find(
              (w) => w.branch === shortBranch(context.branch) && w.name === context.displayName
            )
        }
      } catch (error) {
        orca.log(`workspace.readContext failed: ${(error as Error).message}`)
      }
    }
    return {
      repo: focused?.repo ?? null,
      branch: focused?.branch ?? null,
      holder,
      guard: {
        repos: watchedRepos(),
        claims: liveClaims().filter((entry) => isLive(entry.claim, deps.now())).length,
        refreshedAt
      }
    }
  })

  orca.panels.handle('claim.list', async (input): Promise<ClaimList> => {
    await loadSettings()
    let repo = input?.repo
    if (!repo) {
      if (workspaces.length === 0) await refreshWorkspaces()
      repo = workspaces.find((w) => w.repo)?.repo ?? ''
    }
    if (!REPO_RE.test(repo)) throw invalid(`repo must be owner/name, got ${repo || '(none)'}`)
    extraRepos.add(repo)
    try {
      const rows = await readRepo(repo)
      return { repo, holder, rows: rows.map((row) => ({ ...row, mine: row.holder === holder })), refreshedAt: deps.now() }
    } catch (error) {
      return { repo, holder, rows: [], refreshedAt: deps.now(), error: (error as Error).message }
    }
  })

  // --- Projects --------------------------------------------------------------------------------

  const hasStorage = () => orca.grantedCapabilities.includes('storage:own')

  async function readProjects(): Promise<ProjectSettings[]> {
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    const keys = (await orca.storage.keys()).filter((key) => key.startsWith(STORAGE_PREFIX)).sort()
    const out: ProjectSettings[] = []
    for (const key of keys) {
      const value = await orca.storage.get(key)
      if (value && typeof value === 'object' && !Array.isArray(value) && isRepo((value as { repo?: unknown }).repo)) {
        out.push(value as unknown as ProjectSettings)
      }
    }
    return out
  }

  /** Whether an Orca project (repo) on this machine has `repo` as its origin; null when Orca
   *  does not say. */
  async function orcaHasRepo(repo: string): Promise<boolean | null> {
    const key = repo.toLowerCase()
    if (workspaces.some((w) => w.repo?.toLowerCase() === key)) return true
    if (!orca.host.has('project.list')) return null
    try {
      const { projects } = await orca.host.call('project.list', {})
      for (const project of projects) {
        if (project.kind !== 'git' || !isLocal({ hostId: project.hostId, path: project.path })) continue
        if (!repoOfPathCache.has(project.path)) repoOfPathCache.set(project.path, await backend.repoOfPath(project.path))
        if (repoOfPathCache.get(project.path)?.toLowerCase() === key) return true
      }
      return false
    } catch (error) {
      orca.log(`project.list failed: ${(error as Error).message}`)
      return null
    }
  }

  async function readBots(): Promise<BotList> {
    try {
      const bots = await backend.listBots()
      return { bots: bots.map((bot) => ({ ...bot, serves: reposNamed(bot.specialty) })) }
    } catch (error) {
      orca.log(`orca bot list failed: ${(error as Error).message}`)
      return { bots: [], error: (error as Error).message }
    }
  }

  async function probe(repo: string, baseBranch: string | undefined): Promise<RepoProbe> {
    const base: RepoProbe = {
      repo,
      status: 'ok',
      defaultBranch: null,
      baseBranch: null,
      allowedMergeMethods: [],
      deleteBranchOnMerge: null,
      protection: null,
      inOrca: null,
      servingBots: []
    }
    let info: RepoInfo | null
    try {
      info = await backend.repoInfo(repo)
    } catch (error) {
      return { ...base, status: 'error', reason: `GitHub could not be read: ${(error as Error).message}` }
    }
    if (!info) {
      return { ...base, status: 'unknown-repo', reason: `${repo} was not found on GitHub (or this gh login cannot see it)` }
    }
    const branch = baseBranch?.trim() || info.defaultBranch
    const methods: MergeMethod[] = []
    if (info.allowSquash) methods.push('squash')
    if (info.allowMerge) methods.push('merge')
    if (info.allowRebase) methods.push('rebase')
    const known = {
      ...base,
      repo: info.fullName,
      defaultBranch: info.defaultBranch,
      baseBranch: branch,
      allowedMergeMethods: methods,
      deleteBranchOnMerge: info.deleteBranchOnMerge
    }
    try {
      if (!(await backend.branchExists(repo, branch))) {
        return { ...known, status: 'unknown-branch', reason: `${info.fullName} has no branch ${branch}` }
      }
      const classic = await backend.branchProtection(repo, branch)
      let rules: unknown[] = []
      try {
        rules = await backend.branchRules(repo, branch)
      } catch (error) {
        orca.log(`rules ${repo}@${branch} unreadable: ${(error as Error).message}`)
      }
      known.protection = parseProtection(classic, rules)
    } catch (error) {
      return { ...known, status: 'error', reason: `GitHub could not be read: ${(error as Error).message}` }
    }
    known.inOrca = await orcaHasRepo(info.fullName)
    const bots = await readBots()
    known.servingBots = botsServing(bots.bots, info.fullName)
    return known
  }

  function checkRepoInput(input: { repo?: unknown } | undefined): string {
    const repo = input?.repo
    if (!isRepo(repo)) throw invalid(`repo must be owner/name, got ${JSON.stringify(repo ?? null)}`)
    return repo
  }

  orca.panels.handle('project.list', async (): Promise<ProjectList> => {
    const projects = await readProjects()
    try {
      return { projects, storeDir: deps.storeDir() }
    } catch (error) {
      return { projects, storeDir: null, storeError: (error as Error).message }
    }
  })

  orca.panels.handle('project.get', async (input) => {
    const repo = checkRepoInput(input)
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    const value = await orca.storage.get(storageKey(repo))
    return { project: value && typeof value === 'object' && !Array.isArray(value) ? (value as unknown as ProjectSettings) : null }
  })

  orca.panels.handle('project.probe', async (input) => {
    const repo = checkRepoInput(input)
    if (input.baseBranch !== undefined && typeof input.baseBranch !== 'string') throw invalid('baseBranch must be a string')
    await loadSettings()
    return probe(repo, input.baseBranch)
  })

  orca.panels.handle('project.save', async (input): Promise<ProjectSaveResult> => {
    const problems = draftProblems(input)
    if (problems.length) throw invalid(problems.join('; '))
    return saveProject(input as ProjectDraft)
  })

  /** The one save path: the panel's Save, and an approved phone proposal (src/proposals-worker.ts).
   *  Reads GitHub (repo, base branch, merge methods, protection → effectiveRule) and writes
   *  nothing when that refuses. */
  async function saveProject(draft: ProjectDraft): Promise<ProjectSaveResult> {
    const problems = draftProblems(draft)
    if (problems.length) return { ok: false, reason: problems.join('; ') }
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    await loadSettings()
    const found = await probe(draft.repo, draft.baseBranch)
    const settled = settle({ ...draft, repo: found.repo }, found, deps.now())
    if (!settled.ok) return settled
    await orca.storage.set(storageKey(settled.project.repo), settled.project as unknown as JsonObject)
    await refreshPolicies()
    const bots = await readBots()
    orca.panels.post('project.changed', { repo: settled.project.repo })
    return { ...settled, next: nextSteps(settled.project, bots.error ? null : bots.bots.map((b) => b.name)) }
  }

  orca.panels.handle('project.remove', async (input) => {
    const repo = checkRepoInput(input)
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    const key = storageKey(repo)
    const existed = (await orca.storage.get(key)) !== null
    if (existed) await orca.storage.delete(key)
    await refreshPolicies()
    orca.panels.post('project.changed', { repo })
    return { removed: existed }
  })

  orca.panels.handle('project.approvePush', async (input) => {
    const repo = checkRepoInput(input)
    if (input.branch !== undefined && input.branch !== null && (typeof input.branch !== 'string' || !/^[A-Za-z0-9._/-]{1,200}$/.test(input.branch))) {
      throw invalid('branch must be a branch name, or left out for any branch')
    }
    if (input.minutes !== undefined && (!Number.isInteger(input.minutes) || input.minutes < 1)) throw invalid('minutes must be a whole number of minutes')
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    const stored = await orca.storage.get(storageKey(repo))
    const policy = policyOf(stored)
    if (!policy) return { ok: false as const, reason: `${repo} is not set up` }
    if (!deps.approvals) return { ok: false as const, reason: 'push approvals are not available in this worker' }
    const approval = newApproval(policy.repo, input.branch ?? null, deps.now(), input.minutes ?? APPROVAL_DEFAULT_MINUTES, (deps.newId ?? randomId)())
    const file = deps.approvals.write(approval)
    orca.log(`push approval written for ${policy.repo}${approval.branch ? `@${approval.branch}` : ''} until ${approval.expiresAt}`)
    return { ok: true as const, approval, file, askBeforePush: policy.askBeforePush }
  })

  orca.panels.handle('project.bots', () => readBots())

  if (deps.runs) registerRuns(orca, deps.runs)
  if (deps.work) registerWork(orca, deps.work)
  const receivers = deps.receivers ? registerReceivers(orca, deps.receivers) : null
  const proposals = deps.proposals
    ? registerProposals(orca, deps.proposals, {
        saveProject,
        setReceiver: async (bot, accepting) => {
          if (!receivers) throw new Error('handoff receivers are not available in this worker')
          await receivers.set(bot, accepting)
        }
      })
    : null

  // --- Start -----------------------------------------------------------------------------------

  void loadSettings().then(async () => {
    await refreshPolicies()
    if (!deps.timers) return
    void refreshAll()
    timer = setInterval(() => void refreshAll(), refreshSeconds * 1000)
  })

  return () => {
    if (timer) clearInterval(timer)
    timer = null
    budget?.stop()
    billing?.stop()
    proposals?.stop()
  }
}

let stop: (() => void) | null = null

function randomId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

/** The settings guard's paths on this machine: the store, Claude Code's and Orca's settings, and
 *  every checkout `~/.claude/settings.json` runs the claim guard from (re-read every 30 s). */
let pathsCache: { at: number; paths: GuardPaths } | null = null
function realGuardPaths(): GuardPaths {
  const now = Date.now()
  if (pathsCache && now - pathsCache.at < 30_000) return pathsCache.paths
  let settings = ''
  try {
    settings = readFileSync(`${homedir()}/.claude/settings.json`, 'utf8')
  } catch {
    settings = ''
  }
  const paths = guardPaths({
    platform: platform(),
    home: homedir(),
    appData: process.env.APPDATA,
    guardDirs: installedGuardDirs(settings),
    // Unresolvable store: every [<source>.]loomwright-orca folder is still protected by pattern.
    storeDir: (() => {
      const r = resolveStoreOnDisk(process.env)
      return r.ok ? r.dir : null
    })()
  })
  pathsCache = { at: now, paths }
  return paths
}

/** The plugin's store folder (src/store-path.ts); throws with the resolver's message when it is
 *  ambiguous or there is none, so a caller reports that instead of reading the wrong folder. */
function realStoreDir(): string {
  return storeDirOrThrow(resolveStoreOnDisk(process.env))
}

/** The Work panel's reads: gh (REST pulls list and comments), `orca bot list`, the handoff log. */
function realWorkDeps(): WorkDeps {
  const cli = orcaCli()
  return {
    github: (settings) => {
      const run = ghRunner(settings.ghPath)
      const client = ghClient(run)
      return { openPulls: (repo) => listOpenPulls(run, repo), listComments: (repo, pr) => client.listComments(repo, pr) }
    },
    listBots: () => listBots(cli),
    storeDir: realStoreDir,
    readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
    now: () => Date.now()
  }
}

/** Each bot home's `.claude/settings.local.json` env NAMES (S3: does it carry the marker?). The
 *  values are dropped as soon as the file is parsed; nothing here logs or returns them. */
function botEnvNames(botsDir: string): { name: string; envNames: string[] | null }[] {
  let homes: string[] = []
  try {
    homes = readdirSync(botsDir)
  } catch {
    return []
  }
  return homes
    .filter((name) => !name.startsWith('.') && existsSync(`${botsDir}/${name}/bot.json`))
    .map((name) => {
      try {
        const settings = JSON.parse(readFileSync(`${botsDir}/${name}/.claude/settings.local.json`, 'utf8')) as { env?: unknown }
        const env = settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? Object.keys(settings.env) : []
        return { name, envNames: env }
      } catch {
        return { name, envNames: existsSync(`${botsDir}/${name}/.claude/settings.local.json`) ? null : [] }
      }
    })
}

/** The budget's files (atomic writes, an O_EXCL lock) and its probe: one minimal `claude -p`. */
function realBudgetDeps(): BudgetDeps {
  const home = homedir()
  const pathDirs = [...(process.env.PATH ?? '').split(':').filter(Boolean), `${home}/.local/bin`, `${home}/.claude/local`, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  const claude = () => pathDirs.map((dir) => `${dir}/claude`).find((path) => existsSync(path)) ?? 'claude'
  return {
    storeDir: realStoreDir,
    now: () => Date.now(),
    timers: true,
    fs: nodeBudgetFs(),
    tempDir: `${home}/${TEMP_DIR_NAME}`,
    bots: () => botEnvNames(`${home}/.orca/bots`),
    userSettingsText: () => {
      try {
        return readFileSync(`${home}/.claude/settings.json`, 'utf8')
      } catch {
        return null
      }
    },
    recordWorker: (sessionId) => {
      const r = runBudget(['record', '--kind', 'worker', '--session', sessionId, '--ok', 'true'], nodeBudgetDeps(process.env))
      return { ok: r.exit === 0, note: r.exit === 0 ? String(r.stdout?.file ?? '') : r.stderr.trim().split('\n')[0] }
    },
    runProbe: () =>
      new Promise((resolve, reject) => {
        const child = execFile(claude(), PROBE_ARGS, { cwd: tmpdir(), timeout: PROBE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: probeEnv(process.env, pathDirs, loginName()) }, (error, stdout, stderr) => {
          // Exit status aside, the stream may still carry the rate_limit_event: parse what came.
          if (error && !stdout.includes('rate_limit_event')) reject(new Error(probeFailureText(error, stdout, stderr)))
          else resolve(stdout)
        }) as { stdin?: { end(): void } | null }
        // No input: an open stdin makes `claude -p` wait for it before it starts (seen: 3 s+).
        child.stdin?.end()
      })
  }
}

/** The billing writer's real reaches: the bot homes, the Keychain item's existence, the helper
 *  test (src/billing-node.ts). The children get the host's child env (USER set, IPC vars dropped). */
function realBillingDeps(): BillingDeps {
  const home = homedir()
  const run = runWith(hostChildEnv())
  return {
    botsDir: `${home}/.orca/bots`,
    storeDir: realStoreDir,
    fs: nodeBillingFs(),
    keyPresent: (k) => keyPresentWith(run, k),
    testHelper: (k) => testHelperWith(run, callModels, k),
    now: () => Date.now(),
    timers: true,
    hostEnvNames: Object.keys(process.env),
    userSettingsText: () => readUserSettings(home),
    projectsDir: `${home}/.claude/projects`
  }
}

function harnessStoreDir(): string {
  throw new Error('orca plugin check: the worker runs on a mock host, so no store is written')
}

/** Phone approval's reads: `orca bot list`, `orca bot item list|show --json` (read-only), and the
 *  audit log appended in the store. */
function realProposalsDeps(): ProposalsDeps {
  const cli = orcaCli()
  return {
    listBots: async () => (await listBots(cli)).map((b) => b.name),
    listItems: async (bot, opts) =>
      parseItemList(await cli(['bot', 'item', 'list', '--bot', bot, '--all', '--limit', String(opts.limit), ...(opts.cursor ? ['--cursor', opts.cursor] : []), '--json'])),
    showItem: async (n) => parseItemShow(await cli(['bot', 'item', 'show', String(n), '--json'])),
    storeDir: realStoreDir,
    appendText: (path, text) => writeFileSync(path, text, { flag: 'a', mode: 0o600 }),
    readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
    now: () => Date.now(),
    timers: true,
    refreshMs: PROPOSALS_REFRESH_MS
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  stop = activateWith(orca, {
    backend: realBackend,
    now: () => Date.now(),
    hostname: () => hostname().replace(/\.local$/, ''),
    timers: true,
    runs: realRunsDeps({ execFile, env: hostChildEnv, readdir: readdirSync, exists: existsSync, home: homedir(), repoOfPath: (path) => repoOfPath(path, gitRunner()) }),
    work: realWorkDeps(),
    // Never the real store under `orca plugin check` (src/budget-worker.ts isPluginHarness).
    budget: isPluginHarness(process.env) ? harnessBudgetDeps() : realBudgetDeps(),
    // Never under `orca plugin check`: it would write the real bot homes and store.
    billing: isPluginHarness(process.env) ? undefined : realBillingDeps(),
    receivers: {
      // Never the real store under `orca plugin check`: the mirror is then not written.
      storeDir: isPluginHarness(process.env)
        ? () => {
            throw new Error('orca plugin check: the worker runs on a mock host, so no store is written')
          }
        : realStoreDir,
      writeAtomic: (path, text) => nodeBudgetFs().writeAtomic(path, text),
      now: () => Date.now()
    },
    // Under `orca plugin check` the worker runs on a mock host: no item reads (they would read the
    // owner's real items) and no store.
    proposals: isPluginHarness(process.env) ? { ...realProposalsDeps(), timers: false, listBots: async () => [], storeDir: harnessStoreDir } : realProposalsDeps(),
    storeDir: realStoreDir,
    guardPaths: realGuardPaths,
    approvals: {
      store: () => fsApprovalStore(approvalsDir(realStoreDir())),
      write: (approval) => writeApproval(approvalsDir(realStoreDir()), approval)
    }
  })
}

export function deactivate(): void {
  stop?.()
  stop = null
}
