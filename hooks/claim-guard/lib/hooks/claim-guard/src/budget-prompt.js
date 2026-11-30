"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Entry point Claude Code runs for each UserPromptSubmit: budget-prompt-core.ts decides
// (docs/BUDGET.md "Enforcement"). Any error prints nothing, so the prompt runs (fails open).
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const budget_prompt_core_1 = require("./budget-prompt-core");
function main() {
    try {
        const out = (0, budget_prompt_core_1.runPromptHook)((0, node_fs_1.readFileSync)(0, 'utf8'), process.env, (0, node_os_1.homedir)(), Date.now());
        if (out)
            process.stdout.write(`${out}\n`);
    }
    catch {
        // Fail open: print nothing.
    }
}
main();
