"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.orcaCli = orcaCli;
exports.listBots = listBots;
// Runs the `orca` CLI, for what the plugin host API does not offer: in the worker, only
// `orca bot list --json` (which bots exist, so setup can adopt the dev bot already serving a
// repo; read-only); in cli/handoff-step, the `orca orchestration send` of the handoff. Orca's
// launch PATH can miss the CLI, so the app bundle's copy is tried next. `configured` replaces the
// candidates (handoff-step's LOOMWRIGHT_ORCA_BIN, for tests).
const node_child_process_1 = require("node:child_process");
const project_1 = require("./project");
const child_env_1 = require("./child-env");
const CANDIDATES = ['orca', '/Applications/Orca.app/Contents/Resources/bin/orca', '/usr/local/bin/orca', '/usr/bin/orca'];
function orcaCli(configured) {
    const candidates = configured ? [configured] : CANDIDATES;
    let resolved = null;
    const runWith = (bin, args) => new Promise((resolve, reject) => {
        (0, node_child_process_1.execFile)(bin, args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024, env: (0, child_env_1.hostChildEnv)() }, (error, stdout, stderr) => {
            if (error) {
                const wrapped = new Error(`orca ${args.slice(0, 2).join(' ')} failed: ${String(stderr || error.message).trim()}`);
                const code = error.code;
                wrapped.enoent = code === 'ENOENT';
                // execFile's `code` is the exit status when the process ran and failed.
                wrapped.exitCode = typeof code === 'number' ? code : null;
                reject(wrapped);
            }
            else
                resolve(String(stdout));
        });
    });
    return async (args) => {
        if (resolved)
            return runWith(resolved, args);
        let last = new Error('orca CLI not found');
        for (const bin of candidates) {
            try {
                const out = await runWith(bin, args);
                resolved = bin;
                return out;
            }
            catch (error) {
                last = error;
                if (!error.enoent)
                    throw error;
            }
        }
        throw last;
    };
}
async function listBots(run) {
    return (0, project_1.parseBotList)(await run(['bot', 'list', '--json']));
}
