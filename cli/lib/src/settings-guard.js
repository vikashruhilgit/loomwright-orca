"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SETTINGS_DENY = exports.PLUGIN_KEY = void 0;
exports.pluginsDataDir = pluginsDataDir;
exports.settingsStoreDir = settingsStoreDir;
exports.touchesSettingsStore = touchesSettingsStore;
exports.isReadOnlyLine = isReadOnlyLine;
exports.settingsWriteDenial = settingsWriteDenial;
exports.settingsLineDenial = settingsLineDenial;
// Keeps agents out of the plugin's own settings store, where each project's merge rule lives
// (src/project.ts). An agent that could edit that store could give its own PRs an auto-merge rule,
// so the store is read-only to agents: the owner changes it through the panel.
//
// The store is Orca's per-plugin data folder, `<Orca user data>/plugins-data/<plugin key>/`
// (`storage.json` holds the projects; `settings.json` and `secrets.json` sit beside it). The key is
// `loomwright-orca`, prefixed by its source when loaded from a folder (`local.loomwright-orca`). On
// macOS that is `~/Library/Application Support/orca/plugins-data/local.loomwright-orca/`. The guard
// matches the `plugins-data/[<source>.]loomwright-orca` part of a path, whatever the root is.
//
// Pure and synchronous, like src/guard.ts: Orca's agent.tool.before hook and the Claude Code
// PreToolUse hook (hooks/claim-guard) both call it. It reads only the tool call, so it is an
// accident guard, not a sandbox: a script that writes the file without naming it is not seen.
const guard_1 = require("./guard");
exports.PLUGIN_KEY = 'loomwright-orca';
/** Orca's `plugins-data` folder, per platform (docs/PROJECTS.md). */
function pluginsDataDir(platform, home, appData) {
    if (platform === 'darwin')
        return `${home}/Library/Application Support/orca/plugins-data`;
    if (platform === 'win32')
        return `${appData ?? `${home}\\AppData\\Roaming`}\\orca\\plugins-data`;
    return `${home}/.config/orca/plugins-data`;
}
/** This plugin's folder among `plugins-data`'s entries: the one holding storage.json first,
 *  else any `[<source>.]loomwright-orca`, else the bare key. */
function settingsStoreDir(dataDir, entries, hasStorage) {
    const sep = dataDir.includes('\\') && !dataDir.includes('/') ? '\\' : '/';
    const ours = entries.filter((e) => e === exports.PLUGIN_KEY || e.endsWith(`.${exports.PLUGIN_KEY}`)).sort();
    const pick = ours.find((e) => hasStorage(`${dataDir}${sep}${e}`)) ?? ours[0] ?? exports.PLUGIN_KEY;
    return `${dataDir}${sep}${pick}`;
}
/** Orca names the folder by the plugin's key: the manifest id, prefixed by where it came from
 *  (`local.loomwright-orca` for a folder or dev load), so any `<source>.` prefix matches too. */
const STORE_RE = new RegExp(`plugins-data/+(?:[A-Za-z0-9_-]+\\.)*${exports.PLUGIN_KEY}(?![A-Za-z0-9_.-])`, 'i');
/** Shell escapes, quotes and Windows separators removed, so `Application\ Support`,
 *  `"…/plugins-data/loomwright-orca"` and `…\plugins-data\loomwright-orca` all match. */
