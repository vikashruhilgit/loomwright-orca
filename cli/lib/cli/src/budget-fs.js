"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.storeLocation = storeLocation;
exports.transcriptFiles = transcriptFiles;
exports.transcriptsRoot = transcriptsRoot;
exports.nodeBudgetDeps = nodeBudgetDeps;
// The `budget` CLI's reads and writes on this machine, shared with the plugin worker (which records
// `worker` lines with the same code): the plugin store the one resolver picks, the Claude Code
// transcripts, and the clock. No child process, no network.
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const store_path_1 = require("../../src/store-path");
function storeLocation(env) {
    const r = (0, store_path_1.resolveStoreOnDisk)(env);
    if (!r.ok)
        return { dir: null, note: r.message };
    if ((0, node_fs_1.existsSync)(r.dir))
        return { dir: r.dir };
    // The installed plugin's folder before Orca's first write to it: made on a write only.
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
                if (keep(`${dir}/${entry}`, entry.slice(0, -'.jsonl'.length)))
                    out.push(`${dir}/${entry}`);
            }
            else {
                const sub = `${dir}/${entry}/subagents`;
                for (const file of list(sub))
                    if (file.endsWith('.jsonl') && keep(`${sub}/${file}`, entry))
                        out.push(`${sub}/${file}`);
            }
        }
    }
    return out;
}
/** Where Claude Code keeps transcripts: LOOMWRIGHT_BUDGET_TRANSCRIPTS (tests), else
 *  `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`. */
function transcriptsRoot(env) {
    return env.LOOMWRIGHT_BUDGET_TRANSCRIPTS || `${env.CLAUDE_CONFIG_DIR || `${(0, node_os_1.homedir)()}/.claude`}/projects`;
}
function nodeBudgetDeps(env, store = storeLocation(env)) {
    const root = transcriptsRoot(env);
    return {
        now: () => Date.now(),
        store,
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
        sessionFiles: (id) => transcriptFiles(root, (_file, session) => session === id),
        transcriptsSince: (since) => transcriptFiles(root, (file) => mtime(file) >= since)
    };
}
