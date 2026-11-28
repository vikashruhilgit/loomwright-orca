"use strict";
// Adds or removes the claim-guard hook in a Claude Code settings object, idempotently. Pure: the
// install script reads and writes the file (and shows the diff); tests drive this directly.
Object.defineProperty(exports, "__esModule", { value: true });
exports.HOOK_TIMEOUT_SECONDS = exports.TAG = void 0;
exports.hookCommand = hookCommand;
exports.removeHook = removeHook;
exports.addHook = addHook;
exports.serialize = serialize;
exports.parseSettings = parseSettings;
/** Trailing shell comment that marks the hook entry as ours, so install can find and replace
 *  it (a moved checkout or another node) and uninstall can remove exactly it. */
exports.TAG = '# loomwright-claim-guard';
function quote(path) {
    return `'${path.replace(/'/g, `'\\''`)}'`;
}
function hookCommand(node, script) {
    return `${quote(node)} ${quote(script)} ${exports.TAG}`;
}
/** Claude Code's per-hook timeout, in seconds: a few `gh api` reads on a cold cache. */
exports.HOOK_TIMEOUT_SECONDS = 60;
function isObj(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
function isOurs(item) {
    return isObj(item) && typeof item.command === 'string' && item.command.trimEnd().endsWith(exports.TAG);
}
/** A copy of `settings` without any of our hook entries, dropping groups and the PreToolUse
 *  list only when removing ours emptied them. */
function removeHook(settings) {
    const next = JSON.parse(JSON.stringify(settings));
    const hooks = next.hooks;
    if (!isObj(hooks) || !Array.isArray(hooks.PreToolUse))
        return next;
    const groups = [];
    for (const group of hooks.PreToolUse) {
        if (!isObj(group) || !Array.isArray(group.hooks)) {
            groups.push(group);
            continue;
        }
        const items = group.hooks.filter((item) => !isOurs(item));
        if (items.length === group.hooks.length)
            groups.push(group);
        else if (items.length > 0)
            groups.push({ ...group, hooks: items });
    }
    if (groups.length > 0)
        hooks.PreToolUse = groups;
    else
        delete hooks.PreToolUse;
    if (Object.keys(hooks).length === 0)
        delete next.hooks;
    return next;
}
/** `settings` with exactly one claim-guard entry running `command`: a `Bash` PreToolUse group of
 *  its own, appended after the hooks already there. Already installed as-is: unchanged. */
function addHook(settings, command) {
    const hasExactly = (() => {
        const hooks = settings.hooks;
        if (!isObj(hooks) || !Array.isArray(hooks.PreToolUse))
            return false;
        const ours = hooks.PreToolUse.flatMap((group) => isObj(group) && Array.isArray(group.hooks)
            ? group.hooks.filter(isOurs).map((item) => ({ group, item }))
            : []);
        return (ours.length === 1 &&
            ours[0].group.matcher === 'Bash' &&
            isObj(ours[0].item) &&
            ours[0].item.command === command &&
            ours[0].item.timeout === exports.HOOK_TIMEOUT_SECONDS);
    })();
    if (hasExactly)
        return JSON.parse(JSON.stringify(settings));
    const next = removeHook(settings);
    if (!isObj(next.hooks))
        next.hooks = {};
    const hooks = next.hooks;
    if (!Array.isArray(hooks.PreToolUse))
        hooks.PreToolUse = [];
    hooks.PreToolUse.push({
        matcher: 'Bash',
        hooks: [{ type: 'command', command, timeout: exports.HOOK_TIMEOUT_SECONDS }]
    });
    return next;
}
/** How the install script writes the file: two-space JSON and a trailing newline. */
function serialize(settings) {
    return `${JSON.stringify(settings, null, 2)}\n`;
}
function parseSettings(text) {
    if (text.trim() === '')
        return {};
    const parsed = JSON.parse(text);
    if (!isObj(parsed))
        throw new Error('settings file is not a JSON object');
    return parsed;
}
