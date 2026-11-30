"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RECEIVER_EXIT = exports.RECEIVERS_LABEL = exports.CHECKED_RECEIVERS = exports.RECEIVERS_STORAGE_KEY = exports.RECEIVERS_FILE = void 0;
exports.isReceiverName = isReceiverName;
exports.isCheckedReceiver = isCheckedReceiver;
exports.receiversFrom = receiversFrom;
exports.setAccepting = setAccepting;
exports.formatReceiversMirror = formatReceiversMirror;
exports.parseReceiversMirror = parseReceiversMirror;
exports.receiverStatus = receiverStatus;
// Handoff receiver readiness (docs/HANDOFF.md, "Receiver readiness"; loomwright#1065): which bots
// the owner has switched on to accept PR handoffs. A claim handed to a receiver that is not taking
// work (pr-merge whose owner has not lifted its gate) sits there with nobody acting on it, and
// whoever handed it over has stood down. So a handover to a receiver asks first, and fails closed.
//
//  - The list lives in the plugin's own storage, key `handoff:acceptingReceivers`, each entry with
//    the time it was switched on (`since`). Orca's manifest cannot declare a list setting
//    (`orca plugin validate`: type must be string, number, integer or boolean), and storage keeps
//    each `since` exact. Only the owner edits it, in the Projects panel.
//  - The worker mirrors it into `<store>/handoff-receivers.json` on start and on every change, the
//    same way as usage-budget-settings.json, for the CLIs (which cannot call Orca). The settings
//    guard covers the whole store folder, so agents cannot write it (docs/GUARD.md).
//  - `receiverStatus` is the one decision: accepting (exit 0), not accepting (11), or unknown (20:
//    no mirror, or one that does not parse). Callers that hand a claim over treat 20 as 11.
//
// Pure: the worker and the CLIs pass the file text in.
const claim_1 = require("./claim");
exports.RECEIVERS_FILE = 'handoff-receivers.json';
exports.RECEIVERS_STORAGE_KEY = 'handoff:acceptingReceivers';
/** The handoff receiver a handover is checked for (src/project.ts PR_MERGE_BOT). Handing a claim
 *  back to a dev bot (pr-merge's `fix`, handoff-step's give-back) is never checked. */
exports.CHECKED_RECEIVERS = ['pr-merge'];
/** The panel's label for the list, also used in reasons so a reader knows where to look. */
exports.RECEIVERS_LABEL = 'Bots that accept PR handoffs';
exports.RECEIVER_EXIT = { accepting: 0, notAccepting: 11, unknown: 20, badInput: 2 };
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
function isReceiverName(bot) {
    return typeof bot === 'string' && (0, claim_1.isValidHolder)(bot) && bot.toLowerCase() !== 'none';
}
/** True when a handover to `to` must ask the receiver first. */
function isCheckedReceiver(to) {
    return exports.CHECKED_RECEIVERS.includes(to);
}
/** The stored value (or a mirror's `receivers`) to a clean list: valid names with an ISO
 *  `since`, each name once (the first wins), in the order given. Anything else is dropped and
 *  named in `problems`. */
function receiversFrom(raw) {
    const problems = [];
    const list = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.receivers : raw;
    if (raw === null || raw === undefined)
        return { receivers: [], problems };
    if (!Array.isArray(list))
        return { receivers: [], problems: ['receivers is not a list'] };
    const out = [];
    for (const item of list) {
        const bot = item?.bot;
        const since = item?.since;
        if (!isReceiverName(bot)) {
            problems.push(`dropped an entry with a bad bot name: ${JSON.stringify(bot ?? null).slice(0, 60)}`);
            continue;
        }
        if (typeof since !== 'string' || !ISO_RE.test(since) || Number.isNaN(Date.parse(since))) {
            problems.push(`dropped ${bot}: since is not an ISO time`);
            continue;
        }
        if (out.some((r) => r.bot === bot)) {
            problems.push(`dropped a second entry for ${bot}`);
            continue;
        }
        out.push({ bot, since });
    }
    return { receivers: out, problems };
}
/** Switches `bot` on (keeping its `since` when it is already on) or off. */
function setAccepting(receivers, bot, accepting, now) {
    const rest = receivers.filter((r) => r.bot !== bot);
    if (!accepting)
        return rest;
    const kept = receivers.find((r) => r.bot === bot);
    return [...rest, kept ?? { bot, since: new Date(now).toISOString() }].sort((a, b) => a.bot.localeCompare(b.bot));
}
function formatReceiversMirror(receivers, now) {
    const mirror = { v: 1, writtenAt: new Date(now).toISOString(), receivers: [...receivers] };
    return `${JSON.stringify(mirror, null, 2)}\n`;
}
/** The mirror's text to its receivers, or why it cannot be used. Re-validated like the budget's
 *  mirror: an entry that does not pass is dropped (so it cannot switch a bot on). */
function parseReceiversMirror(text) {
    if (text === null)
        return { ok: false, why: 'no receivers mirror' };
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return { ok: false, why: 'the receivers mirror is not JSON' };
    }
    if (!raw || typeof raw !== 'object' || raw.v !== 1 || !Array.isArray(raw.receivers))
        return { ok: false, why: 'the receivers mirror is not a v1 mirror' };
    return { ok: true, receivers: receiversFrom(raw.receivers).receivers, writtenAt: typeof raw.writtenAt === 'string' ? raw.writtenAt : '' };
}
/** The decision table (docs/HANDOFF.md, "Receiver readiness"):
 *
 *  | Mirror | `receiver` in it | Answer | Exit |
 *  | missing, unreadable, not v1 | — | unknown, not accepting | 20 |
 *  | v1 | yes | accepting, since | 0 |
 *  | v1 | no | not accepting | 11 |
 */
function receiverStatus(receiver, read) {
    const where = `the owner switches it on in the Projects panel, under "${exports.RECEIVERS_LABEL}"`;
    if (read.text === null) {
        return {
            status: { v: 1, receiver, accepting: false, reason: `unknown: ${read.why}. Treat ${receiver} as not accepting; ${where}`, since: null },
            exit: exports.RECEIVER_EXIT.unknown
        };
    }
    const mirror = parseReceiversMirror(read.text);
    if (!mirror.ok) {
        return {
            status: { v: 1, receiver, accepting: false, reason: `unknown: ${mirror.why} (${read.file}). Treat ${receiver} as not accepting`, since: null },
            exit: exports.RECEIVER_EXIT.unknown
        };
    }
    const on = mirror.receivers.find((r) => r.bot === receiver);
    if (on) {
        return { status: { v: 1, receiver, accepting: true, reason: `${receiver} accepts PR handoffs (switched on by the owner)`, since: on.since }, exit: exports.RECEIVER_EXIT.accepting };
    }
    return {
        status: { v: 1, receiver, accepting: false, reason: `${receiver} is not accepting PR handoffs: ${where}`, since: null },
        exit: exports.RECEIVER_EXIT.notAccepting
    };
}
