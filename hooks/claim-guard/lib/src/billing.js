"use strict";
// Billing source per bot (docs/BUDGET.md "Billing source per bot"; requirement S13, D13): bot chats
// on an API key through a plugin-written `apiKeyHelper`, everything else on the subscription.
// Pure: no I/O, no Node or Orca import (billing.test.ts checks), so the worker's writer
// (src/billing-worker.ts) and the hook read the same rules.
//
// The key itself never passes through this file: the helper command prints it to Claude Code; the
// worker's helper test (src/billing-node.ts) checks only its shape and that the API accepts it, and
// keeps neither. `redactKeys` scrubs any text that is shown or logged, as a second line of defence.
Object.defineProperty(exports, "__esModule", { value: true });
exports.REFUSED_KEY_KINDS = exports.ALWAYS_ALLOW = exports.BILLING_SETTING_KEYS = exports.DEFAULT_BILLING_SETTINGS = exports.BILLING_BACKUP_DIR = exports.BILLING_STATE_FILE = exports.BILLING_WRITES_FILE = exports.OVERRIDING_ENV = exports.MARKER_VALUE = exports.MARKER_NAME = exports.HELPER_COMMAND = exports.DEFAULT_KEYCHAIN = void 0;
exports.helperArgs = helperArgs;
exports.helperCommand = helperCommand;
exports.isPluginHelper = isPluginHelper;
exports.billingSettingsFrom = billingSettingsFrom;
exports.botSource = botSource;
exports.planSettings = planSettings;
exports.currentHelper = currentHelper;
exports.isApiKeyShape = isApiKeyShape;
exports.redactKeys = redactKeys;
exports.writeLine = writeLine;
exports.parseWrites = parseWrites;
exports.lastSetAt = lastSetAt;
exports.parseBillingState = parseBillingState;
exports.botOfCwd = botOfCwd;
/** The Keychain item holding the key: settings (`billingKeychainService`, `billingKeychainAccount`),
 *  by default the existing login-keychain entry another app created (owner decision 2026-12-02,
 *  replacing Q6's new `anthropic-api-key` item). */
exports.DEFAULT_KEYCHAIN = { service: 'loomwright-studio-api-key', account: 'api-key' };
/** A service or account name the helper may name: no spaces or shell characters, since Claude
 *  Code runs the helper through a shell. */
const KEYCHAIN_NAME = /^[A-Za-z0-9._@+-]{1,100}$/;
/** `security`'s arguments that print the key (`-w`: the password only). */
function helperArgs(k) {
    return ['find-generic-password', '-s', k.service, '-a', k.account, '-w'];
}
/** The exact `apiKeyHelper` value the plugin writes. Absolute path: no PATH lookup. */
function helperCommand(k) {
    return `/usr/bin/security ${helperArgs(k).join(' ')}`;
}
/** The helper for the default item (tests, docs). */
exports.HELPER_COMMAND = helperCommand(exports.DEFAULT_KEYCHAIN);
/** A helper value the plugin wrote, for this or an earlier item: the only kind it ever replaces
 *  or removes. */
function isPluginHelper(value) {
    return typeof value === 'string' && /^\/usr\/bin\/security find-generic-password -s [A-Za-z0-9._@+-]{1,100}(?: -a [A-Za-z0-9._@+-]{1,100})? -w$/.test(value);
}
/** The unattended marker every bot's settings `env` gets (Q1), so the budget's prompt gate knows
 *  bot sessions (docs/BUDGET.md "Enforcement"). */
