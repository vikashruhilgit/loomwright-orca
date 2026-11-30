// The worker side of the Work panel: `work.status`. Read-only. For each project set up in the
// Projects panel it reads, per refresh:
//
//   orca bot list --json                                  (once; whether the dev bot and pr-merge exist)
//   GET repos/{o}/{r}/pulls?state=open                    (open PRs, their labels)
//   GET repos/{o}/{r}/issues/{n}/comments                 (claim markers, for labelled or logged PRs only)
//   <store>/handoff-log.jsonl                             (rounds and replies, src/handoff-log.ts)
//
// and builds the view with src/work.ts. Answers repeat requests from a 30 s cache. docs/WORK.md.
import type { OrcaWorkerApi } from 'orca/worker'
import { claimsFrom, type IssueComment } from './claim'
import { HANDOFF_LOG_FILE, LOG_TAIL_BYTES, parseLog } from './handoff-log'
import { isRepo, STORAGE_PREFIX, type BotRow, type ProjectSettings } from './project'
import { buildProjectWork, claimCandidates, sortWarnings, type OpenPull, type ProjectWork } from './work'
import type { WorkStatus } from './work-protocol'

export type WorkGitHub = {
  openPulls(repo: string): Promise<OpenPull[]>
  listComments(repo: string, pr: number): Promise<IssueComment[]>
}

export type WorkDeps = {
  /** GitHub reads, with the `ghPath` setting. */
  github(settings: { ghPath?: string }): WorkGitHub
  listBots(): Promise<BotRow[]>
  /** The plugin's store folder (src/store-path.ts); throws when it is ambiguous or absent. */
  storeDir(): string
  /** The file's text, or null when it does not exist. */
  readText(path: string): string | null
  now(): number
}

export const WORK_CACHE_MS = 30_000
export const MIN_WORK_REFRESH_SECONDS = 60
const MAX_PROJECTS = 12

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0].trim().slice(0, 300)
}

export function registerWork(orca: OrcaWorkerApi, deps: WorkDeps): void {
  let cached: WorkStatus | null = null
  let inFlight: Promise<WorkStatus> | null = null

  async function settings(): Promise<{ ghPath?: string; refreshSeconds: number }> {
    if (!orca.grantedCapabilities.includes('settings:own')) return { refreshSeconds: MIN_WORK_REFRESH_SECONDS }
    try {
      const s = await orca.settings.get()
      const every = typeof s.statusRefreshSeconds === 'number' ? s.statusRefreshSeconds : 0
      return {
        ghPath: typeof s.ghPath === 'string' && s.ghPath ? s.ghPath : undefined,
        refreshSeconds: Math.max(MIN_WORK_REFRESH_SECONDS, every)
      }
    } catch {
      return { refreshSeconds: MIN_WORK_REFRESH_SECONDS }
    }
  }

  async function projects(): Promise<ProjectSettings[]> {
    if (!orca.grantedCapabilities.includes('storage:own')) return []
    const out: ProjectSettings[] = []
    for (const key of (await orca.storage.keys()).filter((k) => k.startsWith(STORAGE_PREFIX)).sort()) {
      const value = await orca.storage.get(key)
      if (value && typeof value === 'object' && !Array.isArray(value) && isRepo((value as { repo?: unknown }).repo)) {
        out.push(value as unknown as ProjectSettings)
      }
    }
    return out.slice(0, MAX_PROJECTS)
  }

  function readLog(): WorkStatus['log'] & { parsed: ReturnType<typeof parseLog> } {
    let file: string
    try {
      file = `${deps.storeDir()}/${HANDOFF_LOG_FILE}`
    } catch (error) {
      // No store, or more than one candidate: say so rather than read a stale folder's log.
      return { file: '', entries: 0, skipped: 0, missing: true, error: errorText(error), parsed: { entries: [], skipped: 0 } }
    }
    try {
      const text = deps.readText(file)
      if (text === null) return { file, entries: 0, skipped: 0, missing: true, parsed: { entries: [], skipped: 0 } }
      // Only the tail: the first line of a cut tail is partial and dropped.
      const tail = text.length > LOG_TAIL_BYTES ? text.slice(text.indexOf('\n', text.length - LOG_TAIL_BYTES) + 1) : text
      const parsed = parseLog(tail)
      return { file, entries: parsed.entries.length, skipped: parsed.skipped, missing: false, parsed }
    } catch (error) {
      return { file, entries: 0, skipped: 0, missing: false, error: errorText(error), parsed: { entries: [], skipped: 0 } }
    }
  }

  async function collect(): Promise<WorkStatus> {
    const s = await settings()
    const gh = deps.github({ ghPath: s.ghPath })
    let bots: BotRow[] | null = null
    let botsError: string | undefined
    try {
      bots = await deps.listBots()
    } catch (error) {
      botsError = errorText(error)
      orca.log(`work: orca bot list failed: ${botsError}`)
    }
    const { parsed, ...log } = readLog()
    const out: ProjectWork[] = []
    for (const project of await projects()) {
      const repo = project.repo
      let pulls: OpenPull[] | { error: string }
      try {
        pulls = await gh.openPulls(repo)
      } catch (error) {
        pulls = { error: `GitHub could not be read: ${errorText(error)}` }
      }
      const claims = new Map<number, ReturnType<typeof claimsFrom> | { error: string }>()
      if (Array.isArray(pulls)) {
        const key = repo.toLowerCase()
        const logged = new Set(parsed.entries.filter((e) => e.repo.toLowerCase() === key).map((e) => e.pr))
        for (const pr of claimCandidates(pulls, (n) => logged.has(n))) {
          try {
            claims.set(pr, claimsFrom(await gh.listComments(repo, pr)))
          } catch (error) {
            claims.set(pr, { error: errorText(error) })
          }
        }
      }
      out.push(buildProjectWork({ repo, devBot: project.devBot, bots, pulls, claims, log: parsed.entries, now: deps.now() }))
    }
    return {
      projects: out,
      warnings: sortWarnings(out.flatMap((p) => p.warnings)),
      ...(botsError ? { botsError } : {}),
      log,
      refreshedAt: deps.now(),
      refreshSeconds: s.refreshSeconds
    }
  }

  orca.panels.handle('work.status', async (input) => {
    if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
      throw Object.assign(new Error('work.status takes { force?: boolean }'), { code: 'invalid_params' })
    }
    const force = input?.force === true
    if (!force && cached && deps.now() - cached.refreshedAt < WORK_CACHE_MS) return cached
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
