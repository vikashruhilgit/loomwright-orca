// The daily usage budget in the plugin worker (docs/BUDGET.md; requirement S2, S5, S7):
//
//  - the probe: one minimal headless `claude -p` (Haiku, --max-turns 1,
//    --no-session-persistence, 90 s timeout) on the worker's own timer, every
//    `budgetProbeMinutes` (D7). Never from a hook, a prompt or the CLI. Its result goes through
//    src/budget-probe.ts into `<store>/usage-budget.json`, written atomically (temp + rename)
//    under a lock file, so two workers (an installed and a dev load) cannot interleave writes;
//  - the settings mirror: the effective budget settings in `<store>/usage-budget-settings.json`,
//    on start and on every settings change, for the hook and the CLI (which cannot read Orca's
//    settings);
//  - `budget.status`: the decision (kind `status`) from the cache and the live settings, plus the
//    probe's state and warnings. It never runs the probe.
//
// The probe runs as an attended session: LOOMWRIGHT_UNATTENDED is removed from its environment and
// LOOMWRIGHT_BUDGET=off is set, so the budget's own gate can never pause it.
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  BUDGET_SETTINGS_FILE,
  BUDGET_STATE_FILE,
  budgetSettingsFrom,
  decide,
  effectiveTimezone,
  formatSettingsMirror,
  parseBudgetState,
  type BudgetSettings,
  type BudgetState
} from './budget'
import { nextState, parseProbeOutput, type ProbeOutcome } from './budget-probe'
import type { BudgetStatus } from './budget-protocol'
import { budgetOff, pauseText, terminalPromptIsNewWork, toolGate, unattendedKind, type UnattendedKind } from './budget-gate'
import { BUDGET_HISTORY_FILE, budgetDay } from './budget'
import { parseHistory } from './budget-history'
import { botsWithoutMarker, parseTempBudget, seedableDayStart, tempAutomations, tempProbeRecent, withImportedDayStart } from './budget-migrate'

export const PROBE_TIMEOUT_MS = 90_000
export const LOCK_FILE = 'usage-budget.lock'
/** A lock older than this was left by a probe that died: two timeouts. */
export const LOCK_STALE_MS = 2 * PROBE_TIMEOUT_MS + 30_000

/** The probe's command line (S2: the minimal call). */
export const PROBE_ARGS = [
  '-p',
  'Reply with the single word: ok',
  '--model',
  'haiku',
  '--output-format',
  'stream-json',
  '--verbose',
  '--max-turns',
  '1',
  '--no-session-persistence'
] as const

/** What the budget reaches outside Orca; tests pass fakes over a temp folder. */
export type BudgetFs = {
  readText(path: string): string | null
  /** Writes `text` to `path` atomically (a temp file in the same folder, then rename). */
  writeAtomic(path: string, text: string): void
  /** Creates `path` only if it does not exist; false when it does. */
  createExclusive(path: string, text: string): boolean
  remove(path: string): void
  exists(path: string): boolean
}

export type BudgetDeps = {
  /** The plugin store folder (src/store-path.ts); throws when it is ambiguous or absent. */
  storeDir(): string
  fs: BudgetFs
  /** Runs the probe call; resolves with its stdout, rejects on failure or timeout. */
  runProbe(): Promise<string>
  now(): number
  /** The probe timer; tests turn it off and call probeOnce. */
  timers: boolean
  /** Records a finished orchestration worker's `worker` line (S9) from its Claude session;
   *  absent: not recorded. */
  recordWorker?: (sessionId: string) => { ok: boolean; note: string }
  /** The temporary scripts' folder (~/.local/share/usage-budget), read only (S8); absent: none. */
  tempDir?: string
  /** Each Orca bot and the env NAMES in its `.claude/settings.local.json` (null: unreadable);
   *  values are never read into the result (S3). Absent: not checked. */
  bots?: () => { name: string; envNames: string[] | null }[]
  /** The user's Claude Code settings text, for "is the prompt gate installed?"; absent: unknown. */
  userSettingsText?: () => string | null
}

