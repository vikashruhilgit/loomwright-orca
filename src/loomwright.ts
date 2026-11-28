// Loomwright run status, as Loomwright itself reports it. The source of truth is Loomwright's own
// commands: `automate-lanes.sh lane-status --json` (the lanes of a parallel /automate run) and
// `status-line.sh --root <dir>` (one line for a Supervisor run). This file never reads a
// `.supervisor/` file: it finds the installed Loomwright, and turns the two commands' output into
// what the Runs panel draws. Pure: no Orca or Node imports.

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
export type WarningKind = 'needs-you' | 'drain-died' | 'stuck' | 'rate-limit' | 'machine'
export type Warning = { kind: WarningKind; text: string; lane?: string }
export type RunView = {
  runId: string
  startedAt: string | null
  generatedAt: string | null
  /** Some lane is not finished, a wave is open, or a next wave is planned. */
  active: boolean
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
  const active = doc.lanes.some((l) => !isLaneFinished(l)) || waves.some((w) => w.state === 'open') || nextWave !== null
  return {
    runId: doc.parent_run_id,
    startedAt: doc.run_started_at ?? null,
    generatedAt: doc.generated_at ?? null,
    active,
    waves,
    nextWave,
    lanes: doc.lanes.map(laneView)
  }
}

function short(text: string, max = 140): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** What needs attention, most urgent first: the owner, a dead drain, a stuck lane, a rate-limit
 *  park, then the machine. From lane-status's own fields, and the `⚠` cells of the status line. */
export function warnings(doc: LaneStatusDoc | null, statusLine: string | null): Warning[] {
  const out: Warning[] = []
  const lanes = doc?.lanes ?? []
  for (const l of lanes) {
    const state = l.state ?? ''
    const qs = l.questions ?? []
    if (qs.length > 0 || NEEDS_YOU_QUESTION.has(state)) {
      const first = qs.find((q) => q.question)?.question
      out.push({ kind: 'needs-you', lane: l.lane, text: `${l.lane} needs you: ${qs.length || 1} question(s)${first ? ` — ${short(first)}` : ''}` })
    } else if (NEEDS_YOU_MERGE.has(state)) {
      out.push({ kind: 'needs-you', lane: l.lane, text: `${l.lane} needs you: ${state.replace(/_/g, ' ')}${l.pr ? ` (${l.pr})` : ''}` })
    }
  }
  for (const l of lanes) if (l.state === 'drain_died') out.push({ kind: 'drain-died', lane: l.lane, text: `${l.lane}: drain died${l.pr ? ` on ${l.pr}` : ''}` })
  for (const cell of (statusLine ?? '').split(' · ')) {
    if (cell.trim().startsWith('⚠')) out.push({ kind: 'drain-died', text: `Supervisor: ${cell.trim().replace(/^⚠\s*/, '')}` })
  }
  for (const l of lanes) {
    if (STUCK.has(l.state ?? '')) out.push({ kind: 'stuck', lane: l.lane, text: `${l.lane} ${l.state}${l.reason ? `: ${short(l.reason)}` : ''}` })
  }
  for (const l of lanes) if (l.state === 'rate_limit') out.push({ kind: 'rate-limit', lane: l.lane, text: `${l.lane} parked on a rate limit${l.reason ? `: ${short(l.reason)}` : ''}` })
  if (doc?.memory_pressure) out.push({ kind: 'machine', text: 'Memory pressure: new lane launches are held' })
  else if (doc?.machine?.mem_pressure && !['ok', 'unknown'].includes(doc.machine.mem_pressure)) {
    out.push({ kind: 'machine', text: `Memory pressure: ${doc.machine.mem_pressure}` })
  }
  return out
}

/** `load 3.21 / 12 cpus · memory ok · keep-awake held (caffeinate)`. */
export function machineLine(doc: LaneStatusDoc | null): string | null {
  const m = doc?.machine
  if (!m) return null
  const kinds = [...new Set((m.keep_awake_holders ?? []).map((h) => h.kind).filter((k) => k === 'caffeinate' || k === 'claude-app'))]
  const holders = kinds.map((k) => (k === 'caffeinate' ? 'caffeinate' : 'Claude app, only while a Code session works'))
  const lasting = m.keep_awake_lasting ?? m.keep_awake === 'held'
  const suggestion = !lasting && doc?.keep_awake_suggestion ? ` — to hold it: ${doc.keep_awake_suggestion}` : ''
  return (
    `load ${m.load1 ?? 'unknown'} / ${m.cpus ?? '?'} cpus (${m.state ?? 'unknown'}) · memory ${m.mem_pressure ?? 'unknown'}` +
    ` · keep-awake ${m.keep_awake ?? 'unknown'}${holders.length ? ` (${holders.join('; ')})` : ''}${suggestion}`
  )
}

/** `https://github.com/o/r/pull/208` → `#208`. */
export function prLabel(url: string | null): string {
  if (!url) return '—'
  const m = /\/pull\/(\d+)/.exec(url)
  return m ? `#${m[1]}` : url
}
