// The plugin's worker: answers the panel's claim.* requests over GitHub (through `gh`), and guards
// Orca agents with the agent.tool.before and terminal.send hooks. Hooks must decide without an
// awaited call, so the worker keeps an in-memory index of live claims for the repos of this
// machine's workspaces, refreshed in the background (setting `refreshSeconds`) and right after
// every take / renew / release it makes. Orca keeps a worker that lists hooks running while the
// plugin is enabled, which is what keeps the index warm.
import { hostname } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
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
  ghClient,
  ghRunner,
  gitRunner,
  listLabeledPrs,
  prInfo,
  repoOfPath,
  type LabeledPr
} from './gh'
import { decide, findWrites, type CommandContext, type IndexedClaim } from './guard'
import type { ClaimList, ClaimRow } from './protocol'

/** What the worker reaches outside Orca; tests pass a fake. */
export type Backend = {
  github: GitHubClient
  listLabeledPrs(repo: string): Promise<LabeledPr[]>
  prInfo(repo: string, pr: number): Promise<LabeledPr>
  repoOfPath(path: string): Promise<string | null>
}

export type WorkerDeps = {
  backend: (settings: { ghPath?: string }) => Backend
  now: () => number
  hostname: () => string
  /** Background refresh; tests turn it off and call the requests instead. */
  timers: boolean
}

export function realBackend(settings: { ghPath?: string }): Backend {
  const run = ghRunner(settings.ghPath || undefined)
  const git = gitRunner()
  return {
    github: ghClient(run),
    listLabeledPrs: (repo) => listLabeledPrs(run, repo, CLAIM_LABEL),
    prInfo: (repo, pr) => prInfo(run, repo, pr),
    repoOfPath: (path) => repoOfPath(path, git)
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

  function guard(line: string, context: CommandContext): { deny: string } | undefined {
    const decision = decide({
      line,
      context,
      contextOfPath,
      claims: liveClaims(),
      localHolder: holder,
      now: deps.now()
    })
    if (!decision) return undefined
    orca.log(`denied: ${decision.target.command} (${decision.claim.repo}#${decision.claim.pr} held by ${decision.claim.claim.holder})`)
    return { deny: decision.deny }
  }

  orca.hooks.on('agent.tool.before', (event) => {
    if (event.tool !== 'Bash') return undefined
    const input = event.input
    const command =
      input && typeof input === 'object' && !Array.isArray(input) ? input.command : undefined
    if (typeof command !== 'string') return undefined
    const byId = workspaceOfHookId(event.workspaceId)
    const workspace =
      byId ?? workspaces.find((w) => w.id === terminalWorkspace.get(event.terminalId ?? ''))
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

  // --- Start -----------------------------------------------------------------------------------

  void loadSettings().then(() => {
    if (!deps.timers) return
    void refreshAll()
    timer = setInterval(() => void refreshAll(), refreshSeconds * 1000)
  })

  return () => {
    if (timer) clearInterval(timer)
    timer = null
  }
}

let stop: (() => void) | null = null

export default function activate(orca: OrcaWorkerApi): void {
  stop = activateWith(orca, {
    backend: realBackend,
    now: () => Date.now(),
    hostname: () => hostname().replace(/\.local$/, ''),
    timers: true
  })
}

export function deactivate(): void {
  stop?.()
  stop = null
}
