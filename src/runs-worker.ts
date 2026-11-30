// The worker side of the Runs panel: `runs.status`. Read-only. For each Loomwright project on this
// machine it runs Loomwright's own commands in the project's checkout and returns their output:
//
//   bash <lw>/scripts/automate-lanes.sh lane-status --json     (cwd: the checkout)
//   bash <lw>/scripts/status-line.sh --root <checkout>
//
// lane-status with no run file reads the checkout's newest lane table, which is Loomwright's own
// choice of "the" run; without the `--keep-awake` / `--refresh-readiness` flags it writes nothing.
// A Loomwright project is an Orca git project whose checkout has `.supervisor/`, or a project set
// up with `loomwright: true` (docs/PROJECTS.md). Nothing here starts, stops or edits a run.
//
// Refresh: there is no Loomwright lifecycle event to listen to. The Orca adapter
// (scripts/adapters/orca/orca-mirror.sh) has no caller in Loomwright 18.1.2 and calls
// `orca --workspace-status <s>`, which is not an Orca CLI form, so the panel polls (docs/RUNS.md).
import type { OrcaWorkerApi } from 'orca/worker'
import { findLoomwright, parseLaneStatus, type LoomwrightInstall } from './loomwright'
import { isRepo, STORAGE_PREFIX } from './project'
import type { ProjectRuns, RunsStatus } from './runs-protocol'

export type RunsDeps = {
  /** Runs `bash <script> <args>` in `cwd`; resolves stdout, rejects on a non-zero exit or timeout. */
  runScript(script: string, args: string[], cwd: string): Promise<string>
  findLoomwright(): LoomwrightInstall | null
  /** Where findLoomwright looks, for the "not installed" message. */
  searchedAt: string
  exists(path: string): boolean
  repoOfPath(path: string): Promise<string | null>
  now(): number
}

const CACHE_MS = 10_000
const MAX_PROJECTS = 12
const DEFAULT_REFRESH_SECONDS = 60
const MIN_REFRESH_SECONDS = 30

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim().slice(0, 300)
}

