"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readBudget = readBudget;
exports.readBilling = readBilling;
exports.automationMatcher = automationMatcher;
exports.sessionNoteDir = sessionNoteDir;
exports.readNote = readNote;
exports.writeNote = writeNote;
exports.transcriptHasTurn = transcriptHasTurn;
// The daily usage budget's reads for the Claude Code hook (docs/BUDGET.md "Enforcement"): the
// cache and the settings mirror in the plugin store, and a small per-session note in the temp
// folder (prompts seen, warnings already shown). File reads only: no network, no `claude`, no
// child process. Anything that fails reads as "no reading", which fails open.
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const budget_1 = require("../../../src/budget");
const billing_1 = require("../../../src/billing");
const billing_credit_1 = require("../../../src/billing-credit");
const store_path_1 = require("../../../src/store-path");
function readText(path) {
    try {
        return (0, node_fs_1.readFileSync)(path, 'utf8');
    }
    catch {
        return null;
    }
}
/** The cache and the mirrored settings, from the store the one resolver picks. */
function readBudget(env, home, now = Date.now()) {
    const store = (0, store_path_1.resolveStoreOnDisk)(env, home);
    if (!store.ok)
        return { now, state: `plugin store: ${store.message}`, settings: (0, budget_1.parseSettingsMirror)(null).settings };
    return {
        now,
        state: (0, budget_1.parseBudgetState)(readText(`${store.dir}/${budget_1.BUDGET_STATE_FILE}`)),
        settings: (0, budget_1.parseSettingsMirror)(readText(`${store.dir}/${budget_1.BUDGET_SETTINGS_FILE}`)).settings
    };
}
/** The billing worker's state (which bots are on the key, today's credit spend), or null. */
function readBilling(env, home) {
    const store = (0, store_path_1.resolveStoreOnDisk)(env, home);
    return store.ok ? (0, billing_1.parseBillingState)(readText(`${store.dir}/${billing_1.BILLING_STATE_FILE}`)) : null;
}
/** Whether `text` (a bot prompt after Orca's preamble) is an enabled automation's prompt: its
 *  folded text, in full or its first AUTOMATION_HEAD characters, hashes to one the worker wrote. */
function automationMatcher(hashes) {
    const set = new Set(hashes);
    const sha = (t) => (0, node_crypto_1.createHash)('sha256').update(t, 'utf8').digest('hex');
    return (text) => {
        if (!set.size)
            return false;
        const folded = (0, billing_credit_1.normalizePrompt)(text);
        return set.has(sha(folded)) || set.has(sha(folded.slice(0, billing_credit_1.AUTOMATION_HEAD)));
    };
}
function sessionNoteDir(env) {
    return env.LOOMWRIGHT_BUDGET_SESSION_DIR || `${(0, node_os_1.tmpdir)()}/loomwright-budget`;
}
function noteFile(dir, sessionId) {
    return `${dir}/${sessionId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
}
function readNote(dir, sessionId) {
    const raw = readText(noteFile(dir, sessionId));
    try {
        const n = raw ? JSON.parse(raw) : {};
        return { prompts: typeof n.prompts === 'number' ? n.prompts : 0, warned: Array.isArray(n.warned) ? n.warned.filter((w) => typeof w === 'string') : [] };
    }
    catch {
        return { prompts: 0, warned: [] };
    }
}
function writeNote(dir, sessionId, note) {
    try {
        (0, node_fs_1.mkdirSync)(dir, { recursive: true, mode: 0o700 });
        const file = noteFile(dir, sessionId);
        const tmp = `${file}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
        (0, node_fs_1.writeFileSync)(tmp, JSON.stringify(note), { mode: 0o600 });
        (0, node_fs_1.renameSync)(tmp, file);
    }
    catch {
        // A note that cannot be written only means a warning may show again.
    }
}
/** Whether a turn already ran in this session: its transcript has an assistant line. */
function transcriptHasTurn(path) {
    if (!path)
        return false;
    const text = readText(path);
    return text !== null && text.includes('"type":"assistant"');
}
