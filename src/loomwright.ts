// Loomwright run status, as Loomwright itself reports it. The source of truth is Loomwright's own
// machine-readable commands (loomwright docs/result-schemas/lane-status-json.md and
// status-line-json.md, schema_version 1):
//
//   automate-lanes.sh lane-status --list --json --root <dir>     the active parallel /automate runs
//   automate-lanes.sh lane-status <run_file> --json              one run's lanes, waves, run_status
//   automate-lanes.sh lane-status <run_file> --inbox --json      its pending human questions
//   automate-lanes.sh lane-status <run_file> --resources --json  its fleet.log readings
//   status-line.sh --json --root <dir>                           the Supervisor run's facts
//
// An older Loomwright lacks some of them; each parser returns null for anything that is not its
// document (an unknown flag, text, a missing or unknown schema_version) and the worker falls back to
// the call it made before (src/runs-worker.ts). This file never reads a `.supervisor/` file and
// never guesses a field the document does not carry. Pure: no Orca or Node imports.

/** The installed Loomwright the worker runs, or null with why. */
export type LoomwrightInstall = { dir: string; version: string }

/** `<home>/.claude/plugins/cache/atelier/loomwright/<version>/`: the highest version directory
 *  holding `scripts/automate-lanes.sh`. Versions sort numerically (18.1.2 > 17.38.0 > 9.0.0). */