/** What the plugin worker's own hooks ask of the budget (docs/BUDGET.md "Enforcement"). */
export type BudgetGates = {
  stop(): void
  /** agent.tool.before: a work-starting command in a terminal the budget knows is unattended. */
  toolDenial(terminalId: string | undefined, command: string): { deny: string } | null
}

/** True when this worker runs under `orca plugin check`, which mounts the plugin's real
 *  `activate()` on a mock host in the author's own Node process (it sets ORCA_PLUGIN_CHECK_PANELS).
 *  There the real store resolver would find the machine's INSTALLED plugin store, so the budget
 *  must not write its mirror or cache there, nor spend a probe (seen 2026-11-30: a check run wrote
 *  both into the installed store and ran a real probe). */
export function isPluginHarness(env: Record<string, string | undefined>): boolean {
  return !!env.ORCA_PLUGIN_CHECK_PANELS
}

/** The budget under the check harness: no store, no probe, no timer, nothing written. */
export function harnessBudgetDeps(): BudgetDeps {
  const none = () => {
    throw new Error('orca plugin check: the worker runs on a mock host, so the budget reads and writes no store')
  }
  return {
    storeDir: none,
    fs: { readText: () => null, writeAtomic: none, createExclusive: () => false, remove: () => {}, exists: () => false },
    runProbe: () => Promise.reject(new Error('no probe under orca plugin check')),
    now: () => Date.now(),
    timers: false
  }
}

/** The real files: atomic writes in the same folder, an O_EXCL lock. */
export function nodeBudgetFs(): BudgetFs {
  let seq = 0
  return {
    readText: (path) => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    writeAtomic: (path, text) => {
      const tmp = `${path}.${Date.now()}.${++seq}.${Math.random().toString(36).slice(2, 8)}.tmp`
      writeFileSync(tmp, text, { mode: 0o600 })
      renameSync(tmp, path)
    },
    createExclusive: (path, text) => {
      try {
        writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
        return true
      } catch {
        return false
      }
    },
    remove: (path) => {
      try {
        unlinkSync(path)
      } catch {
        // Already gone.
      }
    },
    exists: existsSync
  }
}

/** The probe's environment: attended (no LOOMWRIGHT_UNATTENDED) and exempt from the budget's own
 *  gate (LOOMWRIGHT_BUDGET=off), with the usual places `claude` lives on PATH. */
export function probeEnv(env: Record<string, string | undefined>, pathDirs: readonly string[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env, PATH: pathDirs.join(':'), LOOMWRIGHT_BUDGET: 'off' }
  delete out.LOOMWRIGHT_UNATTENDED
  return out
}

/** Why a probe call failed, with what it printed: the exit code or signal, then the stream's
 *  `result` line (Claude Code reports errors such as a missing login there), else the last stderr
 *  or stdout line. "Command failed: <the command>" alone said nothing (2026-11-30). */
export function probeFailureText(error: Error & { code?: unknown; signal?: unknown; killed?: unknown }, stdout: string, stderr: string): string {
  const how = error.killed || error.signal ? `killed (${String(error.signal ?? 'timeout')})` : `exit ${String(error.code ?? '?')}`
  let detail = ''
  for (const line of stdout.split('\n').reverse()) {
    try {
      const raw = JSON.parse(line) as { type?: unknown; result?: unknown; subtype?: unknown; is_error?: unknown }
      if (raw.type === 'result') {
        detail = `result ${String(raw.subtype ?? '')}${raw.is_error ? ' (error)' : ''}: ${String(raw.result ?? '').slice(0, 200)}`
        break
      }
    } catch {
      // Not JSON: keep looking.
    }
  }
  const lastLine = (text: string) => text.trim().split('\n').filter(Boolean).pop()?.slice(0, 200) ?? ''
  const stderrLine = lastLine(stderr.replace(/^Warning: no stdin data received.*$/m, ''))
  return [`claude ${how}`, detail || null, stderrLine ? `stderr: ${stderrLine}` : null, !detail && !stderrLine && stdout.trim() ? `stdout: ${lastLine(stdout)}` : null]
    .filter(Boolean)
    .join('; ')
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0].trim().slice(0, 300)
}

