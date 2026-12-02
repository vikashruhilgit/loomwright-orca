// The daily usage budget's reads for the Claude Code hook (docs/BUDGET.md "Enforcement"): the
// cache and the settings mirror in the plugin store, and a small per-session note in the temp
// folder (prompts seen, warnings already shown). File reads only: no network, no `claude`, no
// child process. Anything that fails reads as "no reading", which fails open.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { BUDGET_SETTINGS_FILE, BUDGET_STATE_FILE, parseBudgetState, parseSettingsMirror } from '../../../src/budget'
import { BILLING_STATE_FILE, parseBillingState, type BillingState } from '../../../src/billing'
import { AUTOMATION_HEAD, normalizePrompt } from '../../../src/billing-credit'
import type { GateInput } from '../../../src/budget-gate'
import { resolveStoreOnDisk } from '../../../src/store-path'

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The cache and the mirrored settings, from the store the one resolver picks. */
export function readBudget(env: Record<string, string | undefined>, home: string, now: number = Date.now()): GateInput {
  const store = resolveStoreOnDisk(env, home)
  if (!store.ok) return { now, state: `plugin store: ${store.message}`, settings: parseSettingsMirror(null).settings }
  return {
    now,
    state: parseBudgetState(readText(`${store.dir}/${BUDGET_STATE_FILE}`)),
    settings: parseSettingsMirror(readText(`${store.dir}/${BUDGET_SETTINGS_FILE}`)).settings
  }
}

/** The billing worker's state (which bots are on the key, today's credit spend), or null. */
export function readBilling(env: Record<string, string | undefined>, home: string): BillingState | null {
  const store = resolveStoreOnDisk(env, home)
  return store.ok ? parseBillingState(readText(`${store.dir}/${BILLING_STATE_FILE}`)) : null
}

/** Whether `text` (a bot prompt after Orca's preamble) is an enabled automation's prompt: its
 *  folded text, in full or its first AUTOMATION_HEAD characters, hashes to one the worker wrote. */
export function automationMatcher(hashes: readonly string[]): (text: string) => boolean {
  const set = new Set(hashes)
  const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
  return (text) => {
    if (!set.size) return false
    const folded = normalizePrompt(text)
    return set.has(sha(folded)) || set.has(sha(folded.slice(0, AUTOMATION_HEAD)))
  }
}

/** What the prompt hook remembers about one session. */
export type SessionNote = { prompts: number; warned: string[] }

export function sessionNoteDir(env: Record<string, string | undefined>): string {
  return env.LOOMWRIGHT_BUDGET_SESSION_DIR || `${tmpdir()}/loomwright-budget`
}

function noteFile(dir: string, sessionId: string): string {
  return `${dir}/${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`
}

export function readNote(dir: string, sessionId: string): SessionNote {
  const raw = readText(noteFile(dir, sessionId))
  try {
    const n = raw ? (JSON.parse(raw) as Partial<SessionNote>) : {}
    return { prompts: typeof n.prompts === 'number' ? n.prompts : 0, warned: Array.isArray(n.warned) ? n.warned.filter((w) => typeof w === 'string') : [] }
  } catch {
    return { prompts: 0, warned: [] }
  }
}

export function writeNote(dir: string, sessionId: string, note: SessionNote): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = noteFile(dir, sessionId)
    const tmp = `${file}.${Date.now()}.${Math.random().toString(36).slice(2)}`
    writeFileSync(tmp, JSON.stringify(note), { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    // A note that cannot be written only means a warning may show again.
  }
}

/** Whether a turn already ran in this session: its transcript has an assistant line. */
export function transcriptHasTurn(path: string | undefined): boolean {
  if (!path) return false
  const text = readText(path)
  return text !== null && text.includes('"type":"assistant"')
}