exports.MARKER_NAME = 'LOOMWRIGHT_UNATTENDED';
exports.MARKER_VALUE = 'bot';
/** Env names that silently win over `apiKeyHelper` in Claude Code's precedence (S13). */
exports.OVERRIDING_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
/** Every write the worker makes to a bot home, one JSON object per line (store folder). */
exports.BILLING_WRITES_FILE = 'billing-writes.jsonl';
/** The worker's view for the panel and the hook: sources, helper test, credit spend. */
exports.BILLING_STATE_FILE = 'billing-state.json';
/** A copy of each bot settings file before the worker first changed that content. */
exports.BILLING_BACKUP_DIR = 'billing-backups';
exports.DEFAULT_BILLING_SETTINGS = { botChat: 'api-key', botsOnSubscription: [], keychain: { ...exports.DEFAULT_KEYCHAIN } };
exports.BILLING_SETTING_KEYS = {
    botChat: 'billingBotChat',
    botsOnSubscription: 'billingBotsOnSubscription',
    keychainService: 'billingKeychainService',
    keychainAccount: 'billingKeychainAccount'
};
const BOT_NAME = /^[A-Za-z0-9._-]+$/;
/** The effective billing settings from Orca's raw settings, with what was refused. */
function billingSettingsFrom(raw) {
    const problems = [];
    const r = raw ?? {};
    let botChat = exports.DEFAULT_BILLING_SETTINGS.botChat;
    const chat = r[exports.BILLING_SETTING_KEYS.botChat];
    if (chat === 'api-key' || chat === 'subscription')
        botChat = chat;
    else if (chat !== undefined && chat !== null && chat !== '')
        problems.push(`${exports.BILLING_SETTING_KEYS.botChat}: "${String(chat).slice(0, 40)}" is not api-key or subscription; using api-key`);
    const list = r[exports.BILLING_SETTING_KEYS.botsOnSubscription];
    const botsOnSubscription = [];
    if (typeof list === 'string') {
        for (const part of list.split(',').map((s) => s.trim()).filter(Boolean)) {
            if (BOT_NAME.test(part)) {
                if (!botsOnSubscription.includes(part))
                    botsOnSubscription.push(part);
            }
            else
                problems.push(`${exports.BILLING_SETTING_KEYS.botsOnSubscription}: "${part.slice(0, 40)}" is not a bot folder name; ignored`);
        }
    }
    const name = (key, fallback) => {
        const v = r[key];
        if (v === undefined || v === null || v === '')
            return fallback;
        if (typeof v === 'string' && KEYCHAIN_NAME.test(v.trim()))
            return v.trim();
        problems.push(`${key}: "${String(v).slice(0, 40)}" is not a plain Keychain name (letters, digits and . _ @ + -); using ${fallback}`);
        return fallback;
    };
    const keychain = { service: name(exports.BILLING_SETTING_KEYS.keychainService, exports.DEFAULT_KEYCHAIN.service), account: name(exports.BILLING_SETTING_KEYS.keychainAccount, exports.DEFAULT_KEYCHAIN.account) };
    return { settings: { botChat, botsOnSubscription, keychain }, problems };
}
/** The panel's words when the helper could not read the item unattended (owner decision). */
exports.ALWAYS_ALLOW = 'Keychain access needs Always Allow once';
/** A bot's effective source (S13): subscription while there is no Keychain item, when listed in
 *  the override, or when the owner chose subscription; else api-key, but only once the helper test
 *  has passed (safe by default: a bot is never switched to a helper that does not work). A bot
 *  already switched stays on the key through an inconclusive test; a failed one moves it back. */
function botSource(bot, input) {
    if (!input.keyPresent)
        return { source: 'subscription', label: 'subscription (no key)' };
    if (input.settings.botsOnSubscription.includes(bot))
        return { source: 'subscription', label: 'subscription (override)' };
    if (input.settings.botChat === 'subscription')
        return { source: 'subscription', label: 'subscription' };
    if (!input.test)
        return { source: 'subscription', label: 'subscription (helper not tested yet)' };
    if (input.test.result === 'passed')
        return { source: 'api-key', label: 'api-key' };
    if (input.test.result === 'inconclusive' && input.switched)
        return { source: 'api-key', label: 'api-key' };
    return { source: 'subscription', label: input.test.result === 'failed' ? 'subscription (helper test failed)' : 'subscription (helper not tested yet)' };
}
/** The file text after applying the bot's source (S13, Q1): `want: 'api-key'` sets `helper` (also
 *  over a helper the plugin wrote for another item), `subscription` removes the plugin's helper; both add `env.LOOMWRIGHT_UNATTENDED = "bot"` when the
 *  name is absent. Every other key keeps its value. Unparseable JSON, or a top level or `env` that
 *  is not an object, is left untouched (`ok: false`). `text: null` means no file yet. */
