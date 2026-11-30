// Entry point Claude Code runs for each UserPromptSubmit: budget-prompt-core.ts decides
// (docs/BUDGET.md "Enforcement"). Any error prints nothing, so the prompt runs (fails open).
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { runPromptHook } from './budget-prompt-core'

declare const process: {
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
}

function main(): void {
  try {
    const out = runPromptHook(readFileSync(0, 'utf8'), process.env, homedir(), Date.now())
    if (out) process.stdout.write(`${out}\n`)
  } catch {
    // Fail open: print nothing.
  }
}

main()