function normalize(text) {
    return text.replace(/\\(?= )/g, '').replace(/["']/g, '').replace(/\\/g, '/');
}
function touchesSettingsStore(text) {
    return STORE_RE.test(normalize(text));
}
/** Programs that only read what they are given, as long as nothing is redirected. */
const READERS = new Set([
    'cat', 'head', 'tail', 'less', 'more', 'ls', 'stat', 'wc', 'jq', 'grep', 'egrep', 'rg', 'file',
    'shasum', 'sha256sum', 'md5', 'md5sum', 'diff', 'cmp', 'od', 'xxd', 'hexdump', 'test', '[',
    'realpath', 'readlink', 'du', 'echo', 'printf', 'true', 'cd', 'pwd'
]);
/** Every simple command is a reader, nothing is redirected into a file, and nothing runs a
 *  command substitution: then the line cannot change the store. Anything else counts as a write. */
function isReadOnlyLine(line) {
    if (line.includes('$(') || line.includes('`') || line.includes('<(') || line.includes('>('))
        return false;
    const withoutHarmless = line.replace(/\d?>&\d/g, ' ').replace(/(?:\d|&)?>>?\s*\/dev\/null/g, ' ');
    if (withoutHarmless.includes('>'))
        return false;
    for (const words of (0, guard_1.splitCommands)(withoutHarmless)) {
        let i = 0;
        while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))
            i += 1;
        const program = (words[i] ?? '').replace(/^.*\//, '');
        if (!program)
            continue;
        if (!READERS.has(program))
            return false;
    }
    return true;
}
/** `orca plugin dev request <dir> project.save|project.remove …`: the owner's panel path, run by
 *  an agent. Settings change only through the panel, so agents are refused this too. */
function requestsSettingsWrite(line) {
    for (const words of (0, guard_1.splitCommands)(line)) {
        const at = words.findIndex((w) => w === 'orca' || w.endsWith('/orca'));
        if (at < 0)
            continue;
        const rest = words.slice(at + 1);
        if (rest[0] === 'plugin' && rest[1] === 'dev' && rest[2] === 'request' && rest.some((w) => /^project\.(save|remove)$/.test(w))) {
            return true;
        }
    }
    return false;
}
/** Tools that cannot change a file. */
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite']);
const SHELL_TOOLS = new Set(['Bash', 'shell', 'exec_command', 'local_shell']);
/** Fields file tools name their target in (Claude Code's Write / Edit / MultiEdit / NotebookEdit,
 *  and the common MCP spellings). Content fields are not read: a doc may mention the path. */
const PATH_KEYS = new Set(['file_path', 'notebook_path', 'path', 'filePath', 'filename', 'target', 'destination', 'source']);
/** The paths a file tool call targets: path fields at any depth, and the file headers of a patch
 *  (`*** Update File: …`, `+++ b/…`). */
function targetPaths(value, out = [], depth = 0) {
    if (depth > 4 || out.length > 200)
        return out;
    if (typeof value === 'string') {
        for (const match of value.matchAll(/^(?:\*\*\* (?:Add|Update|Delete) File:|\*\*\* Move to:|\+\+\+|---) +(.+)$/gm))
            out.push(match[1]);
    }
    else if (Array.isArray(value))
        for (const item of value)
            targetPaths(item, out, depth + 1);
    else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
            if (PATH_KEYS.has(key) && typeof item === 'string')
                out.push(item);
            else
                targetPaths(item, out, depth + 1);
        }
    }
    return out;
}
function commandText(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return null;
    const command = input.command;
    if (typeof command === 'string')
        return command;
    if (Array.isArray(command) && command.every((c) => typeof c === 'string'))
        return command.join(' ');
    return null;
}
exports.SETTINGS_DENY = 'Loomwright settings guard: that would change the plugin\'s own settings store ' +
    `(<Orca user data>/plugins-data/[local.]${exports.PLUGIN_KEY}/), which holds each project's merge rule. Agents may ` +
    'read it but not change it; the owner changes project settings in the Loomwright panel ' +
    '(docs/PROJECTS.md in loomwright-orca).';
/** The deny reason when this tool call would change the settings store, else null. */
function settingsWriteDenial(tool, input) {
    if (!tool || READ_TOOLS.has(tool))
        return null;
    if (SHELL_TOOLS.has(tool)) {
        const line = commandText(input);
        if (line === null)
            return null;
        if (requestsSettingsWrite(line))
            return exports.SETTINGS_DENY;
        if (!touchesSettingsStore(line))
            return null;
        return isReadOnlyLine(line) ? null : exports.SETTINGS_DENY;
    }
    // Write, Edit, MultiEdit, NotebookEdit, apply_patch, MCP file tools…: a target path in the store.
    return targetPaths(input).some(touchesSettingsStore) ? exports.SETTINGS_DENY : null;
}
/** For terminal.send: the text an Orca terminal is about to run. */
function settingsLineDenial(line) {
    return settingsWriteDenial('Bash', { command: line });
}
