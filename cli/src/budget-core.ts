// What `node cli/lib/cli/src/budget.js <command>` does, with every read and write passed in so
// tests can fake them (docs/BUDGET.md; requirement S9-S11). Commands:
//
//   fit --estimate <pct|auto> [--kind <k> --size <S|M|L>] [--repo o/r] [--count <n>]
//   estimate --kind <k> --size <S|M|L> [--repo o/r]
//   status
//   record --kind <k> [--repo o/r] [--run <id>] [--session <id>]... [--files <n>] [--phases <n>]
//          [--started <iso>] [--ended <iso>] --ok true|false
//   plan --run <id> --queued <item>... --reason <text>
//
// fit / estimate / status read the cache, the settings mirror and the history: they never probe,
// never call `claude` or the API, and write nothing. record / plan append one line to the history.
// JSON on stdout (one object); human text only on stderr. Exit codes: 0 fits / allow / success,
// 10 does-not-fit / paused, 20 unknown (stale, missing, disabled, no estimate), 2 bad input
// (caller misuse); anything else is a crash a planner treats as unknown.
import {
  BUDGET_HISTORY_FILE,
  BUDGET_SETTINGS_FILE,
  BUDGET_STATE_FILE,
  decide,
  isoMs,
  parseBudgetState,
  parseSettingsMirror,
  type BudgetState,
  type Reading
} from '../../src/budget'
import {
  attribute,
  costWeight,
  emptyTokens,
  addTokens,
  estimate,
  EXIT,
  fit,
  formatHistoryLine,
  isUnitKind,
  maxOverlap,
  parseHistory,
  sizeBucket,
  transcriptSpan,
  transcriptTokens,
  usedBetween,
  UNIT_KINDS,
  type PlanLine,
  type SizeBucket,
  type Tokens,
  type UnitKind,
  type UnitLine
} from '../../src/budget-history'

export const USAGE =
  'usage: budget fit --estimate <pct|auto> [--kind <k> --size <S|M|L>] [--repo o/r] [--count <n>]\n' +
  '       budget estimate --kind <k> --size <S|M|L> [--repo o/r]\n' +
  '       budget status\n' +
  '       budget record --kind <k> [--repo o/r] [--run <id>] [--session <id>]... [--files <n>] [--phases <n>] [--started <iso>] [--ended <iso>] --ok true|false\n' +
  '       budget plan --run <id> --queued <item>... --reason <text>\n' +
  `kinds: ${UNIT_KINDS.join(', ')}`

/** Where the budget's files are: the plugin store folder, or why there is none. */
export type StoreLocation = { dir: string; mkdir?: boolean } | { dir: null; note: string }

export type BudgetDeps = {
  now: () => number
  store: StoreLocation
  /** A file's text, or null when it does not exist. */
  readText: (path: string) => string | null
  /** Appends to a file (record / plan only). */
  append: (path: string, data: string) => void
  mkdir: (path: string) => void
  /** The transcript files of one Claude Code session (its own and its subagents'). */
  sessionFiles: (sessionId: string) => string[]
  /** Every transcript file on this machine modified at or after `since` (epoch ms). */
  transcriptsSince: (since: number) => string[]
}

export type CliResult = { stdout: Record<string, unknown> | null; stderr: string; exit: number }

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const ID_RE = /^[A-Za-z0-9._:@/+#-]{1,200}$/
const MULTI = new Set(['--session', '--queued'])

class BadInput extends Error {}

type Flags = Map<string, string[]>

/** `--flag value` pairs; `--session` and `--queued` take one or more values (and may repeat). */
export function parseFlags(args: readonly string[], allowed: readonly string[]): Flags {
  const flags: Flags = new Map()
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    if (!allowed.includes(flag)) throw new BadInput(`unknown argument ${JSON.stringify(flag)}`)
    const values: string[] = []
    while (i + 1 < args.length && !args[i + 1].startsWith('--')) {
      values.push(args[++i])
      if (!MULTI.has(flag)) break
    }
    if (values.length === 0) throw new BadInput(`${flag} needs a value`)
    if (!MULTI.has(flag) && flags.has(flag)) throw new BadInput(`${flag} given twice`)
    flags.set(flag, [...(flags.get(flag) ?? []), ...values])
  }
  return flags
}

