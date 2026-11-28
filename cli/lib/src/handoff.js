"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NO_DEV_BOT = exports.HANDOFF_HEADER = void 0;
exports.formatHandoff = formatHandoff;
exports.parseHandoff = parseHandoff;
exports.replyRecipient = replyRecipient;
exports.formatReply = formatReply;
exports.parseReply = parseReply;
// The dev bot → pr-merge handoff, and pr-merge's replies: the message bodies both bots send with
// `orca orchestration send`. Pure. docs/HANDOFF.md is the contract.
const claim_1 = require("./claim");
exports.HANDOFF_HEADER = 'loomwright-handoff v1';
/** `dev-bot: none`: the sender does not know the project's dev bot (a parked Loomwright PR). */
exports.NO_DEV_BOT = 'none';
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
/** The fields read. Other `key: value` lines (Loomwright adds `holder:` and `reason:` to a park's
 *  handoff, for people) are skipped. */
const FIELDS = ['repo', 'pr', 'project', 'dev-bot', 'head', 'round'];
function formatHandoff(h) {
    const problems = handoffProblems(h);
    if (problems.length)
        throw new Error(`invalid handoff: ${problems.join('; ')}`);
    return [
        exports.HANDOFF_HEADER,
        `repo: ${h.repo}`,
        `pr: ${h.pr}`,
        `project: ${h.project}`,
        `dev-bot: ${h.devBot ?? exports.NO_DEV_BOT}`,
        `head: ${h.head}`,
        `round: ${h.round}`
    ].join('\n');
}
function handoffProblems(h) {
    const out = [];
    if (!REPO_RE.test(h.repo))
        out.push(`repo must be owner/name, got ${JSON.stringify(h.repo)}`);
    if (!Number.isInteger(h.pr) || h.pr <= 0)
        out.push(`pr must be a positive number, got ${h.pr}`);
    if (!/^[^\s].{0,99}$/.test(h.project) || /\n/.test(h.project))
        out.push('project must be one line of 1-100 chars');
    if (h.devBot !== null && (!(0, claim_1.isValidHolder)(h.devBot) || h.devBot.toLowerCase() === exports.NO_DEV_BOT))
        out.push(`dev-bot must be a valid holder id (letters, digits, . _ : @ / + -), got ${JSON.stringify(h.devBot)}`);
    if (!SHA_RE.test(h.head))
        out.push('head must be a full 40-char lower-case SHA');
    if (!Number.isInteger(h.round) || h.round < 1)
        out.push(`round must be 1 or more, got ${h.round}`);
    return out;
}
/** Parses a handoff body. The header line must be first (blank lines and surrounding text
 *  before it, as a mail client may add, are skipped); then `key: value` lines in any order,
 *  each once. `round` may be left out (1). Throws with every problem found. */
function parseHandoff(body) {
    const lines = body.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim());
    const start = lines.indexOf(exports.HANDOFF_HEADER);
    if (start < 0)
        throw new Error(`not a handoff: no "${exports.HANDOFF_HEADER}" line`);
    const seen = new Map();
    const problems = [];
    for (const line of lines.slice(start + 1)) {
        if (line === '')
            continue;
        const match = /^([a-z-]+):\s*(.*)$/.exec(line);
        if (!match)
            continue; // trailing prose is ignored
        const [, key, value] = match;
        if (!FIELDS.includes(key))
            continue;
        if (seen.has(key))
            problems.push(`${key} given twice`);
        seen.set(key, value.trim());
    }
    for (const key of FIELDS)
        if (key !== 'round' && !seen.has(key))
            problems.push(`${key} is missing`);
    if (problems.length)
        throw new Error(`invalid handoff: ${problems.join('; ')}`);
    const num = (v) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN);
    const handoff = {
        repo: seen.get('repo'),
        pr: num(seen.get('pr').replace(/^#/, '')),
        project: seen.get('project'),
        devBot: seen.get('dev-bot').toLowerCase() === exports.NO_DEV_BOT ? null : seen.get('dev-bot'),
        head: seen.get('head').toLowerCase(),
        round: seen.has('round') ? num(seen.get('round')) : 1
    };
    const more = handoffProblems(handoff);
    if (more.length)
        throw new Error(`invalid handoff: ${more.join('; ')}`);
    return handoff;
}
/** Who pr-merge answers: the dev bot the handoff names; else (`dev-bot: none`) the project's dev
 *  bot from its settings (docs/PROJECTS.md `devBot`); else the owner, on a Needs you item. */
function replyRecipient(handoffDevBot, projectDevBot) {
    if (handoffDevBot)
        return { kind: 'bot', bot: handoffDevBot };
    if (projectDevBot && (0, claim_1.isValidHolder)(projectDevBot) && projectDevBot.toLowerCase() !== exports.NO_DEV_BOT)
        return { kind: 'bot', bot: projectDevBot };
    return { kind: 'owner', reason: 'the handoff names no dev bot and the project settings name none' };
}
function formatReply(reply) {
    if (reply.kind === 'merged') {
        if (!SHA_RE.test(reply.sha))
            throw new Error('merged needs the full merge commit SHA');
        return `merged ${reply.sha}`;
    }
    const reason = reply.reason.replace(/\s+/g, ' ').trim();
    if (!reason)
        throw new Error(`${reply.kind} needs a reason`);
    return `${reply.kind} ${reason}`;
}
/** Parses a reply body: its first non-blank line is `merged <sha>`, `fix-needed <reason>` or
 *  `waiting-owner <why>`. Anything after that line is detail for people. */
function parseReply(body) {
    const first = body.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
    const match = /^(merged|fix-needed|waiting-owner)(?:\s+(.*))?$/.exec(first);
    if (!match)
        throw new Error(`not a pr-merge reply: ${JSON.stringify(first.slice(0, 80))}`);
    const [, kind, rest = ''] = match;
    if (kind === 'merged') {
        const sha = rest.trim().toLowerCase();
        if (!SHA_RE.test(sha))
            throw new Error('merged reply without a full SHA');
        return { kind, sha };
    }
    if (!rest.trim())
        throw new Error(`${kind} reply without a reason`);
    return { kind: kind, reason: rest.trim() };
}
