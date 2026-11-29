"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DECISIONS = exports.LOG_TAIL_BYTES = exports.HANDOFF_LOG_FILE = void 0;
exports.formatLogEntry = formatLogEntry;
exports.parseLog = parseLog;
exports.decisionSettles = decisionSettles;
exports.latestByPr = latestByPr;
exports.handoffsOf = handoffsOf;
// The handoff log: one JSON line per handoff and per pr-merge reply, appended by the dev bot's
// CLIs (`handoff-step.js`, `reply-step.js`), per merge decision pr-merge's `merge-step.js` makes as
// a claim holder or with --apply, and per parked PR picked up through `claim-step.js` (take on a
// `loomwright:parked` PR, or unpark), to `handoff-log.jsonl` in the plugin's own store folder
// (beside storage.json, docs/PROJECTS.md). The Work panel reads it to show each PR's round, last
// reply and last decision (docs/WORK.md). Pure: the CLIs pass the file system in
// (cli/src/log-writer.ts).
//
// Why a log at all: the handoff and the replies are Orca orchestration messages. Orca's
// `orchestration inbox` can list them, but pr-merge's replies (`merged <sha>`, `fix-needed …`)
// carry no repo or PR, so a reader cannot tie a reply to its PR; the round is only in the
// handoff body. GitHub has neither.
//
// Agents append to it only through those CLIs: the settings guard (src/settings-guard.ts)
// refuses any agent tool call that writes into the store folder, this file included, and the CLIs'
// own command lines do not name the folder. Nothing edits or rewrites a line once written.
const claim_1 = require("./claim");
exports.HANDOFF_LOG_FILE = 'handoff-log.jsonl';
/** The reader looks at most at this many trailing bytes (about 1500 entries). */
exports.LOG_TAIL_BYTES = 512 * 1024;
const MAX_TEXT = 300;
exports.DECISIONS = ['merge', 'ask-owner', 'fix', 'wait', 'stop'];
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const REPLIES = ['merged', 'fix-needed', 'waiting-owner'];
const REFUSALS = ['not-merge', 'no-holder', 'not-merger', 'not-holder', 'stale-sha', 'merge-failed'];
function clip(text) {
    const one = text.replace(/\s+/g, ' ').trim();
    return one.length > MAX_TEXT ? `${one.slice(0, MAX_TEXT - 1)}…` : one;
}
/** One line (no newline) for an entry; throws on a field the reader would refuse. */
function formatLogEntry(entry) {
    const clean = entry.event === 'handoff'
        ? { ...entry, reason: clip(entry.reason), ...(entry.refused ? { refused: clip(entry.refused) } : {}) }
        : entry.event === 'reply'
            ? { ...entry, detail: clip(entry.detail) }
            : entry.event === 'decision'
                ? { ...entry, reason: clip(entry.reason) }
                : { ...entry };
    if (!validEntry(clean))
        throw new Error(`invalid handoff log entry for ${entry.repo}#${entry.pr}`);
    return JSON.stringify(clean);
}
function validEntry(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const e = value;
    if (e.v !== 1 || typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at)))
        return false;
    if (typeof e.repo !== 'string' || !REPO_RE.test(e.repo))
        return false;
    if (typeof e.pr !== 'number' || !Number.isInteger(e.pr) || e.pr <= 0)
        return false;
    const round = typeof e.round === 'number' && Number.isInteger(e.round) && e.round >= 1;
    if (e.event === 'parked-pickup') {
        return typeof e.holder === 'string' && (0, claim_1.isValidHolder)(e.holder) && (e.via === 'take' || e.via === 'unpark');
    }
    if (e.event === 'decision') {
        return (round &&
            exports.DECISIONS.includes(e.decision) &&
            typeof e.reason === 'string' &&
            (e.head === null || (typeof e.head === 'string' && SHA_RE.test(e.head))) &&
            (e.holder === null || (typeof e.holder === 'string' && (0, claim_1.isValidHolder)(e.holder))) &&
            typeof e.applied === 'boolean' &&
            (e.refused === undefined || REFUSALS.includes(e.refused)) &&
            (e.mergeSha === null || (typeof e.mergeSha === 'string' && SHA_RE.test(e.mergeSha))));
    }
    if (!round || typeof e.devBot !== 'string' || !(0, claim_1.isValidHolder)(e.devBot))
        return false;
    if (e.event === 'handoff') {
        return (typeof e.to === 'string' &&
            (0, claim_1.isValidHolder)(e.to) &&
            (e.head === null || (typeof e.head === 'string' && SHA_RE.test(e.head))) &&
            typeof e.ok === 'boolean' &&
            (e.refused === undefined || typeof e.refused === 'string') &&
            (e.sentAs === undefined || e.sentAs === 'handoff' || e.sentAs === 'status') &&
            typeof e.reason === 'string');
    }
    if (e.event === 'reply') {
        return REPLIES.includes(e.reply) && typeof e.detail === 'string' && typeof e.verified === 'boolean';
    }
    return false;
}
/** Every valid line, in file order. A torn first line (the tail cut it) and lines that are not
 *  entries are skipped and counted. */
function parseLog(text) {
    const entries = [];
    let skipped = 0;
    for (const line of text.split('\n')) {
        if (!line.trim())
            continue;
        try {
            const value = JSON.parse(line);
            if (validEntry(value))
                entries.push(value);
            else
                skipped += 1;
        }
        catch {
            skipped += 1;
        }
    }
    return { entries, skipped };
}
const prKey = (repo, pr) => `${repo.toLowerCase()}#${pr}`;
/** A decision after which pr-merge is no longer working the handoff (it merged, handed back,
 *  asked the owner, or the PR closed). `wait`, and a merge not applied yet, keep it with pr-merge. */
function decisionSettles(d) {
    return d.decision === 'fix' || d.decision === 'ask-owner' || d.decision === 'stop' || (d.decision === 'merge' && d.applied);
}
/** The newest handoff, reply, decision and parked pickup per PR (`owner/repo#n`, repo
 *  lower-cased). Entries are ordered by their position in the file, which is append order. */
function latestByPr(entries) {
    const out = new Map();
    entries.forEach((entry, i) => {
        const key = prKey(entry.repo, entry.pr);
        const row = out.get(key) ??
            { handoff: null, lastSent: null, reply: null, decision: null, parkedPickup: null, round: null, awaitingReply: false, order: { sent: -1, answered: -1 } };
        if (entry.event === 'handoff') {
            row.handoff = entry;
            if (entry.ok) {
                row.lastSent = entry;
                row.order.sent = i;
            }
        }
        else if (entry.event === 'reply') {
            row.reply = entry;
            row.order.answered = i;
        }
        else if (entry.event === 'decision') {
            row.decision = entry;
            if (decisionSettles(entry))
                row.order.answered = i;
        }
        else {
            row.parkedPickup = entry;
        }
        row.round = row.lastSent?.round ?? row.decision?.round ?? null;
        row.awaitingReply = row.order.sent > row.order.answered;
        out.set(key, row);
    });
    const result = new Map();
    for (const [key, { order: _order, ...row }] of out)
        result.set(key, row);
    return result;
}
function handoffsOf(map, repo, pr) {
    return map.get(prKey(repo, pr)) ?? null;
}