function one(flags: Flags, name: string): string | null {
  return flags.get(name)?.[0] ?? null
}

function wholeNumber(flags: Flags, name: string, min: number): number | null {
  const raw = one(flags, name)
  if (raw === null) return null
  if (!/^\d+$/.test(raw) || Number(raw) < min) throw new BadInput(`${name} must be a whole number ≥ ${min}, got ${JSON.stringify(raw)}`)
  return Number(raw)
}

function kindOf(flags: Flags, required: boolean): UnitKind | null {
  const raw = one(flags, '--kind')
  if (raw === null) {
    if (required) throw new BadInput('--kind is required')
    return null
  }
  if (!isUnitKind(raw)) throw new BadInput(`--kind must be one of ${UNIT_KINDS.join(', ')}, got ${JSON.stringify(raw)}`)
  return raw
}

function sizeOf(flags: Flags, required: boolean): SizeBucket | null {
  const raw = one(flags, '--size')
  if (raw === null) {
    if (required) throw new BadInput('--size is required')
    return null
  }
  if (raw !== 'S' && raw !== 'M' && raw !== 'L') throw new BadInput(`--size must be S, M or L, got ${JSON.stringify(raw)}`)
  return raw
}

function repoOf(flags: Flags): string | null {
  const raw = one(flags, '--repo')
  if (raw !== null && !REPO_RE.test(raw)) throw new BadInput(`--repo must be owner/name, got ${JSON.stringify(raw)}`)
  return raw
}

function idOf(flags: Flags, name: string, required: boolean): string | null {
  const raw = one(flags, name)
  if (raw === null) {
    if (required) throw new BadInput(`${name} is required`)
    return null
  }
  if (!ID_RE.test(raw)) throw new BadInput(`${name} has characters outside A-Z a-z 0-9 . _ : @ / + # -`)
  return raw
}

function isoOf(flags: Flags, name: string): number | null {
  const raw = one(flags, name)
  if (raw === null) return null
  const ms = isoMs(raw)
  if (ms === null || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) throw new BadInput(`${name} must be an ISO time, got ${JSON.stringify(raw)}`)
  return ms
}

function path(deps: BudgetDeps, file: string): string | null {
  return deps.store.dir === null ? null : `${deps.store.dir}/${file}`
}

function readState(deps: BudgetDeps): BudgetState | null | string {
  if (deps.store.dir === null) return `plugin store: ${deps.store.note}`
  return parseBudgetState(deps.readText(path(deps, BUDGET_STATE_FILE)!))
}

function readSettings(deps: BudgetDeps) {
  return parseSettingsMirror(deps.store.dir === null ? null : deps.readText(path(deps, BUDGET_SETTINGS_FILE)!))
}

function readHistory(deps: BudgetDeps) {
  return parseHistory(deps.store.dir === null ? null : deps.readText(path(deps, BUDGET_HISTORY_FILE)!))
}

function appendLine(deps: BudgetDeps, line: string): { written: true; file: string } {
  if (deps.store.dir === null) throw new Error(`history not written: ${deps.store.note}`)
  if (deps.store.mkdir) deps.mkdir(deps.store.dir)
  const file = path(deps, BUDGET_HISTORY_FILE)!
  // One write of one line: O_APPEND keeps concurrent writers' lines whole.
  deps.append(file, `${line}\n`)
  return { written: true, file }
}

// --- Commands ----------------------------------------------------------------------------------

function status(deps: BudgetDeps): CliResult {
  const now = deps.now()
  const state = readState(deps)
  const mirror = readSettings(deps)
  const decision = decide({ now, state, settings: mirror.settings, kind: 'status', attended: false })
  const warning = [decision.warning, mirror.warning, ...mirror.problems].filter(Boolean).join('; ') || null
  const s = typeof state === 'object' && state ? state : null
  // 0 allow, 10 paused (daily cap, weekly floor or credit), 20 unknown: stale, missing or disabled.
  const exit = !mirror.settings.enabled || decision.verdict === 'allow-stale' ? EXIT.unknown : decision.verdict === 'pause' ? EXIT.doesNotFit : EXIT.ok
  return {
    stdout: { v: 1, ...decision, warning, probedAt: s?.probedAt ?? null, error: s?.error ?? (typeof state === 'string' ? state : null) },
    stderr: '',
    exit
  }
}

