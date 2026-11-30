"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logTargetOf = logTargetOf;
exports.storeLogFile = storeLogFile;
exports.fileLogWriter = fileLogWriter;
// Appends one entry to the handoff log (src/handoff-log.ts) in the plugin's store folder, the one
// src/store-path.ts resolves (the same one merge-step reads and the Work panel shows,
// docs/PROJECTS.md). Only the bot CLIs call it: handoff-step.js, reply-step.js, merge-step.js and
// claim-step.js. When the store is the installed plugin's and Orca has not made its folder yet,
// the folder is made here (Orca writes storage.json into it on the first panel save). When the
// store is ambiguous or there is none, nothing is written and the result says why: never into a
// guessed folder, so never into a stale `local.` dev store while an install is recorded.
const node_fs_1 = require("node:fs");
const handoff_log_1 = require("../../src/handoff-log");
const store_path_1 = require("../../src/store-path");
const NO_STORE = 'no Loomwright plugin store on this machine, so the Work panel will not show this';
/** The log's target for a resolved store. Only the installed plugin's folder is ever made here. */
function logTargetOf(resolution, exists = node_fs_1.existsSync) {
    if (!resolution.ok)
        return { file: null, note: resolution.how === 'none' ? NO_STORE : `handoff log not written: ${resolution.message}` };
    const file = `${resolution.dir}/${handoff_log_1.HANDOFF_LOG_FILE}`;
    if (exists(resolution.dir))
        return { file };
    if (resolution.how === 'installed')
        return { file, mkdir: resolution.dir };
    return { file: null, note: `handoff log not written: the store folder ${resolution.dir} does not exist` };
}
/** The log's target on this machine. `storeOverride` (merge-step's and claim-step's
 *  `--store <storage.json>`, for tests) puts it beside that file instead, only when it exists. */
function storeLogFile(storeOverride) {
    if (storeOverride) {
        if (!(0, node_fs_1.existsSync)(storeOverride))
            return { file: null, note: `handoff log not written: --store ${storeOverride} does not exist` };
        const cut = storeOverride.replace(/\\/g, '/').lastIndexOf('/');
        return { file: `${cut < 0 ? '.' : storeOverride.slice(0, cut)}/${handoff_log_1.HANDOFF_LOG_FILE}` };
    }
    return logTargetOf((0, store_path_1.resolveStoreOnDisk)(process.env));
}
function fileLogWriter(target, append = node_fs_1.appendFileSync, mkdir = (path) => void (0, node_fs_1.mkdirSync)(path, { recursive: true, mode: 0o700 })) {
    const t = typeof target === 'string' ? { file: target } : target ?? { file: null, note: NO_STORE };
    return (entry) => {
        if (t.file === null)
            return { written: false, file: null, note: t.note };
        try {
            if (t.mkdir)
                mkdir(t.mkdir);
            // One write of one line: O_APPEND keeps concurrent writers' lines whole.
            append(t.file, `${(0, handoff_log_1.formatLogEntry)(entry)}\n`);
            return { written: true, file: t.file };
        }
        catch (error) {
            return { written: false, file: t.file, note: `handoff log not written: ${String(error.message).split('\n')[0]}` };
        }
    };
}
