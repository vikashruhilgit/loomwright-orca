// The worker side of the Runs panel: `runs.status`. Read-only. For each Loomwright project on this
// machine it runs Loomwright's own machine-readable commands in the project's checkout
// (loomwright docs/result-schemas/lane-status-json.md, status-line-json.md):
//
//   bash <lw>/scripts/automate-lanes.sh lane-status --list --json --root <checkout>
//   bash <lw>/scripts/automate-lanes.sh lane-status <run_file> --json             (each listed run)
//   bash <lw>/scripts/automate-lanes.sh lane-status <run_file> --inbox --json
//   bash <lw>/scripts/automate-lanes.sh lane-status <run_file> --resources --json
//   bash <lw>/scripts/status-line.sh --json --root <checkout>
//
// Feature detection, per call: the installed Loomwright may predate these JSON forms. A call that
// exits with "unknown flag", or prints anything but its document (text, or no schema_version 1),
// falls back to the call made before it, and is remembered per Loomwright directory so it is not
// retried every refresh:
//   --list         → `lane-status --json` (Loomwright picks the checkout's newest lane table)
//   --inbox/--resources --json → nothing run; the panel reads `lanes[].questions` / `machine{}`
//   status-line.sh --json      → `status-line.sh --root <checkout>`, the plain line verbatim
// A status document without `run_status` (older Loomwright) leaves the panel to work `active` out
// from lanes and waves, as it did before. Any fallback puts "Loomwright <version>: update for full
// run status" in the answer once. No field is guessed. None of these flags writes anything; the
// worker never passes `--keep-awake` or `--refresh-readiness`. A Loomwright project is an Orca git
// project whose checkout has `.supervisor/`, or a project set up with `loomwright: true`
// (docs/PROJECTS.md). Nothing here starts, stops or edits a run. The panel polls (docs/RUNS.md).
import type { OrcaWorkerApi } from 'orca/worker'
import {
  findLoomwright,
  hasRunStatus,
  parseInbox,
  parseLaneStatus,
  parseResources,
  parseRunList,
  parseStatusLine,
  sortRuns,
  type LoomwrightInstall
} from './loomwright'
import { isRepo, STORAGE_PREFIX } from './project'
import type { ProjectRuns, RunReport, RunsStatus } from './runs-protocol'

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
const MAX_RUNS = 8

/** The JSON calls an older Loomwright may lack, by the name the answer's `fallbacks` uses. */
export const JSON_CALLS = {
  list: 'lane-status --list --json',
  runStatus: 'lane-status --json run_status',
  inbox: 'lane-status --inbox --json',
  resources: 'lane-status --resources --json',
  statusLine: 'status-line.sh --json'
} as const
type JsonCall = keyof typeof JSON_CALLS

/** An unknown flag (usage error, exit 2): this Loomwright has no such form. */
const UNKNOWN_FLAG = /unknown flag/i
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

  /** `${lw.dir}|${call}` for every JSON call this Loomwright was seen to lack. */
  const unsupported = new Set<string>()

  type Tried<T> = { doc: T } | { unsupported: true } | { error: string }

  /** One JSON call: its document, or `unsupported` (unknown flag, not its document), or an error. */
  async function tryJson<T>(lw: LoomwrightInstall, call: JsonCall, script: string, args: string[], cwd: string, parse: (stdout: string) => T | null): Promise<Tried<T>> {
    const key = `${lw.dir}|${call}`
    if (unsupported.has(key)) return { unsupported: true }
    let stdout: string
    try {
      stdout = await deps.runScript(script, args, cwd)
    } catch (error) {
      const text = errorText(error)
      if (!UNKNOWN_FLAG.test(text)) return { error: text }
      unsupported.add(key)
      return { unsupported: true }
    }
    const doc = parse(stdout)
    if (doc !== null) return { doc }
    unsupported.add(key)
    return { unsupported: true }
  }

  async function readRun(lw: LoomwrightInstall, path: string, runFile: string | null, fallbacks: Set<JsonCall>): Promise<RunReport> {
    const lanesSh = `${lw.dir}/scripts/automate-lanes.sh`
    const head = runFile ? ['lane-status', runFile] : ['lane-status']
    const out: RunReport = { entry: null, lanes: null, inbox: null, resources: null }
    try {
      const stdout = await deps.runScript(lanesSh, [...head, '--json'], path)
      out.lanes = parseLaneStatus(stdout)
      if (!out.lanes) out.laneError = `lane-status --json printed no status document: ${stdout.trim().slice(0, 200) || '(nothing)'}`
      else if (!hasRunStatus(out.lanes)) fallbacks.add('runStatus')
    } catch (error) {
      out.laneError = errorText(error)
    }
    const errors: string[] = []
    const inbox = await tryJson(lw, 'inbox', lanesSh, [...head, '--inbox', '--json'], path, parseInbox)
    if ('doc' in inbox) out.inbox = inbox.doc
    else if ('error' in inbox) errors.push(inbox.error)
    else fallbacks.add('inbox')
    const resources = await tryJson(lw, 'resources', lanesSh, [...head, '--resources', '--json'], path, parseResources)
    if ('doc' in resources) out.resources = resources.doc
    else if ('error' in resources) errors.push(resources.error)
    else fallbacks.add('resources')
    if (errors.length) out.extrasError = errors.join('; ')
    return out
  }

  async function readProject(lw: LoomwrightInstall, path: string): Promise<Omit<ProjectRuns, 'repo' | 'path' | 'source'>> {
    const fallbacks = new Set<JsonCall>()
    const out: Omit<ProjectRuns, 'repo' | 'path' | 'source'> = { discovery: null, runs: [], statusJson: null, statusLine: null, fallbacks: [] }
    const list = await tryJson(lw, 'list', `${lw.dir}/scripts/automate-lanes.sh`, ['lane-status', '--list', '--json', '--root', path], path, parseRunList)
    if ('doc' in list) {
      out.discovery = 'list'
      for (const entry of sortRuns(list.doc).slice(0, MAX_RUNS)) out.runs.push({ ...(await readRun(lw, path, entry.run_file, fallbacks)), entry })
    } else if ('error' in list) {
      out.listError = list.error
    } else {
      fallbacks.add('list')
      out.discovery = 'newest'
      out.runs.push(await readRun(lw, path, null, fallbacks))
    }
    const sl = await tryJson(lw, 'statusLine', `${lw.dir}/scripts/status-line.sh`, ['--json', '--root', path], path, parseStatusLine)
    if ('doc' in sl) out.statusJson = sl.doc
    else if ('error' in sl) out.statusError = sl.error
    else {
      fallbacks.add('statusLine')
      try {
        const line = (await deps.runScript(`${lw.dir}/scripts/status-line.sh`, ['--root', path], path)).trim().split('\n')[0]
        out.statusLine = line || null
      } catch (error) {
        out.statusError = errorText(error)
      }
    }
    out.fallbacks = (Object.keys(JSON_CALLS) as JsonCall[]).filter((c) => fallbacks.has(c)).map((c) => JSON_CALLS[c])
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
        upgradeNotice: null,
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
      projects.push({
        repo,
        path: null,
        source: 'setting',
        discovery: null,
        runs: [],
        listError: 'Orca has no checkout of this repo on this machine',
        statusJson: null,
        statusLine: null,
        fallbacks: []
      })
    }
    const fellBack = projects.some((p) => p.fallbacks.length > 0)
    return {
      loomwright: lw,
      projects,
      upgradeNotice: fellBack ? `Loomwright ${lw.version}: update for full run status` : null,
      refreshedAt: deps.now(),
      refreshSeconds: seconds
    }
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