function estimateCmd(deps: BudgetDeps, flags: Flags): CliResult {
  const kind = kindOf(flags, true)!
  const size = sizeOf(flags, true)!
  const repo = repoOf(flags)
  const { units } = readHistory(deps)
  return { stdout: { ...estimate(units, { kind, size, repo, now: deps.now() }) }, stderr: '', exit: EXIT.ok }
}

function fitCmd(deps: BudgetDeps, flags: Flags): CliResult {
  const raw = one(flags, '--estimate')
  if (raw === null) throw new BadInput('--estimate is required')
  const count = wholeNumber(flags, '--count', 1) ?? 1
  const kind = kindOf(flags, raw === 'auto')
  const size = sizeOf(flags, raw === 'auto')
  const repo = repoOf(flags)
  let estimatePct: number | null
  let confidence: ReturnType<typeof estimate>['confidence'] | null = null
  let noEstimate: string | undefined
  if (raw === 'auto') {
    const e = estimate(readHistory(deps).units, { kind: kind!, size: size!, repo, now: deps.now() })
    estimatePct = e.estimatePct
    confidence = e.confidence
    if (estimatePct === null) noEstimate = `no history for ${kind} / ${size} (${e.basis}): no estimate`
  } else {
    // 0 is valid: a cheap "may I start anything?" (fits unless paused or unknown).
    if (!/^\d+(\.\d+)?$/.test(raw) || Number(raw) > 100) throw new BadInput(`--estimate must be a percent of weekly in [0, 100] or auto, got ${JSON.stringify(raw)}`)
    estimatePct = Number(raw)
  }
  const mirror = readSettings(deps)
  const answer = fit({ now: deps.now(), state: readState(deps), settings: mirror.settings, estimatePct, count, confidence, noEstimate })
  const exit = answer.verdict === 'fits' ? EXIT.ok : answer.verdict === 'does-not-fit' ? EXIT.doesNotFit : EXIT.unknown
  return { stdout: { ...answer }, stderr: '', exit }
}

/** Gaps between readings longer than this inside a unit's span make its attribution `low`. */
function staleStretch(readings: readonly Reading[], from: number, to: number, staleMs: number): boolean {
  const times = readings.map((r) => isoMs(r.at) ?? 0).filter((t) => t <= to)
  const before = times.filter((t) => t <= from)
  const points = [before.length ? before[before.length - 1] : -Infinity, ...times.filter((t) => t > from), to]
  for (let i = 1; i < points.length; i++) if (points[i] - points[i - 1] > staleMs) return true
  return false
}

