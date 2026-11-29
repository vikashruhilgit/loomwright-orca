"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.storeLogFile = storeLogFile;
exports.fileLogWriter = fileLogWriter;
// Appends one entry to the handoff log (src/handoff-log.ts) in the plugin's store folder: the
// folder that holds storage.json (the same one merge-step reads, docs/PROJECTS.md). Only the bot
// CLIs call it: handoff-step.js, reply-step.js, merge-step.js and claim-step.js. The folder is Orca's; when it does not exist (the
// plugin never stored anything on this machine) nothing is written and the result says so,
// rather than creating a folder Orca would not read.
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const handoff_log_1 = require("../../src/handoff-log");
const settings_guard_1 = require("../../src/settings-guard");
/** The log file in this machine's store folder, or null when that folder does not exist.
 *  `storeOverride` (merge-step's and claim-step's `--store <storage.json>`, for tests) puts it
 *  beside that file instead, and only when that file exists. */
function storeLogFile(storeOverride) {
    if (storeOverride) {
        if (!(0, node_fs_1.existsSync)(storeOverride))
            return null;
        const cut = storeOverride.replace(/\\/g, '/').lastIndexOf('/');
        return `${cut < 0 ? '.' : storeOverride.slice(0, cut)}/${handoff_log_1.HANDOFF_LOG_FILE}`;
    }
    const dataDir = (0, settings_guard_1.pluginsDataDir)((0, node_os_1.platform)(), (0, node_os_1.homedir)(), process.env.APPDATA);
    let entries = [];
    try {
        entries = (0, node_fs_1.readdirSync)(dataDir);
    }
    catch {
        return null;
    }
    const dir = (0, settings_guard_1.settingsStoreDir)(dataDir, entries, (d) => (0, node_fs_1.existsSync)(`${d}/storage.json`));
    return (0, node_fs_1.existsSync)(dir) ? `${dir}/${handoff_log_1.HANDOFF_LOG_FILE}` : null;
}
function fileLogWriter(file, append = node_fs_1.appendFileSync) {
    return (entry) => {
        if (!file)
            return { written: false, file: null, note: 'no Loomwright plugin store on this machine, so the Work panel will not show this' };
        try {
            // One write of one line: O_APPEND keeps concurrent writers' lines whole.
            append(file, `${(0, handoff_log_1.formatLogEntry)(entry)}\n`);
            return { written: true, file };
        }
        catch (error) {
            return { written: false, file, note: `handoff log not written: ${String(error.message).split('\n')[0]}` };
        }
    };
}