export function findLoomwright(
  home: string,
  readdir: (dir: string) => string[],
  exists: (path: string) => boolean
): LoomwrightInstall | null {
  const root = `${home}/.claude/plugins/cache/atelier/loomwright`
  let names: string[]
  try {
    names = readdir(root)
  } catch {
    return null
  }
  const versions = names.filter((n) => /^\d+(\.\d+)*$/.test(n)).sort(compareVersions).reverse()
  for (const version of versions) {
    const dir = `${root}/${version}`
    if (exists(`${dir}/scripts/automate-lanes.sh`)) return { dir, version }
  }
  return null
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

// --- lane-status --json (schema_version 1), the fields the panel reads -----------------------
// Everything is optional: Loomwright's own renderer golden omits fields a live capture has.

export type LsStep = { id?: string; name?: string; state?: string; duration_s?: number | null }
export type LsLane = {
  lane: string
  item?: string | null
  state?: string
  reason?: string
  pr?: string | null
  pr_state?: string | null
  outcome?: string | null
  started_at?: string | null
  ended_at?: string | null
  questions?: { id?: string; asked_at?: string | null; waiting_s?: number | null; question?: string | null }[]
  held_for_load?: string | null
  last_progress?: string
  timeline?: { label?: string | null; current?: string | null; steps?: LsStep[] } | null
}
export type LsWave = { wave?: number | null; branch?: string; pr?: string; state?: string | null; lanes?: string[]; built_at?: string | null }
export type LsMachine = {
  state?: string
  load1?: number | string
  cpus?: number | string
  mem_pressure?: string
  keep_awake?: string
  keep_awake_lasting?: boolean
  keep_awake_holders?: { pid?: number | null; kind?: string }[]
}
export type LaneStatusDoc = {
  schema_version?: number
  parent_run_id: string | null
  run_started_at?: string | null
  generated_at?: string
  waves?: LsWave[] | null
  next_wave?: { wave?: number; lanes?: string[] } | null
  machine?: LsMachine | null
  memory_pressure?: boolean
  keep_awake_suggestion?: string | null
  lanes: LsLane[]
  /** Loomwright ≥ #1066: the parent run file's `## Status` when running / done / paused, else null.
   *  Absent (not null) from an older Loomwright: the panel then works `active` out from lanes. */
  run_status?: RunStatus | null
  active?: boolean
  park_reason?: string | null
}

export type RunStatus = 'running' | 'done' | 'paused'

/** One entry of `lane-status --list --json` (a bare array, no schema_version). */
export type RunListEntry = { parent_run_id: string; run_file: string; status: RunStatus | null; run_started_at: string | null }

/** `lane-status --inbox --json`. */
export type InboxQuestion = { lane: string; tool_use_id?: string; question: string | null; asked_at?: string | null; header?: string | null; options?: string[] }
export type InboxDoc = { schema_version: 1; parent_run_id: string | null; questions: InboxQuestion[] | null }

/** `lane-status --resources --json`. Values are numbers or strings, as Loomwright typed them. */
export type FleetValue = number | string
export type ResourcesDoc = {
  schema_version: 1
  parent_run_id: string | null
  latest: { ts?: string; machine?: Record<string, FleetValue>; lanes?: Record<string, Record<string, FleetValue>> } | null
  peak: Record<string, FleetValue> | null
  reason?: string
}

/** `status-line.sh --json`. */
export type StatusLineDoc = {
  schema_version: 1
  run_state: 'present' | 'none'
  phase: string | null
  status: string | null
  branch: string | null
  subtasks: { done: number; total: number } | null
  age_s: number | null
  last_activity_at: string | null
  drain_died: boolean
}

/** Parses `lane-status --json` stdout; null when it is not that document. */
export function parseLaneStatus(stdout: string): LaneStatusDoc | null {
  let doc: unknown
  try {
    doc = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null
  const d = doc as Partial<LaneStatusDoc>
  if (!Array.isArray(d.lanes) || !('parent_run_id' in d)) return null
  return d as LaneStatusDoc
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout.trim())
  } catch {
    return undefined
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

const RUN_STATUSES = new Set(['running', 'done', 'paused'])
const strOrNull = (v: unknown) => v === null || typeof v === 'string'

/** Parses `lane-status --list --json`; null unless it is that array (an older Loomwright exits 2
 *  with "unknown flag '--list'", which the worker sees as a failure before it gets here). */
export function parseRunList(stdout: string): RunListEntry[] | null {
  const doc = parseJson(stdout)
  if (!Array.isArray(doc)) return null
  const out: RunListEntry[] = []
  for (const e of doc) {
    if (!isObject(e) || typeof e.parent_run_id !== 'string' || typeof e.run_file !== 'string') return null
    if (!(e.status === null || RUN_STATUSES.has(e.status as string)) || !strOrNull(e.run_started_at)) return null
    out.push({ parent_run_id: e.parent_run_id, run_file: e.run_file, status: e.status as RunStatus | null, run_started_at: e.run_started_at as string | null })
  }
  return out
}

/** Newest `run_started_at` first, null last, ties by run id descending: Loomwright's own order. */
export function sortRuns<T extends { run_started_at: string | null; parent_run_id: string | null }>(runs: T[]): T[] {
  return [...runs].sort((a, b) => {
    const sa = a.run_started_at ?? ''
    const sb = b.run_started_at ?? ''
    if (sa !== sb) return sa < sb ? 1 : -1
    const ia = a.parent_run_id ?? ''
    const ib = b.parent_run_id ?? ''
    return ia === ib ? 0 : ia < ib ? 1 : -1
  })
}

/** Whether the status document carries the run-level keys (Loomwright ≥ #1066). */
export function hasRunStatus(doc: LaneStatusDoc): boolean {
  return 'run_status' in doc && (doc.run_status === null || RUN_STATUSES.has(doc.run_status as string))
}

/** Parses `lane-status --inbox --json`; null unless schema_version 1 with a questions array or null. */
export function parseInbox(stdout: string): InboxDoc | null {
  const doc = parseJson(stdout)
  if (!isObject(doc) || doc.schema_version !== 1 || !strOrNull(doc.parent_run_id)) return null
  if (doc.questions !== null && !Array.isArray(doc.questions)) return null
  const questions = doc.questions === null ? null : (doc.questions as unknown[]).filter((q): q is InboxQuestion => isObject(q) && typeof q.lane === 'string')
  return { schema_version: 1, parent_run_id: doc.parent_run_id as string | null, questions }
}

/** Parses `lane-status --resources --json`; null unless schema_version 1. */
export function parseResources(stdout: string): ResourcesDoc | null {
  const doc = parseJson(stdout)
  if (!isObject(doc) || doc.schema_version !== 1 || !strOrNull(doc.parent_run_id)) return null
  if (!(doc.latest === null || isObject(doc.latest)) || !(doc.peak === null || isObject(doc.peak))) return null
  return doc as unknown as ResourcesDoc
}

/** Parses `status-line.sh --json`; null unless schema_version 1 (an older status-line.sh ignores
 *  --json and prints its plain line, which is not JSON). */
export function parseStatusLine(stdout: string): StatusLineDoc | null {
  const doc = parseJson(stdout)
  if (!isObject(doc) || doc.schema_version !== 1 || (doc.run_state !== 'present' && doc.run_state !== 'none')) return null
  if (typeof doc.drain_died !== 'boolean') return null
  const sub = doc.subtasks
  const subtasks = isObject(sub) && typeof sub.done === 'number' && typeof sub.total === 'number' ? { done: sub.done, total: sub.total } : null
  const s = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)
  return {
    schema_version: 1,
    run_state: doc.run_state,
    phase: s(doc.phase),
    status: s(doc.status),
    branch: s(doc.branch),
    subtasks,
    age_s: typeof doc.age_s === 'number' ? doc.age_s : null,
    last_activity_at: s(doc.last_activity_at),
    drain_died: doc.drain_died
  }
}

/** `3d ago`, `5h ago`, `12m ago`, `9s ago`: the plain status line's age cell (status-line.sh). */
export function ageText(seconds: number): string {
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

/** The Supervisor line drawn from `status-line.sh --json`: only the facts it carries, in the plain
 *  line's order (`LOOP · completed_with_escalation · feature/x · 3/4 · 6d ago · ⚠ drain died`). */
export function statusLineText(doc: StatusLineDoc): string {
  if (doc.run_state === 'none') return doc.drain_died ? 'no run state · ⚠ drain died' : 'no run state'
  const cells = [doc.phase, doc.status, doc.branch, doc.subtasks ? `${doc.subtasks.done}/${doc.subtasks.total}` : null, doc.age_s !== null ? ageText(doc.age_s) : null]
  if (doc.drain_died) cells.push('⚠ drain died')
  return cells.filter((c): c is string => c !== null).join(' · ') || 'run state present, no facts'
}

// --- What the panel draws -----------------------------------------------------------------------

export type StepMark = 'done' | 'current' | 'failed' | 'pending'
export type StepView = { name: string; mark: StepMark; state: string }
export type LaneView = {
  lane: string
  state: string
  item: string | null
  pr: string | null
  prState: string | null
  reason: string
  steps: StepView[]
  /** `Pick ✓ · Plan ✓ · [Build active] · Heal · …`. */
  stepsLine: string
  questions: number
}
export type WaveView = { wave: number | null; pr: string | null; state: string; lanes: string[] }
export type WarningKind = 'needs-you' | 'drain-died' | 'stuck' | 'rate-limit' | 'parked' | 'machine'
export type Warning = { kind: WarningKind; text: string; lane?: string }
export type RunView = {
  runId: string
  startedAt: string | null
  generatedAt: string | null
  /** Loomwright's `active` (run_status "running") when it reports run_status; from an older
   *  Loomwright: some lane is not finished, a wave is open, or a next wave is planned. */
  active: boolean
  /** True when `active`, `status` and `parkReason` are Loomwright's own run_status fields. */
  reported: boolean
  /** Loomwright's run_status (`running`, `paused`, `done`, or `status unknown` for its null);
   *  without run_status, `active` or `finished` as worked out from lanes and waves. */
  status: string
  /** `park_reason` of a paused run; null otherwise or when Loomwright gives none. */
  parkReason: string | null
  /** The lanes fold away: the run is done (or, without run_status, nothing is left in it). */
  finished: boolean
  waves: WaveView[]
  nextWave: { wave: number | null; lanes: string[] } | null
  lanes: LaneView[]
}

/** Lane states lane-status reports for a lane that is over (none of them is waiting on anything). */
const FINISHED = new Set(['removed', 'abandoned', 'merged', 'done'])
const NEEDS_YOU_QUESTION = new Set(['awaiting_input', 'answer_pending', 'scope_hold'])
const NEEDS_YOU_MERGE = new Set(['ready_for_release', 'awaiting_merge'])
/** Loomwright's own "trouble" set (status-read.sh `_lanes_timeline`), less the three the panel
 *  names on their own: drain_died, rate_limit, and abandoned (an owner's decision, not a fault). */
const STUCK = new Set(['stalled', 'died', 'lost_to_reset', 'missing', 'blocked_launch', 'gone', 'escalated', 'failed', 'no_pr_stop'])

export function stepMark(state: string | undefined): StepMark {
  if (state === 'done') return 'done'
  if (state === 'pending' || state === undefined) return 'pending'
  if (state === 'trouble') return 'failed'
  return 'current'
}

function stepsLine(steps: StepView[]): string {
  return steps
    .map((s) => (s.mark === 'done' ? `${s.name} ✓` : s.mark === 'failed' ? `${s.name} ✗` : s.mark === 'current' ? `[${s.name} ${s.state}]` : s.name))
    .join(' · ')
}

export function laneView(lane: LsLane): LaneView {
  const steps = (lane.timeline?.steps ?? []).map((s) => ({ name: s.name ?? s.id ?? '?', mark: stepMark(s.state), state: s.state ?? 'pending' }))
  return {
    lane: lane.lane,
    state: lane.state ?? 'unknown',
    item: lane.item && lane.item !== '-' ? lane.item : null,
    pr: lane.pr ?? null,
    prState: lane.pr_state ?? null,
    reason: lane.reason ?? '',
    steps,
    stepsLine: stepsLine(steps),
    questions: lane.questions?.length ?? 0
  }
}

export function isLaneFinished(lane: LsLane): boolean {
  return FINISHED.has(lane.state ?? '') || lane.outcome === 'done'
}

export function runView(doc: LaneStatusDoc): RunView | null {
  if (!doc.parent_run_id) return null
  const waves = (doc.waves ?? []).map((w) => ({ wave: w.wave ?? null, pr: w.pr ?? null, state: w.state ?? 'unknown', lanes: w.lanes ?? [] }))
  const nextWave = doc.next_wave ? { wave: doc.next_wave.wave ?? null, lanes: doc.next_wave.lanes ?? [] } : null
  const worked = doc.lanes.some((l) => !isLaneFinished(l)) || waves.some((w) => w.state === 'open') || nextWave !== null
  const reported = hasRunStatus(doc)
  const runStatus = doc.run_status ?? null
  return {
    runId: doc.parent_run_id,
    startedAt: doc.run_started_at ?? null,
    generatedAt: doc.generated_at ?? null,
    active: reported ? runStatus === 'running' : worked,
    reported,
    status: reported ? (runStatus ?? 'status unknown') : worked ? 'active' : 'finished',
    parkReason: reported && runStatus === 'paused' && typeof doc.park_reason === 'string' ? doc.park_reason : null,
    finished: reported ? runStatus === 'done' : !worked,
    waves,
    nextWave,
    lanes: doc.lanes.map(laneView)
  }
}

function short(text: string, max = 140): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** The JSON documents read beside the status document; each is null (or left out) when this
 *  Loomwright has no such JSON form, and the warning then comes from today's source. */
export type RunExtras = { inbox?: InboxDoc | null; resources?: ResourcesDoc | null; statusJson?: StatusLineDoc | null }

const NO_EXTRAS: RunExtras = {}

/** What needs attention, most urgent first: the owner, a dead drain, a stuck lane, a rate-limit
 *  park, a paused run, then the machine. Questions come from `--inbox --json` when there is one,
 *  else from `lanes[].questions`; a dead Supervisor drain from `status-line.sh --json`'s
 *  `drain_died`, else the `⚠` cells of the plain line; the paused run from `run_status` and
 *  `park_reason`; the machine from `memory_pressure`, `machine{}` and the fleet log's memory guard. */
export function warnings(doc: LaneStatusDoc | null, statusLine: string | null, extras: RunExtras = NO_EXTRAS): Warning[] {
  const out: Warning[] = []
  const lanes = doc?.lanes ?? []
  const inbox = extras.inbox?.questions ?? null
  const asked = new Map<string, InboxQuestion[]>()
  for (const q of inbox ?? []) asked.set(q.lane, [...(asked.get(q.lane) ?? []), q])
  for (const [lane, qs] of asked) {
    const first = qs.find((q) => q.question)?.question
    out.push({ kind: 'needs-you', lane, text: `${lane} needs you: ${qs.length} question(s)${first ? ` — ${short(first)}` : ''}` })
  }
  for (const l of lanes) {
    const state = l.state ?? ''
    const qs = l.questions ?? []
    if (inbox) {
      // The inbox is the question list; a lane it does not name may still wait on the owner.
      if (asked.has(l.lane)) continue
      if (NEEDS_YOU_QUESTION.has(state) || NEEDS_YOU_MERGE.has(state)) {
        out.push({ kind: 'needs-you', lane: l.lane, text: `${l.lane} needs you: ${state.replace(/_/g, ' ')}${l.pr ? ` (${l.pr})` : ''}` })
      }
    } else if (qs.length > 0 || NEEDS_YOU_QUESTION.has(state)) {
      const first = qs.find((q) => q.question)?.question
      out.push({ kind: 'needs-you', lane: l.lane, text: `${l.lane} needs you: ${qs.length || 1} question(s)${first ? ` — ${short(first)}` : ''}` })
    } else if (NEEDS_YOU_MERGE.has(state)) {
      out.push({ kind: 'needs-you', lane: l.lane, text: `${l.lane} needs you: ${state.replace(/_/g, ' ')}${l.pr ? ` (${l.pr})` : ''}` })
    }
  }
  for (const l of lanes) if (l.state === 'drain_died') out.push({ kind: 'drain-died', lane: l.lane, text: `${l.lane}: drain died${l.pr ? ` on ${l.pr}` : ''}` })
  if (extras.statusJson) {
    if (extras.statusJson.drain_died) out.push({ kind: 'drain-died', text: 'Supervisor: drain died' })
  } else {
    for (const cell of (statusLine ?? '').split(' · ')) {
      if (cell.trim().startsWith('⚠')) out.push({ kind: 'drain-died', text: `Supervisor: ${cell.trim().replace(/^⚠\s*/, '')}` })
    }
  }
  for (const l of lanes) {
    if (STUCK.has(l.state ?? '')) out.push({ kind: 'stuck', lane: l.lane, text: `${l.lane} ${l.state}${l.reason ? `: ${short(l.reason)}` : ''}` })
  }
  for (const l of lanes) if (l.state === 'rate_limit') out.push({ kind: 'rate-limit', lane: l.lane, text: `${l.lane} parked on a rate limit${l.reason ? `: ${short(l.reason)}` : ''}` })
  if (doc && hasRunStatus(doc) && doc.run_status === 'paused') {
    const why = typeof doc.park_reason === 'string' ? `: ${short(doc.park_reason)}` : ' (Loomwright gives no park reason)'
    out.push({ kind: 'parked', text: `${doc.parent_run_id ?? 'run'} paused${why}` })
  }
  if (doc?.memory_pressure) out.push({ kind: 'machine', text: 'Memory pressure: new lane launches are held' })
  else if (doc?.machine?.mem_pressure && !['ok', 'unknown'].includes(doc.machine.mem_pressure)) {
    out.push({ kind: 'machine', text: `Memory pressure: ${doc.machine.mem_pressure}` })
  }
  const fleetGuard = extras.resources?.latest?.machine?.memory_guard
  if (typeof fleetGuard === 'string' && !['ok', 'unknown'].includes(fleetGuard)) {
    out.push({ kind: 'machine', text: `Fleet log memory guard: ${fleetGuard} (${extras.resources?.latest?.ts ?? 'time unknown'})` })
  }
  return out
}

/** `load 3.21 / 12 cpus · memory ok · keep-awake held (caffeinate)`, then, from
 *  `--resources --json`, the fleet log's lane RSS and peak load (only the keys it carries). */
export function machineLine(doc: LaneStatusDoc | null, resources: ResourcesDoc | null = null): string | null {
  const m = doc?.machine
  if (!m) return null
  const kinds = [...new Set((m.keep_awake_holders ?? []).map((h) => h.kind).filter((k) => k === 'caffeinate' || k === 'claude-app'))]
  const holders = kinds.map((k) => (k === 'caffeinate' ? 'caffeinate' : 'Claude app, only while a Code session works'))
  const lasting = m.keep_awake_lasting ?? m.keep_awake === 'held'
  const suggestion = !lasting && doc?.keep_awake_suggestion ? ` — to hold it: ${doc.keep_awake_suggestion}` : ''
  return (
    `load ${m.load1 ?? 'unknown'} / ${m.cpus ?? '?'} cpus (${m.state ?? 'unknown'}) · memory ${m.mem_pressure ?? 'unknown'}` +
    ` · keep-awake ${m.keep_awake ?? 'unknown'}${holders.length ? ` (${holders.join('; ')})` : ''}${suggestion}` +
    fleetCell(resources)
  )
}

function fleetCell(r: ResourcesDoc | null): string {
  if (!r?.latest) return ''
  const rss = r.latest.machine?.lane_rss_mb
  const peakRss = r.peak?.lane_rss_mb
  const peakLoad = r.peak?.load1
  const parts = [
    rss !== undefined ? `lane RSS ${rss} MB${peakRss !== undefined ? ` (peak ${peakRss} MB)` : ''}` : null,
    peakLoad !== undefined ? `peak load ${peakLoad}` : null
  ].filter((p): p is string => p !== null)
  return parts.length ? ` · fleet log ${r.latest.ts ?? '?'}: ${parts.join(', ')}` : ''
}

/** `https://github.com/o/r/pull/208` → `#208`. */
export function prLabel(url: string | null): string {
  if (!url) return '—'
  const m = /\/pull\/(\d+)/.exec(url)
  return m ? `#${m[1]}` : url
}
