// Where the daily usage budget enforces (docs/BUDGET.md "Enforcement"; requirement S3, D3, D4):
// which sessions are unattended, which prompts and commands start NEW work, and what each gate
// answers. Pure: no I/O, no Node or Orca import; the Claude Code hook (hooks/claim-guard) and the
// plugin worker both call it with the decision from src/budget.ts, which reads only the cache.
import { decide, type BudgetDecision, type BudgetSettings, type BudgetState } from './budget'
import { extractSubstitutions, parseShell } from './settings-guard'

/** The marker a launcher sets on a session it starts without a person (D3). */
export const UNATTENDED_ENV = 'LOOMWRIGHT_UNATTENDED'
/** The owner's per-session kill switch (`off`); agents are refused setting it (settings guard). */
export const BUDGET_ENV = 'LOOMWRIGHT_BUDGET'
/** The run a Loomwright session belongs to: a spawn carrying the spawning session's own run id is
 *  a step of a running item, not new work (lw-dev contract Q1). */
export const RUN_ID_ENV = 'LOOMWRIGHT_RUN_ID'

export const UNATTENDED_KINDS = ['bot', 'worker', 'automate', 'launch-pad', 'automation'] as const
export type UnattendedKind = (typeof UNATTENDED_KINDS)[number] | 'other'

/** Orca's handle for a structured orchestration worker (verified on Orca 1.4.277: a dispatched
 *  structured worker has ORCA_STRUCTURED_SESSION=1 and ORCA_TERMINAL_HANDLE=structworker_<id>;
 *  Orca's own code tests the same prefix). The owner's Orca chat does not carry it. */
export const STRUCTURED_WORKER_PREFIX = 'structworker_'

export type Env = Record<string, string | undefined>

/** The session's kind when unattended, from its start environment; null when it is the owner's. */
export function unattendedKind(env: Env): UnattendedKind | null {
  const marker = (env[UNATTENDED_ENV] ?? '').trim()
  if (marker) return (UNATTENDED_KINDS as readonly string[]).includes(marker) ? (marker as UnattendedKind) : 'other'
  // Until Orca sets the marker itself (requirement S3, Orca-side request): a structured session
  // Orca's orchestration spawned is a worker.
  if (env.ORCA_STRUCTURED_SESSION === '1' && (env.ORCA_TERMINAL_HANDLE ?? '').startsWith(STRUCTURED_WORKER_PREFIX)) return 'worker'
  return null
}

/** The owner turned the budget off for this session (LOOMWRIGHT_BUDGET=off at session start). */
export function budgetOff(env: Env): boolean {
  return (env[BUDGET_ENV] ?? '').trim().toLowerCase() === 'off'
}

// --- Prompts (D4) ------------------------------------------------------------------------------

/** Whether a prompt to an unattended session starts new work (D4): every prompt to a bot (each
 *  wake is new work); for a worker, automate, launch-pad or automation session only its first
 *  prompt, and not even that when the session started inside a running run (it carries the run's
 *  LOOMWRIGHT_RUN_ID: a phase of a picked item). A later prompt is a reply or a heal round. */
export function promptIsNewWork(kind: UnattendedKind, env: Env, firstPrompt: boolean): boolean {
  if (kind === 'bot') return true
  if (!firstPrompt) return false
  return !(env[RUN_ID_ENV] ?? '').trim()
}

// --- Commands that start work ------------------------------------------------------------------

/** Loomwright's entry scripts that start runs or phases (they spawn `claude` themselves). */
export const LOOMWRIGHT_ENTRY_SCRIPTS = [
  'automate-lanes.sh',
  'automate-wave.sh',
  'launch-pad-phase.sh',
  'supervisor-next-step.sh',
  'dispatch-pr-review.sh',
  'dispatch-pr-postmortem.sh'
] as const

const WRAPPERS = new Set(['sudo', 'doas', 'nohup', 'time', 'command', 'builtin', 'exec', 'nice', 'caffeinate', 'timeout', 'gtimeout', 'stdbuf', 'chronic', 'setsid'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])

