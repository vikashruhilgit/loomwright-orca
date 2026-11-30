// `node cli/lib/cli/src/budget.js <fit|estimate|status|record|plan> [flags]`: the daily usage
// budget's query contract for planners (docs/BUDGET.md; budget-core.ts has the commands).
// Reads the plugin store the one resolver picks (src/store-path.ts; LOOMWRIGHT_GUARD_STORE for
// tests and the owner), the session transcripts under `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`
// (LOOMWRIGHT_BUDGET_TRANSCRIPTS overrides, for tests), and the clock (budget-fs.ts). It spawns
// nothing: no `claude`, no API, no network; only record / plan write, and only to the history.
import { nodeBudgetDeps } from './budget-fs'
import { runBudget } from './budget-core'

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}

const result = runBudget(process.argv.slice(2), nodeBudgetDeps(process.env))
if (result.stderr) process.stderr.write(result.stderr)
if (result.stdout) process.stdout.write(`${JSON.stringify(result.stdout)}\n`)
process.exitCode = result.exit
