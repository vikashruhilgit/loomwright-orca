"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FINAL = exports.NO_PINNED = exports.ANSWER_ARROW = exports.MAX_EXPIRY_HOURS = exports.DEFAULT_EXPIRY_HOURS = exports.REJECT_LABEL = exports.APPROVE_PREFIX = exports.ASK_PROMPT = exports.FENCE = exports.RECEIVERS_FIELD = exports.PROJECT_FIELDS = void 0;
exports.canonicalJson = canonicalJson;
exports.shortHash = shortHash;
exports.proposalHash = proposalHash;
exports.approveLabel = approveLabel;
exports.receiverBots = receiverBots;
exports.beforeOf = beforeOf;
exports.beforeHash = beforeHash;
exports.mergedDraft = mergedDraft;
exports.changesOf = changesOf;
exports.renderProposal = renderProposal;
exports.afterProblems = afterProblems;
exports.proposalProblems = proposalProblems;
exports.newProposal = newProposal;
exports.parseProposal = parseProposal;
exports.eventOrder = eventOrder;
exports.latestQuestion = latestQuestion;
exports.ownerDevices = ownerDevices;
exports.proposalsOn = proposalsOn;
exports.fieldsOf = fieldsOf;
exports.replyOf = replyOf;
exports.decide = decide;
// Phone-approvable project setup (docs/PHONE-APPROVAL.md; the requirement is
// docs/requirements/phone-approval.md). A bot proposes a project's settings as an Orca item
// question; the plugin worker reads the item itself and applies the settings only on an
// Orca-stamped `owner` answer, from a pinned device, that names the proposal's hash.
//
// The proposal is untrusted input. This module holds the one format (canonical JSON, the hash, the
// item text) and the one decision (item events + store + pinned devices + clock → outcomes), both
// used by the `propose` CLI and the worker, so what the owner reads is what the worker applies.
//
// Pure apart from sha256 (node:crypto): the worker and the CLI pass plain data in.
const node_crypto_1 = require("node:crypto");
const project_1 = require("./project");
const receivers_1 = require("./receivers");
/** The PROJECTS.md fields the panel saves, besides `repo` (the proposal's own key). */
exports.PROJECT_FIELDS = [
    'baseBranch',
    'mergeRule',
    'mergeMethod',
    'deleteBranch',
    'requiredChecks',
    'loomwright',
    'devBot',
    'askVia',
    'mergers',
    'askBeforePush'
];
/** The bots that accept PR handoffs (src/receivers.ts), as `{bot: on}`. */
exports.RECEIVERS_FIELD = 'acceptingReceivers';
exports.FENCE = 'loomwright-proposal v1';
exports.ASK_PROMPT = 'Apply this project setup?';
exports.APPROVE_PREFIX = 'Approve ';
exports.REJECT_LABEL = 'Reject';
exports.DEFAULT_EXPIRY_HOURS = 24;
exports.MAX_EXPIRY_HOURS = 72;
/** Orca joins a question's prompt and the owner's reply with this in the answer's text. */
exports.ANSWER_ARROW = ' → ';
exports.NO_PINNED = 'no trusted devices: approve in the panel or pin a device';
/** Outcomes that close a proposal: it is never looked at again. */
exports.FINAL = ['applied', 'rejected', 'expired', 'superseded', 'stale', 'refused'];
const HASH_RE = /^[0-9a-f]{12}$/;
/** How far a proposal's createdAt may run ahead of the question's Orca time. */
const CLOCK_SKEW_MS = 10 * 60_000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// --- Format --------------------------------------------------------------------------------------
/** JSON with every object's keys sorted and no whitespace; `undefined` members dropped. */
function canonicalJson(value) {
    if (value === null || typeof value !== 'object') {
        if (typeof value === 'number' && !Number.isFinite(value))
            throw new Error('not JSON: a non-finite number');
        if (value === undefined || typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol')
            throw new Error('not JSON');
        return JSON.stringify(value);
    }
    if (Array.isArray(value))
        return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
    const obj = value;
    const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}
/** sha256 of the text, first 12 hex digits. */
function shortHash(text) {
    return (0, node_crypto_1.createHash)('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
}
function proposalHash(proposal) {
    return shortHash(canonicalJson(proposal));
}
function approveLabel(hash) {
    return `${exports.APPROVE_PREFIX}${hash}`;
}
/** The bots a proposal switches, sorted. */
function receiverBots(after) {
    return Object.keys(after.acceptingReceivers ?? {}).sort();
}
/** The stored state a proposal for `repo` naming `bots` changes from, out of the store's
 *  key → value map (storage.json, or the worker's storage reads). */
function beforeOf(store, repo, bots) {
    const raw = store[(0, project_1.storageKey)(repo)];
    let project = null;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        project = {};
        for (const field of exports.PROJECT_FIELDS) {
            const v = raw[field];
            if (v !== undefined)
                project[field] = v;
        }
    }
    const on = new Set((0, receivers_1.receiversFrom)(store[receivers_1.RECEIVERS_STORAGE_KEY]).receivers.map((r) => r.bot));
    const receivers = {};
    for (const bot of [...bots].sort())
        receivers[bot] = on.has(bot);
    return { project, receivers };
}
function beforeHash(before) {
    return shortHash(canonicalJson(before));
}
/** The project draft a proposal saves: the stored fields with the proposed ones over them. */
function mergedDraft(repo, before, after) {
    const fields = { ...(before.project ?? {}) };
    for (const field of exports.PROJECT_FIELDS)
        if (after[field] !== undefined)
            fields[field] = after[field];
    return { ...fields, repo };
}
function show(value) {
    if (value === undefined || value === null)
        return '(none)';
    if (typeof value === 'string')
        return value;
    return canonicalJson(value);
}
/** Each field the proposal changes, in a fixed order: project fields, then receivers. */
function changesOf(before, after) {
    const out = [];
    for (const field of exports.PROJECT_FIELDS) {
        if (after[field] === undefined)
            continue;
        const from = before.project?.[field];
        if (from !== undefined && canonicalJson(from) === canonicalJson(after[field]))
            continue;
        out.push({ field, from: show(from), to: show(after[field]) });
    }
    for (const bot of receiverBots(after)) {
        const to = after.acceptingReceivers[bot];
        const from = before.receivers[bot] ?? false;
        if (from !== to)
            out.push({ field: `${exports.RECEIVERS_FIELD}.${bot}`, from: from ? 'on' : 'off', to: to ? 'on' : 'off' });
    }
    return out;
}
/** The item text: what `propose` prints, the bot posts as the question's comment (its context),
 *  and the worker re-renders to compare, byte for byte, before it applies. */
function renderProposal(proposal, before) {
    const hash = proposalHash(proposal);
    const changes = changesOf(before, proposal.after);
    return [
        `Project setup proposal: ${proposal.repo}${before.project ? '' : ' (new project)'}`,
        '',
        'Changes:',
        ...changes.map((c) => `- ${c.field}: ${c.from} → ${c.to}`),
        '',
        `Expires ${proposal.expiresAt}. Answer "${approveLabel(hash)}" to write exactly this; any other answer writes nothing.`,
        '',
        '```' + exports.FENCE,
        canonicalJson(proposal),
        '```',
        `Hash: ${hash}`
    ].join('\n');
}
// --- Validation ----------------------------------------------------------------------------------
/** The proposed fields' problems; empty when they are well formed. Unknown fields are refused. */
function afterProblems(after) {
    if (!after || typeof after !== 'object' || Array.isArray(after))
        return ['the proposed fields must be an object'];
    const problems = [];
    const allowed = new Set([...exports.PROJECT_FIELDS, exports.RECEIVERS_FIELD]);
    for (const key of Object.keys(after)) {
        if (key === 'repo')
            problems.push('repo is the proposal’s own key, not a field to change');
        else if (!allowed.has(key))
            problems.push(`${key} is not a field a proposal can carry (allowed: ${[...allowed].join(', ')})`);
    }
    const receivers = after.acceptingReceivers;
    if (receivers !== undefined) {
        if (!receivers || typeof receivers !== 'object' || Array.isArray(receivers))
            problems.push(`${exports.RECEIVERS_FIELD} must be an object of bot name → true/false`);
        else {
            for (const [bot, on] of Object.entries(receivers)) {
                if (!(0, receivers_1.isReceiverName)(bot))
                    problems.push(`${exports.RECEIVERS_FIELD}: ${JSON.stringify(bot).slice(0, 60)} is not a bot name`);
                if (typeof on !== 'boolean')
                    problems.push(`${exports.RECEIVERS_FIELD}.${bot} must be true or false`);
            }
        }
    }
    return problems;
}
/** The whole proposal's problems against the state it changes from (empty: it can be proposed). */
function proposalProblems(proposal, before) {
    if (!(0, project_1.isRepo)(proposal.repo))
        return [`repo must be owner/name, got ${JSON.stringify(proposal.repo ?? null)}`];
    const problems = afterProblems(proposal.after);
    if (problems.length)
        return problems;
    problems.push(...(0, project_1.draftProblems)(mergedDraft(proposal.repo, before, proposal.after)));
    if (!problems.length && changesOf(before, proposal.after).length === 0)
        problems.push('the proposal changes nothing');
    return problems;
}
/** A new proposal: `after` checked, `beforeHash` of the state it changes from, 24 h expiry. */
function newProposal(input, store) {
    const hours = input.expiryHours ?? exports.DEFAULT_EXPIRY_HOURS;
    if (!(hours > 0 && hours <= exports.MAX_EXPIRY_HOURS))
        return { ok: false, problems: [`expiry must be between 0 and ${exports.MAX_EXPIRY_HOURS} hours`] };
    const shape = afterProblems(input.after);
    if (shape.length || !(0, project_1.isRepo)(input.repo))
        return { ok: false, problems: (0, project_1.isRepo)(input.repo) ? shape : [`repo must be owner/name, got ${JSON.stringify(input.repo ?? null)}`, ...shape] };
    const before = beforeOf(store, input.repo, receiverBots(input.after));
    const proposal = {
        repo: input.repo,
        after: JSON.parse(canonicalJson(input.after)),
        beforeHash: beforeHash(before),
        createdAt: new Date(input.now).toISOString(),
        expiresAt: new Date(input.now + hours * 3_600_000).toISOString()
    };
    const problems = proposalProblems(proposal, before);
    if (problems.length)
        return { ok: false, problems };
    return { ok: true, proposal, hash: proposalHash(proposal), text: renderProposal(proposal, before), before };
}
/** The proposal in an item question's context: exactly one fenced block, holding canonical JSON
 *  of a well-formed proposal. */
function parseProposal(context) {
    const fences = context.split('```' + exports.FENCE).length - 1;
    if (fences !== 1)
        return { ok: false, why: fences ? 'more than one proposal block' : 'no proposal block' };
    const match = context.match(new RegExp('```' + exports.FENCE + '\\n([^\\n]*)\\n```'));
    if (!match)
        return { ok: false, why: 'the proposal block is not one line of JSON' };
    let raw;
    try {
        raw = JSON.parse(match[1]);
    }
    catch {
        return { ok: false, why: 'the proposal block is not JSON' };
    }
    const p = raw;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return { ok: false, why: 'the proposal is not an object' };
    const keys = Object.keys(raw).sort().join(',');
    if (keys !== 'after,beforeHash,createdAt,expiresAt,repo')
        return { ok: false, why: `the proposal has keys ${keys}` };
    if (!(0, project_1.isRepo)(p.repo))
        return { ok: false, why: 'the proposal’s repo is not owner/name' };
    const shape = afterProblems(p.after);
    if (shape.length)
        return { ok: false, why: shape.join('; ') };
    if (typeof p.beforeHash !== 'string' || !HASH_RE.test(p.beforeHash))
        return { ok: false, why: 'beforeHash is not 12 hex digits' };
    if (typeof p.createdAt !== 'string' || !ISO_RE.test(p.createdAt) || typeof p.expiresAt !== 'string' || !ISO_RE.test(p.expiresAt)) {
        return { ok: false, why: 'createdAt / expiresAt are not ISO times' };
    }
    const span = Date.parse(p.expiresAt) - Date.parse(p.createdAt);
    if (!(span > 0 && span <= exports.MAX_EXPIRY_HOURS * 3_600_000))
        return { ok: false, why: `expiresAt is not within ${exports.MAX_EXPIRY_HOURS} h after createdAt` };
    const proposal = raw;
    if (canonicalJson(proposal) !== match[1])
        return { ok: false, why: 'the proposal block is not canonical JSON' };
    return { ok: true, proposal, hash: proposalHash(proposal) };
}
function askOf(event) {
    if (event.kind !== 'commented' || !event.data)
        return null;
    const ask = event.data.ask;
    return ask && typeof ask === 'object' ? ask : null;
}
/** `e12` → 12, for ordering events within an item. */
function eventOrder(id) {
    const n = Number(String(id).replace(/^e/, ''));
    return Number.isFinite(n) ? n : -1;
}
/** The id of the item's newest question event. */
function latestQuestion(events) {
    let best = null;
    for (const e of events)
        if (askOf(e) && (!best || eventOrder(e.id) > eventOrder(best.id)))
            best = e;
    return best ? best.id : null;
}
/** Each owner device in the events, with the last time it answered (ms). */
function ownerDevices(events) {
    const out = new Map();
    for (const e of events) {
        const device = e.actor?.kind === 'owner' ? e.actor.device : undefined;
        if (typeof device !== 'string' || !device)
            continue;
        out.set(device, Math.max(out.get(device) ?? 0, typeof e.at === 'number' ? e.at : 0));
    }
    return out;
}
/** The proposal questions on an item, and the ones that look like proposals but are not well
 *  formed (each with why: logged `ignored`). */
function proposalsOn(item) {
    const found = [];
    const bad = [];
    for (const e of item.events) {
        const ask = askOf(e);
        if (!ask || typeof ask.context !== 'string' || !ask.context.includes('```' + exports.FENCE))
            continue;
        const parsed = parseProposal(ask.context);
        if (!parsed.ok) {
            bad.push({ item: item.number, question: e.id, why: parsed.why });
            continue;
        }
        const qs = Array.isArray(ask.questions) ? ask.questions : [];
        const labels = qs.length === 1 && Array.isArray(qs[0].options) ? qs[0].options.map((o) => o?.label) : [];
        if (qs.length !== 1 || qs[0].prompt !== exports.ASK_PROMPT || labels.length !== 2 || labels[0] !== approveLabel(parsed.hash) || labels[1] !== exports.REJECT_LABEL) {
            bad.push({ item: item.number, question: e.id, why: `the question is not "${exports.ASK_PROMPT}" with options "${approveLabel(parsed.hash)}" and "${exports.REJECT_LABEL}"` });
            continue;
        }
        const at = typeof e.at === 'number' ? e.at : 0;
        if (Date.parse(parsed.proposal.createdAt) > at + CLOCK_SKEW_MS) {
            bad.push({ item: item.number, question: e.id, why: `createdAt ${parsed.proposal.createdAt} is after the question was asked` });
            continue;
        }
        found.push({ item: item.number, bot: item.bot, question: e.id, at, context: ask.context, proposal: parsed.proposal, hash: parsed.hash });
    }
    return { found, bad };
}
/** The field names a proposal sets, for the audit log. */
function fieldsOf(found) {
    return [...exports.PROJECT_FIELDS.filter((f) => found.proposal.after[f] !== undefined), ...receiverBots(found.proposal.after).map((b) => `${exports.RECEIVERS_FIELD}.${b}`)];
}
/** Newest by when Orca says the question was asked (`createdAt` is the proposer's word). */
function newer(a, b) {
    if (a.at !== b.at)
        return a.at > b.at;
    return a.item !== b.item ? a.item > b.item : eventOrder(a.question) > eventOrder(b.question);
}
/** The reply to the one question in an answer's text, or null when the text is not one. */
function replyOf(text) {
    if (typeof text !== 'string')
        return null;
    const head = `${exports.ASK_PROMPT}${exports.ANSWER_ARROW}`;
    if (!text.startsWith(head) || text.includes('\n'))
        return null;
    return text.slice(head.length);
}
/** The S2 decision over every item read this round. */
function decide(input) {
    const out = { log: [], settle: [], apply: [], pending: [] };
    const all = [];
    for (const item of input.items) {
        const { found, bad } = proposalsOn(item);
        for (const b of bad) {
            out.log.push({ key: `ignored:bad:${b.item}:${b.question}`, outcome: 'ignored', why: b.why, repo: '', item: b.item, question: b.question, answer: null, actor: null, hash: '', fields: [] });
        }
        for (const f of found)
            all.push({ found: f, events: item.events });
    }
    const base = (f) => ({ repo: f.proposal.repo, item: f.item, question: f.question, hash: f.hash, fields: fieldsOf(f) });
    for (const { found } of all)
        out.log.push({ key: `seen:${found.hash}:${found.item}:${found.question}`, outcome: 'seen', answer: null, actor: null, ...base(found) });
    // One proposal per project: the newest wins; the rest are superseded.
    const newest = new Map();
    for (const { found } of all) {
        const key = found.proposal.repo.toLowerCase();
        const cur = newest.get(key);
        if (!cur || newer(found, cur))
            newest.set(key, found);
    }
    const closedNow = new Set(input.closed);
    const close = (found, outcome, extra = {}) => {
        closedNow.add(found.hash);
        out.settle.push({ hash: found.hash, outcome });
        out.log.push({ key: `${outcome}:${found.hash}`, outcome, answer: null, actor: null, ...base(found), ...extra });
    };
    for (const { found } of all) {
        const winner = newest.get(found.proposal.repo.toLowerCase());
        if (winner === found || winner.hash === found.hash || closedNow.has(found.hash))
            continue;
        close(found, 'superseded', { why: `item #${winner.item} proposes ${winner.hash} for ${found.proposal.repo}` });
    }
    for (const { found, events } of all) {
        if (newest.get(found.proposal.repo.toLowerCase()) !== found || closedNow.has(found.hash))
            continue;
        const approve = approveLabel(found.hash);
        const latest = latestQuestion(events);
        const expired = input.now > Date.parse(found.proposal.expiresAt);
        const answers = events
            .filter((e) => e.kind === 'commented' && eventOrder(e.id) > eventOrder(found.question))
            .filter((e) => e.data?.answers === found.question || (typeof e.data?.text === 'string' && e.data.text.includes(approve)))
            .sort((a, b) => eventOrder(a.id) - eventOrder(b.id));
        let decided = false;
        for (const answer of answers) {
            if (input.ignoredAnswers?.has(`${found.item}:${answer.id}`))
                continue;
            const actor = answer.actor ?? null;
            const at = { answer: answer.id, actor };
            const ignore = (why) => out.log.push({ key: `ignored:${found.item}:${answer.id}`, outcome: 'ignored', why, ...base(found), ...at });
            if (actor?.kind !== 'owner') {
                ignore(`answered by ${actor?.kind ?? 'unknown'}${actor?.botId ? ` ${actor.botId}` : ''}, not the owner`);
                continue;
            }
            if (answer.data?.answers !== found.question) {
                ignore('not an answer to the proposal question');
                continue;
            }
            if (!actor.device || !input.pinned.has(actor.device)) {
                ignore(input.pinned.size === 0 ? exports.NO_PINNED : `device ${actor.device ?? '(none)'} is not trusted (not pinned, and not paired before 1 Dec)`);
                continue;
            }
            if (latest !== found.question) {
                ignore(`answers ${found.question}, but the item's latest question is ${latest}`);
                continue;
            }
            const reply = replyOf(answer.data?.text);
            if (reply === exports.REJECT_LABEL) {
                close(found, 'rejected', at);
                decided = true;
                break;
            }
            if (reply !== approve) {
                ignore(`the reply is not "${approve}" or "${exports.REJECT_LABEL}"`);
                continue;
            }
            if (expired || (typeof answer.at === 'number' && answer.at > Date.parse(found.proposal.expiresAt))) {
                close(found, 'expired', { ...at, why: `expired at ${found.proposal.expiresAt}` });
                decided = true;
                break;
            }
            const before = beforeOf(input.store, found.proposal.repo, receiverBots(found.proposal.after));
            if (beforeHash(before) !== found.proposal.beforeHash) {
                close(found, 'stale', { ...at, why: 'the stored settings changed since it was proposed' });
                decided = true;
                break;
            }
            // Byte for byte, but for trailing whitespace (a file the text was saved to ends in a newline).
            if (renderProposal(found.proposal, before) !== found.context.replace(/\s+$/, '')) {
                ignore('the item text differs from what propose renders for this proposal');
                continue;
            }
            const problems = proposalProblems(found.proposal, before);
            if (problems.length) {
                close(found, 'refused', { ...at, why: problems.join('; ') });
                decided = true;
                break;
            }
            out.apply.push({ found, answer });
            decided = true;
            break;
        }
        if (decided)
            continue;
        if (expired) {
            close(found, 'expired', { why: `expired at ${found.proposal.expiresAt}` });
            continue;
        }
        const before = beforeOf(input.store, found.proposal.repo, receiverBots(found.proposal.after));
        out.pending.push({ found, stale: beforeHash(before) !== found.proposal.beforeHash, newProject: before.project === null, changes: changesOf(before, found.proposal.after) });
    }
    return out;
}