export function registerRuns(orca: OrcaWorkerApi, deps: RunsDeps): void {
  let cached: RunsStatus | null = null
  let inFlight: Promise<RunsStatus> | null = null
  const repoOf = new Map<string, string | null>()

  async function refreshSeconds(): Promise<number> {
    if (!orca.grantedCapabilities.includes('settings:own')) return DEFAULT_REFRESH_SECONDS
    try {
      const value = (await orca.settings.get()).statusRefreshSeconds
      return typeof value === 'number' && value >= MIN_REFRESH_SECONDS ? value : DEFAULT_REFRESH_SECONDS
    } catch {
      return DEFAULT_REFRESH_SECONDS
    }
  }

  /** `owner/name` of every project set up with `loomwright: true`. */
  async function loomwrightRepos(): Promise<Set<string>> {
    const out = new Set<string>()
    if (!orca.grantedCapabilities.includes('storage:own')) return out
    try {
      for (const key of await orca.storage.keys()) {
        if (!key.startsWith(STORAGE_PREFIX)) continue
        const value = await orca.storage.get(key)
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue
        const { repo, loomwright } = value as { repo?: unknown; loomwright?: unknown }
        if (loomwright === true && isRepo(repo)) out.add(repo.toLowerCase())
      }
    } catch (error) {
      orca.log(`runs: project settings unreadable: ${errorText(error)}`)
    }
    return out
  }

  async function checkouts(): Promise<{ path: string; repo: string | null }[]> {
    if (!orca.host.has('project.list')) return []
    try {
      const { projects } = await orca.host.call('project.list', {})
      const out: { path: string; repo: string | null }[] = []
      for (const p of projects) {
        if (p.kind !== 'git' || (p.hostId !== null && p.hostId !== 'local')) continue
        if (!repoOf.has(p.path)) repoOf.set(p.path, await deps.repoOfPath(p.path))
        out.push({ path: p.path, repo: repoOf.get(p.path) ?? null })
      }
      return out
    } catch (error) {
      orca.log(`runs: project.list failed: ${errorText(error)}`)
      return []
    }
  }

  async function readProject(lw: LoomwrightInstall, path: string): Promise<Pick<ProjectRuns, 'lanes' | 'laneError' | 'statusLine' | 'statusError'>> {
    const out: Pick<ProjectRuns, 'lanes' | 'laneError' | 'statusLine' | 'statusError'> = { lanes: null, statusLine: null }
    try {
      const stdout = await deps.runScript(`${lw.dir}/scripts/automate-lanes.sh`, ['lane-status', '--json'], path)
      out.lanes = parseLaneStatus(stdout)
      if (!out.lanes) out.laneError = `lane-status --json printed no status document: ${stdout.trim().slice(0, 200) || '(nothing)'}`
    } catch (error) {
      out.laneError = errorText(error)
    }
    try {
      const line = (await deps.runScript(`${lw.dir}/scripts/status-line.sh`, ['--root', path], path)).trim().split('\n')[0]
      out.statusLine = line || null
    } catch (error) {
      out.statusError = errorText(error)
    }
    return out
  }

  async function collect(): Promise<RunsStatus> {
    const lw = deps.findLoomwright()
    const seconds = await refreshSeconds()
    if (!lw) {
      return {
        loomwright: null,
        reason: `Loomwright is not installed: no ${deps.searchedAt}/<version>/scripts/automate-lanes.sh. Install the loomwright plugin from the atelier marketplace in Claude Code; this panel never installs it.`,
        projects: [],
        refreshedAt: deps.now(),
        refreshSeconds: seconds
      }
    }
    const flagged = await loomwrightRepos()
    const seen = new Set<string>()
    const projects: ProjectRuns[] = []
    for (const c of await checkouts()) {
      const hasDir = deps.exists(`${c.path}/.supervisor`)
      const isSet = c.repo !== null && flagged.has(c.repo.toLowerCase())
      if (!hasDir && !isSet) continue
      if (c.repo) seen.add(c.repo.toLowerCase())
      if (projects.length >= MAX_PROJECTS) break
      projects.push({ repo: c.repo, path: c.path, source: hasDir && isSet ? 'both' : hasDir ? 'supervisor-dir' : 'setting', ...(await readProject(lw, c.path)) })
    }
    for (const repo of flagged) {
      if (seen.has(repo)) continue
      projects.push({ repo, path: null, source: 'setting', lanes: null, statusLine: null, laneError: 'Orca has no checkout of this repo on this machine' })
    }
    return { loomwright: lw, projects, refreshedAt: deps.now(), refreshSeconds: seconds }
  }

  orca.panels.handle('runs.status', async (input) => {
    if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
      throw Object.assign(new Error('runs.status takes { force?: boolean }'), { code: 'invalid_params' })
    }
    const force = input?.force === true
    if (!force && cached && deps.now() - cached.refreshedAt < CACHE_MS) return cached
    inFlight ??= collect()
      .then((result) => {
        cached = result
        return result
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  })
}

/** The real deps: `/bin/bash` (or bash on PATH), Loomwright under the home directory. */
export function realRunsDeps(io: {
  execFile: (file: string, args: readonly string[], options: { cwd?: string; timeout?: number; maxBuffer?: number; env?: Record<string, string | undefined> }, cb: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void) => unknown
  /** The child env (src/child-env.ts hostChildEnv); omitted: inherit the host's. */
  env?: () => Record<string, string | undefined>
  readdir: (dir: string) => string[]
  exists: (path: string) => boolean
  home: string
  repoOfPath: (path: string) => Promise<string | null>
}): RunsDeps {
  const bash = io.exists('/bin/bash') ? '/bin/bash' : 'bash'
  return {
    runScript: (script, args, cwd) =>
      new Promise((resolve, reject) => {
        io.execFile(bash, [script, ...args], { cwd, timeout: 25_000, maxBuffer: 16 * 1024 * 1024, env: io.env?.() }, (error, stdout, stderr) => {
          if (error) reject(new Error(`${script.split('/').pop()} ${args[0] ?? ''} failed: ${String(stderr || error.message).trim()}`))
          else resolve(String(stdout))
        })
      }),
    findLoomwright: () => findLoomwright(io.home, io.readdir, io.exists),
    searchedAt: `${io.home}/.claude/plugins/cache/atelier/loomwright`,
    exists: io.exists,
    repoOfPath: io.repoOfPath,
    now: () => Date.now()
  }
}