function recordCmd(deps: BudgetDeps, flags: Flags): CliResult {
  const kind = kindOf(flags, true)!
  const repo = repoOf(flags)
  const runId = idOf(flags, '--run', false)
  const sessions = flags.get('--session') ?? []
  for (const s of sessions) if (!ID_RE.test(s)) throw new BadInput(`--session ${JSON.stringify(s)} is not a session id`)
  const files = wholeNumber(flags, '--files', 0)
  const phases = wholeNumber(flags, '--phases', 0)
  const startedFlag = isoOf(flags, '--started')
  const endedFlag = isoOf(flags, '--ended')
  const okRaw = one(flags, '--ok')
  if (okRaw !== 'true' && okRaw !== 'false') throw new BadInput('--ok true|false is required')
  const now = deps.now()

  // The unit's own tokens, from its sessions' transcripts.
  let tokens: Tokens | null = sessions.length ? emptyTokens() : null
  let found = sessions.length > 0
  let from = Infinity
  let to = -Infinity
  for (const id of sessions) {
    const paths = deps.sessionFiles(id)
    if (paths.length === 0) found = false
    for (const p of paths) {
      const text = deps.readText(p)
      if (text === null) {
        found = false
        continue
      }
      addTokens(tokens!, transcriptTokens(text))
      const span = transcriptSpan(text)
      if (span) {
        from = Math.min(from, span.from)
        to = Math.max(to, span.to)
      }
    }
  }
  if (!found) tokens = null
  const startedAt = startedFlag ?? (Number.isFinite(from) ? from : null)
  const endedAt = endedFlag ?? (Number.isFinite(to) ? to : now)
  const weight = tokens ? costWeight(tokens) : null

  // Everything that ran on this machine in the same window (the owner's chats included).
  let windowWeight = 0
  let windowUsed: number | null = null
  let degraded = true
  const state = readState(deps)
  const { units } = readHistory(deps)
  let overlap = 0
  if (startedAt !== null && endedAt >= startedAt) {
    for (const p of deps.transcriptsSince(startedAt)) {
      const text = deps.readText(p)
      if (text !== null) windowWeight += costWeight(transcriptTokens(text, { from: startedAt, to: endedAt }))
    }
    if (weight !== null && windowWeight < weight) windowWeight = weight
    if (typeof state === 'object' && state && state.readings?.length) {
      windowUsed = usedBetween(state.readings, startedAt, endedAt)
      const staleMs = readSettings(deps).settings.staleMinutes * 60_000
      degraded = windowUsed === null || staleStretch(state.readings, startedAt, endedAt, staleMs)
    }
    const spans = units
      .map((u) => ({ from: isoMs(u.startedAt) ?? NaN, to: isoMs(u.endedAt) ?? NaN }))
      .filter((s) => Number.isFinite(s.from) && Number.isFinite(s.to))
    overlap = maxOverlap(startedAt, endedAt, spans)
  }
  const share = attribute({ costWeight: weight, windowWeight, windowUsed, overlap, transcriptsFound: found, degraded })
  const line: UnitLine = {
    v: 1,
    at: new Date(now).toISOString(),
    kind,
    repo,
    runId,
    size: { files, phases, bucket: sizeBucket(files) },
    startedAt: startedAt !== null ? new Date(startedAt).toISOString() : null,
    endedAt: new Date(endedAt).toISOString(),
    ok: okRaw === 'true',
    tokens,
    costWeight: weight,
    pct: share.pct,
    confidence: share.confidence,
    overlap: share.overlap,
    sessions
  }
  const written = appendLine(deps, formatHistoryLine(line))
  return { stdout: { ...line, file: written.file }, stderr: '', exit: EXIT.ok }
}

function planCmd(deps: BudgetDeps, flags: Flags): CliResult {
  const runId = idOf(flags, '--run', true)!
  const queued = flags.get('--queued') ?? []
  if (queued.length === 0) throw new BadInput('--queued needs at least one item')
  for (const q of queued) if (!ID_RE.test(q)) throw new BadInput(`--queued ${JSON.stringify(q)} is not an item id`)
  const reason = one(flags, '--reason')
  if (!reason || reason.length > 500 || /[\n\r]/.test(reason)) throw new BadInput('--reason is required: one line, at most 500 characters')
  const line: PlanLine = { v: 1, event: 'plan', at: new Date(deps.now()).toISOString(), runId, queued, reason }
  const written = appendLine(deps, formatHistoryLine(line))
  return { stdout: { ...line, file: written.file }, stderr: '', exit: EXIT.ok }
}

const COMMANDS: Record<string, { flags: string[]; run: (deps: BudgetDeps, flags: Flags) => CliResult }> = {
  fit: { flags: ['--estimate', '--kind', '--size', '--repo', '--count'], run: fitCmd },
  estimate: { flags: ['--kind', '--size', '--repo'], run: estimateCmd },
  status: { flags: [], run: (deps) => status(deps) },
  record: { flags: ['--kind', '--repo', '--run', '--session', '--files', '--phases', '--started', '--ended', '--ok'], run: recordCmd },
  plan: { flags: ['--run', '--queued', '--reason'], run: planCmd }
}

/** Runs one command. Bad input: exit 2, usage on stderr, nothing on stdout, nothing written. */
export function runBudget(argv: readonly string[], deps: BudgetDeps): CliResult {
  const [name, ...rest] = argv
  const command = name ? COMMANDS[name] : undefined
  if (!command) return { stdout: null, stderr: `budget: ${name ? `unknown command ${JSON.stringify(name)}` : 'no command'}\n${USAGE}\n`, exit: EXIT.badInput }
  try {
    return command.run(deps, parseFlags(rest, command.flags))
  } catch (error) {
    if (error instanceof BadInput) return { stdout: null, stderr: `budget ${name}: ${error.message}\n${USAGE}\n`, exit: EXIT.badInput }
    return { stdout: null, stderr: `budget ${name}: ${String((error as Error).message).split('\n')[0]}\n`, exit: 3 }
  }
}
