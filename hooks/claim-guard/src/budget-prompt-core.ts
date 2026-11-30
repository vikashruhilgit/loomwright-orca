// The Claude Code UserPromptSubmit gate (entry point: budget-prompt.ts) (docs/BUDGET.md "Enforcement";
// requirement S3, S7, D3, D4). Reads the payload on stdin and the budget cache, and prints:
//   {"decision":"block","reason":…}   an unattended session's new work over the cap (the
//                                     documented command-hook shape; `{"ok":false}` blocks nothing)
//   {"systemMessage":…}               the owner over the cap (never blocked, D3), or no fresh
//                                     reading (fail open, S7): at most once per session each
//   nothing                           everything else
// File reads only (and a small per-session note in the temp folder): no network, no `claude`.
// Any error prints nothing, so Claude Code runs the prompt (infrastructure fails open).
//
// Environment (the session's own, as it started): LOOMWRIGHT_UNATTENDED (the marker),
// LOOMWRIGHT_RUN_ID, LOOMWRIGHT_BUDGET=off (the owner's kill switch), LOOMWRIGHT_GUARD_STORE
// (another store: tests, the owner), LOOMWRIGHT_BUDGET_SESSION_DIR (the notes' folder: tests).
import { promptGate } from '../../../src/budget-gate'
import { readBudget, readNote, sessionNoteDir, transcriptHasTurn, writeNote } from './budget-io'

type PromptPayload = { session_id?: unknown; transcript_path?: unknown; prompt?: unknown }

/** The hook's stdout for one payload, or null for nothing. */
export function runPromptHook(payloadText: string, env: Record<string, string | undefined>, home: string, now: number): string | null {
  let payload: PromptPayload
  try {
    payload = JSON.parse(payloadText) as PromptPayload
  } catch {
    return null
  }
  const sessionId = typeof payload.session_id === 'string' && payload.session_id ? payload.session_id : null
  const dir = sessionNoteDir(env)
  const note = sessionId ? readNote(dir, sessionId) : { prompts: 0, warned: [] }
  const firstPrompt = note.prompts === 0 && !transcriptHasTurn(typeof payload.transcript_path === 'string' ? payload.transcript_path : undefined)
  const gate = promptGate({ ...readBudget(env, home, now), env, firstPrompt })
  if (gate.action === 'block') return JSON.stringify({ decision: 'block', reason: gate.reason })
  const next = { prompts: note.prompts + 1, warned: note.warned }
  let out: string | null = null
  if (gate.action === 'warn' && !note.warned.includes(gate.once)) {
    out = JSON.stringify({ systemMessage: gate.message })
    next.warned = [...note.warned, gate.once]
  }
  if (sessionId) writeNote(dir, sessionId, next)
  return out
}