export type ProbeRun = { ran: true; state: BudgetState } | { ran: false; why: string }

/** One probe: lock, call, merge into the cache, write, unlock. Exported for tests; the worker's
 *  timer is the only caller in production. */
/** Takes the cache's lock file, or says why not. `release` removes it only if it is still ours. */
function takeLock(deps: BudgetDeps, dir: string): { release: () => void } | { why: string } {
  const lock = `${dir}/${LOCK_FILE}`
  const stamp = `${deps.now()}`
  if (!deps.fs.createExclusive(lock, stamp)) {
    const held = Number(deps.fs.readText(lock) ?? '0')
    if (!(deps.now() - held > LOCK_STALE_MS)) return { why: 'another probe is running (lock held)' }
    // A dead probe's lock: take it over (remove, then race for it like a fresh one).
    deps.fs.remove(lock)
    if (!deps.fs.createExclusive(lock, stamp)) return { why: 'another probe took the stale lock' }
  }
  // Only our own lock: a takeover after we went stale must not be removed by us.
  return { release: () => void (deps.fs.readText(lock) === stamp && deps.fs.remove(lock)) }
}

export async function probeOnce(deps: BudgetDeps, timezone: string): Promise<ProbeRun> {
  let dir: string
  try {
    dir = deps.storeDir()
  } catch (error) {
    return { ran: false, why: `no store: ${errorText(error)}` }
  }
  const lock = takeLock(deps, dir)
  if ('why' in lock) return { ran: false, why: lock.why }
  try {
    let outcome: ProbeOutcome
    try {
      outcome = parseProbeOutput(await deps.runProbe())
    } catch (error) {
      outcome = { ok: false, error: `probe call failed: ${errorText(error)}`, costUsd: null }
    }
    // Read the cache after the call, under the lock, so the merge starts from the latest file.
    const file = `${dir}/${BUDGET_STATE_FILE}`
    const parsed = parseBudgetState(deps.fs.readText(file))
    const prev = typeof parsed === 'string' ? null : parsed
    const state = nextState(prev, outcome, deps.now(), timezone)
    deps.fs.writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`)
    return { ran: true, state }
  } finally {
    lock.release()
  }
}

export function registerBudget(orca: OrcaWorkerApi, deps: BudgetDeps): BudgetGates {
  let settings: BudgetSettings = budgetSettingsFrom({}).settings
  let problems: string[] = []
  let mirrorError: string | null = null
  let lastRun: { at: number; why: string } | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let timerMinutes = 0
  let inFlight: Promise<ProbeRun> | null = null

  async function loadSettings(): Promise<void> {
    if (!orca.grantedCapabilities.includes('settings:own')) return
    try {
      const raw = await orca.settings.get()
      const next = budgetSettingsFrom(raw as Record<string, unknown>)
      settings = next.settings
      problems = next.problems
      for (const p of problems) orca.log(`budget setting: ${p}`)
    } catch (error) {
      orca.log(`budget settings unreadable, using defaults: ${errorText(error)}`)
    }
  }

  function writeMirror(): void {
    try {
      deps.fs.writeAtomic(`${deps.storeDir()}/${BUDGET_SETTINGS_FILE}`, formatSettingsMirror(settings, problems, deps.now()))
      mirrorError = null
    } catch (error) {
      mirrorError = errorText(error)
      orca.log(`budget settings mirror not written: ${mirrorError}`)
    }
  }

  function probe(): Promise<ProbeRun> {
    inFlight ??= probeOnce(deps, effectiveTimezone(settings.timezone).zone)
      .then((run) => {
        lastRun = { at: deps.now(), why: run.ran ? (run.state.ok ? 'ok' : run.state.error ?? 'failed') : run.why }
        if (!run.ran) orca.log(`budget probe skipped: ${run.why}`)
        else if (!run.state.ok) orca.log(`budget probe failed: ${run.state.error}`)
        orca.panels.post('budget.changed', {})
        return run
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  function schedule(): void {
    if (!deps.timers) return
    if (!settings.enabled) {
      if (timer) clearInterval(timer)
      timer = null
      timerMinutes = 0
      return
    }
    if (timer && timerMinutes === settings.probeMinutes) return
    if (timer) clearInterval(timer)
    timerMinutes = settings.probeMinutes
    timer = setInterval(() => void probe(), settings.probeMinutes * 60_000)
  }

  function readState(): { state: BudgetState | null | string; storeError: string | null } {
    let dir: string
    try {
      dir = deps.storeDir()
    } catch (error) {
      const why = errorText(error)
      return { state: `plugin store: ${why}`, storeError: why }
    }
    return { state: parseBudgetState(deps.fs.readText(`${dir}/${BUDGET_STATE_FILE}`)), storeError: null }
  }

  async function status(): Promise<BudgetStatus> {
    // Live settings: a changed cap applies at once, with no probe (S5).
    await loadSettings()
    const { state, storeError } = readState()
    const decision = decide({ now: deps.now(), state, settings, kind: 'status', attended: false })
    const s = typeof state === 'object' && state ? state : null
    const warnings = [decision.warning, ...problems, mirrorError ? `budget settings mirror not written (${mirrorError}): the hook and CLI use the defaults` : null].filter(
      (w): w is string => !!w
    )
    // S11: what planners queued in today's budget day (plan lines in the history).
    let plan: BudgetStatus['plan'] = []
    if (!storeError) {
      try {
        const day = budgetDay(deps.now(), decision.resetsAt, decision.timezone)
        const { plans } = parseHistory(deps.fs.readText(`${deps.storeDir()}/${BUDGET_HISTORY_FILE}`))
        plan = plans
          .filter((p) => (Date.parse(p.at) || 0) >= day.start)
          .map((p) => ({ at: p.at, runId: p.runId, queued: p.queued, reason: p.reason }))
          .slice(-20)
      } catch (error) {
        orca.log(`budget: history unreadable: ${errorText(error)}`)
      }
    }
    // S8: what the temporary scripts left, read only.
    const temp = readTemp()
    let tempInfo: BudgetStatus['temp'] = null
    if (temp) {
      const seed = seedableDayStart(temp.parsed, deps.now(), decision.resetsAt, decision.timezone)
      tempInfo = {
        dir: temp.parsed.dir,
        dailyPercent: temp.parsed.dailyPercent,
        baseline: seed ? seed.utilization : null,
        probeRecent: tempProbeRecent(temp.stateText, deps.now(), 2 * 3_600_000),
        imported: temp.parsed.dailyPercent !== null && temp.parsed.dailyPercent === settings.dailyPercent
      }
    }
    if (orca.grantedCapabilities.includes('automation:read') && deps.now() - automationsReadAt > 60_000) await refreshAutomations()
    let unmarked: string[] | null = null
    try {
      unmarked = deps.bots ? botsWithoutMarker(deps.bots()) : null
    } catch {
      unmarked = null
    }
    let promptGateInstalled: boolean | null = null
    try {
      const text = deps.userSettingsText?.()
      promptGateInstalled = text === undefined ? null : text !== null && text.includes('# loomwright-budget-prompt')
    } catch {
      promptGateInstalled = null
    }
    return {
      decision,
      settings,
      probedAt: s?.probedAt ?? null,
      error: s?.error ?? (typeof state === 'string' ? state : null),
      probeCost: s?.probeCost ?? null,
      lastRun,
      storeError,
      warnings,
      plan,
      temp: tempInfo,
      tempAutomations: tempAutomations(automations).map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, removal: a.removal })),
      botsWithoutMarker: unmarked,
      promptGateInstalled,
      refreshedAt: deps.now()
    }
  }

  function readTemp() {
    if (!deps.tempDir) return null
    const stateText = deps.fs.readText(`${deps.tempDir}/state.json`)
    const parsed = parseTempBudget(deps.tempDir, deps.fs.readText(`${deps.tempDir}/config`), stateText)
    return parsed ? { parsed, stateText } : null
  }

  /** S8: the owner accepted the import: the cap into Orca's settings, and today's baseline into the
   *  cache when it is still today's. The temporary folder is only read. */
  async function importTemp(): Promise<{ imported: boolean; dailyPercent: number | null; seeded: boolean; why: string }> {
    const temp = readTemp()
    if (!temp) return { imported: false, dailyPercent: null, seeded: false, why: 'no temporary usage-budget folder' }
    await loadSettings()
    let dailyPercent: number | null = null
    if (temp.parsed.dailyPercent !== null) {
      if (!orca.grantedCapabilities.includes('settings:own')) return { imported: false, dailyPercent: null, seeded: false, why: 'settings:own is not granted' }
      await orca.settings.set('budgetDailyPercent', temp.parsed.dailyPercent)
      dailyPercent = temp.parsed.dailyPercent
      await loadSettings()
      writeMirror()
    }
    let seeded = false
    const { state, storeError } = readState()
    const prev = typeof state === 'object' && state ? state : null
    const zone = effectiveTimezone(settings.timezone).zone
    const seed = seedableDayStart(temp.parsed, deps.now(), prev?.resetsAt ? Date.parse(prev.resetsAt) : null, zone)
    if (seed && !storeError) {
      const dir = deps.storeDir()
      const lock = takeLock(deps, dir)
      if (!('why' in lock)) {
        try {
          const latest = parseBudgetState(deps.fs.readText(`${dir}/${BUDGET_STATE_FILE}`))
          deps.fs.writeAtomic(`${dir}/${BUDGET_STATE_FILE}`, `${JSON.stringify(withImportedDayStart(typeof latest === 'object' ? latest : null, seed), null, 2)}\n`)
          seeded = true
        } finally {
          lock.release()
        }
      }
    }
    orca.log(`budget: imported from the temporary scripts: cap ${dailyPercent ?? 'unchanged'}%, baseline ${seeded ? 'seeded' : 'not seeded'}`)
    orca.panels.post('budget.changed', {})
    return { imported: true, dailyPercent, seeded, why: seed ? 'today\'s baseline was still current' : 'the temporary baseline is not from today\'s budget day' }
  }

  // No "probe now" request: the probe runs only from this timer (S2), never on a request an agent
  // could send.
  orca.panels.handle('budget.status', () => status())
  // The owner's answer to the panel's import offer (S8). Declining changes nothing.
  orca.panels.handle('budget.import', async (input) =>
    input?.accept === true ? importTemp() : { imported: false, dailyPercent: null, seeded: false, why: 'declined' }
  )

  if (orca.grantedCapabilities.includes('settings:own')) {
    orca.settings.onDidChange(() => {
      void loadSettings().then(() => {
        writeMirror()
        schedule()
        orca.panels.post('budget.changed', {})
      })
    })
  }

  void loadSettings().then(() => {
    writeMirror()
    schedule()
    // A first reading now, unless the cache already has a fresh one (a worker restart).
    if (!deps.timers || !settings.enabled) return
    const { state } = readState()
    const s = typeof state === 'object' && state ? state : null
    const fresh = s?.probedAt ? deps.now() - Date.parse(s.probedAt) < settings.probeMinutes * 60_000 : false
    if (!fresh) void probe()
  })

  // --- Terminal gates (S3) -------------------------------------------------------------------
  //
  // Orca's agent.launch.before carries no launch source (verified against Orca's host typings:
  // agent, workspaceId, workspaceKind, terminalId, command, env), so a launch is unattended only
  // when its env already has the marker. The launch prompt then says what it is: a worker dispatch,
  // or an automation's own prompt (automation.list); those are refused at agent.prompt.before, so
  // the agent Orca started idles without work. A person's own prompts are never hooked by Orca.

  /** Terminals the budget knows are unattended, and how many Orca prompts each has had. */
  const terminals = new Map<string, { kind: UnattendedKind; prompts: number; recorded: boolean }>()
  let automationPrompts: string[] = []
  let automations: { id: string; name: string; enabled: boolean }[] = []
  let automationsReadAt = 0

  async function refreshAutomations(): Promise<void> {
    if (!orca.host.has('automation.list')) return
    try {
      const listed = (await orca.host.call('automation.list', {})).automations
      automationPrompts = listed.filter((a) => a.enabled).map((a) => a.prompt)
      automations = listed.map((a) => ({ id: a.id, name: a.name, enabled: a.enabled }))
      automationsReadAt = deps.now()
    } catch (error) {
      orca.log(`budget: automation.list failed: ${errorText(error)}`)
    }
  }

  /** The decision for unattended new work now: the cache read synchronously (a small file). */
  function gateInput() {
    return { now: deps.now(), state: readState().state, settings }
  }

  function overFor(kind: UnattendedKind | null): string | null {
    const input = gateInput()
    const d = decide({ ...input, kind: 'new-work', attended: false })
    return d.verdict === 'pause' ? pauseText(d, kind) : null
  }

  orca.hooks.on('agent.launch.before', (event) => {
    if (budgetOff(event.env)) return undefined
    const kind = unattendedKind(event.env)
    if (!kind) return undefined
    if (event.terminalId) terminals.set(event.terminalId, { kind, prompts: 0, recorded: false })
    const deny = overFor(kind)
    if (deny) {
      orca.log(`budget: launch refused (${kind}): ${deny}`)
      return { deny }
    }
    return undefined
  })

  orca.hooks.on('agent.prompt.before', (event) => {
    // A stale list is refreshed in the background; this prompt uses what is known now.
    if (deps.now() - automationsReadAt > 5 * 60_000) void refreshAutomations()
    const known = terminals.get(event.terminalId)
    const role = terminalPromptIsNewWork({
      inputKind: event.inputKind,
      prompt: event.prompt,
      automationPrompts,
      launchedUnattended: !!known,
      promptsSeen: known?.prompts ?? 0
    })
    if (!role.newWork) {
      if (known) known.prompts++
      return undefined
    }
    const kind: UnattendedKind = known?.kind ?? (role.why === 'an automation run' ? 'automation' : 'worker')
    const deny = overFor(kind)
    if (deny) {
      orca.log(`budget: prompt refused (${role.why})`)
      return { deny }
    }
    terminals.set(event.terminalId, { kind, prompts: (known?.prompts ?? 0) + 1, recorded: false })
    return undefined
  })

  if (deps.recordWorker) {
    const record = deps.recordWorker
    orca.events.on('agent.status.changed', (event) => {
      const t = event.terminalId ? terminals.get(event.terminalId) : undefined
      if (!t || t.kind !== 'worker' || t.recorded || event.state !== 'done' || !event.sessionId) return
      t.recorded = true
      const result = record(event.sessionId)
      orca.log(`budget: worker line ${result.ok ? 'written' : 'not written'} for session ${event.sessionId}: ${result.note}`)
    })
  }

  void refreshAutomations()

  return {
    stop: () => {
      if (timer) clearInterval(timer)
      timer = null
    },
    toolDenial: (terminalId, command) => {
      const t = terminalId ? terminals.get(terminalId) : undefined
      if (!t) return null
      try {
        return toolGate({ env: { LOOMWRIGHT_UNATTENDED: t.kind }, command, read: gateInput })
      } catch {
        return null
      }
    }
  }
}
