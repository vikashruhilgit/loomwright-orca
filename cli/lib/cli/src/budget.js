"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// `node cli/lib/cli/src/budget.js <fit|estimate|status|record|plan> [flags]`: the daily usage
// budget's query contract for planners (docs/BUDGET.md; budget-core.ts has the commands).
// Reads the plugin store the one resolver picks (src/store-path.ts; LOOMWRIGHT_GUARD_STORE for
// tests and the owner), the session transcripts under `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`
// (LOOMWRIGHT_BUDGET_TRANSCRIPTS overrides, for tests), and the clock. It spawns nothing: no
// `claude`, no API, no network; only record / plan write, and only to the history file.
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const store_path_1 = require("../../src/store-path");
const budget_core_1 = require("./budget-core");
function storeLocation() {
    const r = (0, store_path_1.resolveStoreOnDisk)(process.env);
    if (!r.ok)
        return { dir: null, note: r.message };
    if ((0, node_fs_1.existsSync)(r.dir))
        return { dir: r.dir };
    // The installed plugin's folder before Orca's first write to it: make it on a write only.
    return r.how === 'installed' ? { dir: r.dir, mkdir: true } : { dir: null, note: `the store folder ${r.dir} does not exist` };
}
function list(dir) {
    try {
        return (0, node_fs_1.readdirSync)(dir);
    }
    catch {
        return [];
    }
}
function mtime(path) {
    try {
        return (0, node_fs_1.statSync)(path).mtimeMs;
    }
    catch {
        return 0;
    }
}
/** `<root>/<project>/<session>.jsonl` and `<root>/<project>/<session>/subagents/*.jsonl`. */
function transcriptFiles(root, keep) {
    const out = [];
    for (const project of list(root)) {
        const dir = `${root}/${project}`;
        for (const entry of list(dir)) {
            if (entry.endsWith('.jsonl')) {
                if (keep(dir, `${dir}/${entry}`, entry.slice(0, -'.jsonl'.length)))
                    out.push(`${dir}/${entry}`);
            }
            else {
                const sub = `${dir}/${entry}/subagents`;
                for (const file of list(sub))
                    if (file.endsWith('.jsonl') && keep(dir, `${sub}/${file}`, entry))
                        out.push(`${sub}/${file}`);
            }
        }
    }
    return out;
}
function realDeps() {
    const root = process.env.LOOMWRIGHT_BUDGET_TRANSCRIPTS || `${process.env.CLAUDE_CONFIG_DIR || `${(0, node_os_1.homedir)()}/.claude`}/projects`;
    return {
        now: () => Date.now(),
        store: storeLocation(),
        readText: (path) => {
            try {
                return (0, node_fs_1.readFileSync)(path, 'utf8');
            }
            catch {
                return null;
            }
        },
        append: (path, data) => (0, node_fs_1.appendFileSync)(path, data),
        mkdir: (path) => void (0, node_fs_1.mkdirSync)(path, { recursive: true, mode: 0o700 }),
        sessionFiles: (id) => transcriptFiles(root, (_dir, _file, session) => session === id),
        transcriptsSince: (since) => transcriptFiles(root, (_dir, file) => mtime(file) >= since)
    };
}
const result = (0, budget_core_1.runBudget)(process.argv.slice(2), realDeps());
if (result.stderr)
    process.stderr.write(result.stderr);
if (result.stdout)
    process.stdout.write(`${JSON.stringify(result.stdout)}\n`);
process.exitCode = result.exit;
