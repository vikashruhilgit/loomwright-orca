"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LOCK_FILE = exports.STORE_FILE = void 0;
exports.isOurKey = isOurKey;
exports.installedKeys = installedKeys;
exports.resolveStore = resolveStore;
exports.resolveStoreOnDisk = resolveStoreOnDisk;
exports.storeDirOrThrow = storeDirOrThrow;
// Where this plugin's store folder is: the one resolver the worker, the bot CLIs (merge-step,
// claim-step, handoff-step, reply-step) and the Claude Code hook all use (docs/PROJECTS.md, "Which
// folder"). The store holds storage.json (each project's settings), the handoff log and push
// approvals, so every reader and writer has to agree on it.
//
// Orca keeps a plugin's data in `<Orca user data>/plugins-data/<pluginKey>/`, where the plugin
// key is `<source>.<manifest id>`: `vikashruhilgit.loomwright-orca` for the install from
// GitHub, `local.loomwright-orca` for a folder or dev load. Orca's install record,
// `<Orca user data>/plugins/plugins.lock.json`, lists installed plugins by that key; dev loads
// are not in it. A Mac that has run both has both folders, and the `local.` one goes stale once
// the install is used, so the order is:
//
// 1. `LOOMWRIGHT_GUARD_STORE` (a storage.json path): explicit beats discovered. Agents are
//    refused setting or unsetting it (src/settings-guard.ts), so it stays an owner and test tool.
// 2. The installed plugin's folder, from plugins.lock.json, whether or not Orca has made it yet
//    (Orca makes it on the plugin's first storage write). A non-`local.` install wins over a
//    `local.` one; two installs of this plugin is ambiguous.
// 3. With no install recorded: the single `[<source>.]loomwright-orca` folder holding
//    storage.json (a dev load).
// 4. Otherwise none, or ambiguous: the caller fails with `message`, never guesses.
//
// Limit: the lock file does not record whether a plugin is disabled (Orca keeps that in its
// settings database), so a disabled install still wins here. Set LOOMWRIGHT_GUARD_STORE to work
// against a dev load while a disabled install is present.
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const settings_guard_1 = require("./settings-guard");
exports.STORE_FILE = 'storage.json';
exports.LOCK_FILE = 'plugins.lock.json';
/** `<source>.loomwright-orca` or the bare key. */
function isOurKey(key) {
    return key === settings_guard_1.PLUGIN_KEY || new RegExp(`^[A-Za-z0-9_-]+\\.${settings_guard_1.PLUGIN_KEY}$`).test(key);
}
function isLocalKey(key) {
    return key.startsWith('local.');
}
function sepOf(dir) {
    return dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
}
/** The keys of this plugin that Orca's lock file records as installed, or an error string. */
function installedKeys(lockText) {
    if (lockText === null)
        return [];
    let lock;
    try {
        lock = JSON.parse(lockText);
    }
    catch (error) {
        return `not JSON (${String(error.message).split('\n')[0]})`;
    }
    const plugins = lock?.plugins;
    if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins))
        return 'no "plugins" object';
    return Object.entries(plugins)
        .filter(([key, value]) => isOurKey(key) && value?.source?.kind !== 'bundled')
        .map(([key]) => key)
        .sort();
}
function resolveStore(input) {
    const sep = sepOf(input.dataDir);
    const at = (key) => `${input.dataDir}${sep}${key}`;
    const env = input.envStore?.trim();
    if (env) {
        const cut = Math.max(env.lastIndexOf('/'), env.lastIndexOf('\\'));
        return { ok: true, how: 'env', dir: cut < 0 ? '.' : env.slice(0, cut) || '/', file: env, pluginKey: null };
    }
    const installed = installedKeys(input.lockText);
    if (typeof installed === 'string') {
        return {
            ok: false,
            how: 'ambiguous',
            message: `Orca's install record ${input.lockPath} is unreadable (${installed}), so which ${settings_guard_1.PLUGIN_KEY} store is live ` +
                'is unknown. Not guessing; the owner can set LOOMWRIGHT_GUARD_STORE to the store file.'
        };
    }
    const nonLocal = installed.filter((k) => !isLocalKey(k));
    const pick = nonLocal.length > 0 ? nonLocal : installed;
    if (pick.length === 1) {
        const dir = at(pick[0]);
        return { ok: true, how: 'installed', dir, file: `${dir}${sep}${exports.STORE_FILE}`, pluginKey: pick[0] };
    }
    if (pick.length > 1) {
        return {
            ok: false,
            how: 'ambiguous',
            message: `Orca's install record ${input.lockPath} lists ${pick.join(' and ')}: more than one install of ${settings_guard_1.PLUGIN_KEY}, ` +
                'so which store is live is unknown. Not guessing; uninstall one, or the owner sets LOOMWRIGHT_GUARD_STORE.'
        };
    }
    const stored = input.entries.filter(isOurKey).sort().filter((key) => input.hasStorage(at(key)));
    if (stored.length === 1) {
        const dir = at(stored[0]);
        return { ok: true, how: 'single', dir, file: `${dir}${sep}${exports.STORE_FILE}`, pluginKey: stored[0] };
    }
    if (stored.length > 1) {
        return {
            ok: false,
            how: 'ambiguous',
            message: `${stored.map(at).join(' and ')} each hold ${exports.STORE_FILE} and no install of ${settings_guard_1.PLUGIN_KEY} is recorded in ` +
                `${input.lockPath}, so which store is live is unknown. Not guessing; the owner sets LOOMWRIGHT_GUARD_STORE.`
        };
    }
    return {
        ok: false,
        how: 'none',
        message: `no ${settings_guard_1.PLUGIN_KEY} store on this machine: no install in ${input.lockPath}, and no ` +
            `${input.dataDir}${sep}[<source>.]${settings_guard_1.PLUGIN_KEY} folder holds ${exports.STORE_FILE}`
    };
}
/** The resolver on this machine's real files. */
function resolveStoreOnDisk(env, home = (0, node_os_1.homedir)()) {
    const root = (0, settings_guard_1.orcaDataDir)((0, node_os_1.platform)(), home, env.APPDATA);
    const sep = sepOf(root);
    const dataDir = `${root}${sep}plugins-data`;
    const lockPath = `${root}${sep}plugins${sep}${exports.LOCK_FILE}`;
    let lockText = null;
    if ((0, node_fs_1.existsSync)(lockPath)) {
        try {
            lockText = (0, node_fs_1.readFileSync)(lockPath, 'utf8');
        }
        catch (error) {
            lockText = `<unreadable: ${String(error.message).split('\n')[0]}>`;
        }
    }
    let entries = [];
    try {
        entries = (0, node_fs_1.readdirSync)(dataDir);
    }
    catch {
        entries = []; // No plugins-data yet: Orca makes it on the first write.
    }
    return resolveStore({
        dataDir,
        lockPath,
        envStore: env.LOOMWRIGHT_GUARD_STORE,
        lockText,
        entries,
        hasStorage: (dir) => (0, node_fs_1.existsSync)(`${dir}${sep}${exports.STORE_FILE}`)
    });
}
/** The store folder, or a thrown Error carrying the resolver's message. */
function storeDirOrThrow(resolution) {
    if (!resolution.ok)
        throw new Error(`Loomwright store: ${resolution.message}`);
    return resolution.dir;
}