function planSettings(text, want, helperValue = exports.HELPER_COMMAND) {
    let obj;
    if (text === null || !text.trim())
        obj = {};
    else {
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            return { ok: false, why: 'unparseable JSON: left untouched' };
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return { ok: false, why: 'not a JSON object: left untouched' };
        obj = parsed;
    }
    const envRaw = obj.env;
    if (envRaw !== undefined && (envRaw === null || typeof envRaw !== 'object' || Array.isArray(envRaw)))
        return { ok: false, why: '`env` is not an object: left untouched' };
    const env = (envRaw ?? {});
    const changes = [];
    const next = { ...obj };
    const current = obj.apiKeyHelper;
    const isOurs = isPluginHelper(current);
    const foreign = current !== undefined && !isOurs ? redactKeys(typeof current === 'string' ? current : JSON.stringify(current)).slice(0, 200) : null;
    let helper = current === undefined ? null : isOurs ? 'ours' : 'foreign';
    if (want === 'api-key' && (current === undefined || (isOurs && current !== helperValue))) {
        next.apiKeyHelper = helperValue;
        changes.push('set');
        helper = 'ours';
    }
    else if (want === 'subscription' && isOurs) {
        delete next.apiKeyHelper;
        changes.push('remove');
        helper = null;
    }
    const markerConflict = env[exports.MARKER_NAME] !== undefined && env[exports.MARKER_NAME] !== exports.MARKER_VALUE;
    if (env[exports.MARKER_NAME] === undefined) {
        next.env = { ...env, [exports.MARKER_NAME]: exports.MARKER_VALUE };
        changes.push('marker');
    }
    const overriddenBy = exports.OVERRIDING_ENV.filter((name) => env[name] !== undefined);
    return {
        ok: true,
        next: changes.length ? `${JSON.stringify(next, null, 2)}\n` : null,
        changes,
        helper,
        foreignHelper: foreign,
        overriddenBy,
        markerConflict
    };
}
/** The helper a settings file has now: the plugin's, another, or none (unparseable: none). */
function currentHelper(text) {
    if (!text)
        return null;
    try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== 'object' || obj.apiKeyHelper === undefined)
            return null;
        return isPluginHelper(obj.apiKeyHelper) ? 'ours' : 'foreign';
    }
    catch {
        return null;
    }
}
// --- Keys --------------------------------------------------------------------------------------
/** Key kinds that cannot call the Messages API, refused by shape (an admin key manages the
 *  organisation only). */
exports.REFUSED_KEY_KINDS = ['admin'];
/** An API key's shape: `sk-ant-<kind>[NN]-<rest>`, where `<kind>` is 2-16 lowercase letters with an
 *  optional two-digit version (`api03`, `usr`, …), `<rest>` at least 20 of `[A-Za-z0-9_-]`, and the
 *  whole at most 512 characters. Not one hard-coded prefix: Anthropic issues more than one kind
 *  (an `sk-ant-usr…` key is a working API key), and the helper test's live API call is what decides
 *  whether a key works. Refused here: anything not starting `sk-ant-`, and a known non-Messages kind
 *  (`REFUSED_KEY_KINDS`, any kind starting with one: `sk-ant-admin01-…`). */