export type WorkStart = { what: string; command: string; runId: string | null }

/** Claude Code flags that run a session without a person: print mode, or a named agent. */
function claudeStarts(args: readonly string[]): boolean {
  return args.some((a) => a === '-p' || a === '--print' || a === '--agent' || a.startsWith('--agent=') || a.startsWith('--print='))
}

function base(word: string): string {
  return word.replace(/^.*\//, '')
}

/** Every command in a shell line that starts new agent work, with the LOOMWRIGHT_RUN_ID it runs
 *  under (an `X=… cmd` or `env X=…` prefix, else the session's own). Recurses into `bash -c`
 *  bodies and command substitutions. Pure text: nothing is run. */
export function findWorkStarts(line: string, sessionRunId: string | null, depth = 0): WorkStart[] {
  if (depth > 3) return []
  const out: WorkStart[] = []
  const extracted = extractSubstitutions(line)
  const text = extracted ? extracted.line : line
  for (const sub of extracted?.subs ?? []) out.push(...findWorkStarts(sub.inner, sessionRunId, depth + 1))
  for (const command of parseShell(text).commands) {
    const words = command.words
    let i = 0
    let runId: string | null = sessionRunId
    const assign = (word: string) => {
      const name = word.slice(0, word.indexOf('='))
      if (name === RUN_ID_ENV) runId = word.slice(word.indexOf('=') + 1).replace(/^['"]|['"]$/g, '') || null
    }
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) assign(words[i++])
    for (;;) {
      const w = base(words[i] ?? '')
      if (w === 'env') {
        i += 1
        while (i < words.length && (words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
          if (words[i] === '-i' || words[i] === '--ignore-environment') runId = null
          if (words[i] === '-u' && words[i + 1] === RUN_ID_ENV) runId = null
          if (/^[A-Za-z_]/.test(words[i])) assign(words[i])
          i += words[i] === '-u' ? 2 : 1
        }
      } else if (WRAPPERS.has(w)) {
        i += 1
        while (i < words.length && words[i].startsWith('-')) i += ['-u', '-g', '-n', '-s', '-k'].includes(words[i]) ? 2 : 1
        if (w === 'timeout' || w === 'gtimeout') i += 1
      } else break
    }
    const rest = words.slice(i)
    const program = base(rest[0] ?? '')
    const args = rest.slice(1)
    const shown = rest.join(' ').slice(0, 200)
    if (SHELLS.has(program)) {
      const c = args.indexOf('-c')
      if (c >= 0 && args[c + 1]) {
        out.push(...findWorkStarts(args[c + 1], runId, depth + 1))
        continue
      }
      const script = args.find((a) => !a.startsWith('-'))
      if (script && (LOOMWRIGHT_ENTRY_SCRIPTS as readonly string[]).includes(base(script))) out.push({ what: `Loomwright ${base(script)}`, command: shown, runId })
      continue
    }
    if ((LOOMWRIGHT_ENTRY_SCRIPTS as readonly string[]).includes(program)) {
      out.push({ what: `Loomwright ${program}`, command: shown, runId })
    } else if (program === 'claude' && claudeStarts(args)) {
      out.push({ what: 'a new claude session', command: shown, runId })
    } else if (program === 'orca') {
      const positional = args.filter((a) => !a.startsWith('-'))
      if (positional[0] === 'orchestration' && positional[1] === 'worker-start') out.push({ what: 'an orchestration worker', command: shown, runId })
      else if ((positional[0] === 'automations' || positional[0] === 'automation') && positional[1] === 'run') out.push({ what: 'an automation run', command: shown, runId })
    }
  }
  return out
}

/** The work starts in `line` that are NEW work: not carrying the session's own run id (Q1). */
export function newWorkStarts(line: string, env: Env): WorkStart[] {
  const own = (env[RUN_ID_ENV] ?? '').trim() || null
  return findWorkStarts(line, own).filter((s) => !own || s.runId !== own)
}

// --- Gate answers ------------------------------------------------------------------------------

export type GateInput = {
  now: number
  state: BudgetState | null | string
  settings: BudgetSettings
}

export type PromptGate =
  | { action: 'allow'; message: null }
  | { action: 'warn'; message: string; once: string }
  | { action: 'block'; reason: string }

/** The Claude Code UserPromptSubmit gate (S3, S7). `firstPrompt`: no turn has run in this session. */
export function promptGate(input: GateInput & { env: Env; firstPrompt: boolean }): PromptGate {
  if (budgetOff(input.env)) return { action: 'allow', message: null }
  const kind = unattendedKind(input.env)
  const attended = kind === null
  const newWork = attended ? true : promptIsNewWork(kind, input.env, input.firstPrompt)
  const decision = decide({ now: input.now, state: input.state, settings: input.settings, kind: newWork ? 'new-work' : 'tool', attended })
  if (decision.verdict === 'allow-stale') return { action: 'warn', message: `Loomwright budget: ${decision.warning}`, once: 'stale' }
  if (decision.verdict === 'pause') return { action: 'block', reason: pauseText(decision, kind) }
  if (decision.verdict === 'warn') {
    return { action: 'warn', message: `Loomwright budget: ${decision.reason}. Your own prompts still run; new unattended work is paused.`, once: `over-${decision.binding}` }
  }
  return { action: 'allow', message: null }
}

export function pauseText(decision: BudgetDecision, kind: UnattendedKind | null): string {
  return (
    `Loomwright budget: ${decision.reason}. This ${kind ?? 'unattended'} session's new work is paused; ` +
    'work already running finishes. The owner can raise the cap in Orca → Settings → Loomwright, or ' +
    'start the session with LOOMWRIGHT_BUDGET=off (docs/BUDGET.md).'
  )
}

/** The PreToolUse / agent.tool.before gate (S3): only a command that starts new work, run by an
 *  unattended session, can be refused; every other tool call is a running step. Reads the cache
 *  only when the command starts work (the caller passes a thunk). */
export function toolGate(input: { env: Env; command: string; read: () => GateInput }): { deny: string } | null {
  if (budgetOff(input.env)) return null
  const kind = unattendedKind(input.env)
  if (kind === null) return null
  const starts = newWorkStarts(input.command, input.env)
  if (starts.length === 0) return null
  const { now, state, settings } = input.read()
  const decision = decide({ now, state, settings, kind: 'new-work', attended: false })
  if (decision.verdict !== 'pause') return null
  return { deny: `${pauseText(decision, kind)} Refused: ${starts[0].what} (\`${starts[0].command}\`).` }
}

/** What Orca's agent.prompt.before carries: a dispatch that starts a worker begins with Orca's
 *  worker preamble; a reply into a running worker does not. */
export function isWorkerDispatch(prompt: string): boolean {
  return /You are a dispatched worker\./.test(prompt) || /^=== TASK ===$/m.test(prompt)
}

/** Whether an Orca-submitted terminal prompt starts new work (S3, D4): a worker dispatch, an
 *  automation's own prompt (matched against `automation.list`), or any prompt to a terminal
 *  launched with the unattended marker. A reply into a running worker, an issue or task prompt
 *  the owner started, and `orca terminal send` text are not. */
export function terminalPromptIsNewWork(p: {
  inputKind: 'driving' | 'orchestration' | 'launch'
  prompt: string
  automationPrompts: readonly string[]
  launchedUnattended: boolean
  promptsSeen: number
}): { newWork: boolean; why: string } {
  if (p.inputKind === 'orchestration') {
    return isWorkerDispatch(p.prompt) ? { newWork: true, why: 'an orchestration worker dispatch' } : { newWork: false, why: 'a reply into a running worker' }
  }
  if (p.inputKind === 'launch') {
    const text = p.prompt.trim()
    if (text && p.automationPrompts.some((a) => a.trim() === text)) return { newWork: true, why: 'an automation run' }
    if (p.launchedUnattended && p.promptsSeen === 0) return { newWork: true, why: 'an unattended launch' }
    return { newWork: false, why: 'a launch prompt the owner started' }
  }
  return { newWork: false, why: 'text sent to a running agent' }
}
