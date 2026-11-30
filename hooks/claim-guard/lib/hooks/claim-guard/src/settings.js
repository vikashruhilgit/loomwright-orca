"use strict";
// Adds or removes the claim-guard hook in a Claude Code settings object, idempotently. Pure: the
// install script reads and writes the file (and shows the diff); tests drive this directly.
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROMPT_TIMEOUT_SECONDS = exports.PROMPT_TAG = exports.HOOK_TIMEOUT_SECONDS = exports.MATCHER = exports.TAG = void 0;
exports.hookCommand = hookCommand;
exports.removeHook = removeHook;
exports.addHook = addHook;
exports.serialize = serialize;
exports.parseSettings = parseSettings;
exports.promptHookCommand = promptHookCommand;
exports.removePromptHook = removePromptHook;
exports.addPromptHook = addPromptHook;
exports.hasPromptHook = hasPromptHook;
/** Trailing shell comment that marks the hook entry as ours, so install can find and replace
 *  it (a moved checkout or another node) and uninstall can remove exactly it. */
exports.TAG = '# loomwright-claim-guard';
function quote(path) {
    return `'${path.replace(/'/g, `'\\''`)}'`;
}
function hookCommand(node, script) {
    return `${quote(node)} ${quote(script)} ${exports.TAG}`;
}
/** The tools the hook sees: Bash for PR writes and settings-store writes, the file tools for
 *  settings-store writes (src/settings-guard.ts). A regex, as Claude Code matches it. */
exports.MATCHER = 'Bash|Write|Edit|MultiEdit|NotebookEdit';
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
/** `settings` with exactly one claim-guard entry running `command`: a `MATCHER` PreToolUse group of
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
            ours[0].group.matcher === exports.MATCHER &&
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
        matcher: exports.MATCHER,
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
// --- The daily usage budget's UserPromptSubmit entry (docs/BUDGET.md "Enforcement") ------------
/** Marks the budget's prompt hook entry as ours, as TAG does the PreToolUse one. */
exports.PROMPT_TAG = '# loomwright-budget-prompt';
/** The prompt hook reads two small files; a short timeout keeps a hung disk from holding a prompt. */
exports.PROMPT_TIMEOUT_SECONDS = 10;
function promptHookCommand(node, script) {
    return `${quote(node)} ${quote(script)} ${exports.PROMPT_TAG}`;
}
function isOurPrompt(item) {
    return isObj(item) && typeof item.command === 'string' && item.command.trimEnd().endsWith(exports.PROMPT_TAG);
}
/** A copy of `settings` without our UserPromptSubmit entry. */
function removePromptHook(settings) {
    const next = JSON.parse(JSON.stringify(settings));
    const hooks = next.hooks;
    if (!isObj(hooks) || !Array.isArray(hooks.UserPromptSubmit))
        return next;
    const groups = [];
    for (const group of hooks.UserPromptSubmit) {
        if (!isObj(group) || !Array.isArray(group.hooks)) {
            groups.push(group);
            continue;
        }
        const items = group.hooks.filter((item) => !isOurPrompt(item));
        if (items.length === group.hooks.length)
            groups.push(group);
        else if (items.length > 0)
            groups.push({ ...group, hooks: items });
    }
    if (groups.length > 0)
        hooks.UserPromptSubmit = groups;
    else
        delete hooks.UserPromptSubmit;
    if (Object.keys(hooks).length === 0)
        delete next.hooks;
    return next;
}
/** `settings` with exactly one budget prompt entry running `command`, in a group of its own after
 *  any UserPromptSubmit hooks already there (other people's are kept). As-is: unchanged. */
function addPromptHook(settings, command) {
    const hooks = settings.hooks;
    const ours = isObj(hooks) && Array.isArray(hooks.UserPromptSubmit)
        ? hooks.UserPromptSubmit.flatMap((group) => (isObj(group) && Array.isArray(group.hooks) ? group.hooks.filter(isOurPrompt) : []))
        : [];
    if (ours.length === 1 && isObj(ours[0]) && ours[0].command === command && ours[0].timeout === exports.PROMPT_TIMEOUT_SECONDS) {
        return JSON.parse(JSON.stringify(settings));
    }
    const next = removePromptHook(settings);
    if (!isObj(next.hooks))
        next.hooks = {};
    const h = next.hooks;
    if (!Array.isArray(h.UserPromptSubmit))
        h.UserPromptSubmit = [];
    h.UserPromptSubmit.push({ hooks: [{ type: 'command', command, timeout: exports.PROMPT_TIMEOUT_SECONDS }] });
    return next;
}
/** Whether `settings` runs the budget's prompt hook (the panel's "not installed" check). */
function hasPromptHook(settings) {
    const hooks = settings.hooks;
    return isObj(hooks) && Array.isArray(hooks.UserPromptSubmit) && hooks.UserPromptSubmit.some((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(isOurPrompt));
}