function isApiKeyShape(text) {
    if (text.length > 512)
        return false;
    const m = /^sk-ant-([a-z]{2,16})(\d{2})?-[A-Za-z0-9_-]{20,}$/.exec(text);
    return !!m && !exports.REFUSED_KEY_KINDS.some((kind) => m[1].startsWith(kind));
}
/** Any `sk-ant-…` token in `text`, replaced by a fixed placeholder. */
function redactKeys(text) {
    return text.replace(/sk-ant-[A-Za-z0-9_-]*/g, 'sk-ant-[redacted]');
}
/** One log line. `action` is the line's main change (set / remove beat the marker). */
function writeLine(input) {
    const action = input.actions.includes('set') ? 'set' : input.actions.includes('remove') ? 'remove' : 'marker';
    return { v: 1, at: input.at, bot: input.bot, action, actions: input.actions, beforeSha256: input.beforeSha256, afterSha256: input.afterSha256, reason: redactKeys(input.reason), backup: input.backup };
}
/** The log's well-formed lines, oldest first. */
function parseWrites(text) {
    const out = [];
    for (const line of (text ?? '').split('\n')) {
        if (!line.trim())
            continue;
        try {
            const raw = JSON.parse(line);
            if (raw && raw.v === 1 && typeof raw.bot === 'string' && typeof raw.at === 'string' && (raw.action === 'set' || raw.action === 'remove' || raw.action === 'marker'))
                out.push(raw);
        }
        catch {
            // A torn line: skipped.
        }
    }
    return out;
}
/** The bot's last `set` (when it was switched to the key), epoch ms; null when never. */
function lastSetAt(writes, bot) {
    for (let i = writes.length - 1; i >= 0; i--) {
        const w = writes[i];
        if (w.bot === bot && w.action === 'set') {
            const t = Date.parse(w.at);
            return Number.isFinite(t) ? t : null;
        }
    }
    return null;
}
function parseBillingState(text) {
    if (!text)
        return null;
    try {
        const raw = JSON.parse(text);
        if (!raw || raw.v !== 1 || !Array.isArray(raw.bots))
            return null;
        return {
            v: 1,
            writtenAt: typeof raw.writtenAt === 'string' ? raw.writtenAt : '',
            keyPresent: raw.keyPresent === true,
            test: raw.test && typeof raw.test === 'object' ? raw.test : null,
            bots: raw.bots.filter((b) => !!b && typeof b === 'object' && typeof b.name === 'string' && (b.source === 'api-key' || b.source === 'subscription')),
            warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((w) => typeof w === 'string') : [],
            reverts: Array.isArray(raw.reverts) ? raw.reverts : [],
            credit: parseCredit(raw.credit),
            automationHashes: Array.isArray(raw.automationHashes) ? raw.automationHashes.filter((h) => typeof h === 'string') : []
        };
    }
    catch {
        return null;
    }
}
function parseCredit(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const c = raw;
    if (typeof c.date !== 'string' || typeof c.at !== 'string' || typeof c.totalUsd !== 'number' || !Number.isFinite(c.totalUsd) || !c.perBot || typeof c.perBot !== 'object')
        return null;
    return {
        date: c.date,
        at: c.at,
        timezone: typeof c.timezone === 'string' ? c.timezone : '',
        totalUsd: c.totalUsd,
        perBot: c.perBot,
        source: 'token-estimate',
        errors: Array.isArray(c.errors) ? c.errors.filter((e) => typeof e === 'string') : []
    };
}
/** The bot a session's cwd is in, when it is under `<home>/.orca/bots/<bot>` (Q7: the session's
 *  folder decides). */
function botOfCwd(cwd, home) {
    if (!cwd)
        return null;
    const root = `${home.replace(/\/+$/, '')}/.orca/bots/`;
    const path = cwd.replace(/\/+$/, '');
    if (!path.startsWith(root))
        return null;
    const name = path.slice(root.length).split('/')[0];
    return name && BOT_NAME.test(name) && !name.startsWith('.') ? name : null;
}
