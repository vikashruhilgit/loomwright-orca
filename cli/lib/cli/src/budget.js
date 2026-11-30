"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// `node cli/lib/cli/src/budget.js <fit|estimate|status|record|plan> [flags]`: the daily usage
// budget's query contract for planners (docs/BUDGET.md; budget-core.ts has the commands).
// Reads the plugin store the one resolver picks (src/store-path.ts; LOOMWRIGHT_GUARD_STORE for
// tests and the owner), the session transcripts under `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`
// (LOOMWRIGHT_BUDGET_TRANSCRIPTS overrides, for tests), and the clock (budget-fs.ts). It spawns
// nothing: no `claude`, no API, no network; only record / plan write, and only to the history.
const budget_fs_1 = require("./budget-fs");
const budget_core_1 = require("./budget-core");
const result = (0, budget_core_1.runBudget)(process.argv.slice(2), (0, budget_fs_1.nodeBudgetDeps)(process.env));
if (result.stderr)
    process.stderr.write(result.stderr);
if (result.stdout)
    process.stdout.write(`${JSON.stringify(result.stdout)}\n`);
process.exitCode = result.exit;
