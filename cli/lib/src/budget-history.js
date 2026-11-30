"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EXIT = exports.ESTIMATE_DAYS = exports.PRICE_TABLE = exports.UNIT_KINDS = void 0;
exports.isUnitKind = isUnitKind;
exports.sizeBucket = sizeBucket;
exports.parseHistory = parseHistory;
exports.formatHistoryLine = formatHistoryLine;
exports.emptyTokens = emptyTokens;
exports.addTokens = addTokens;
exports.costWeight = costWeight;
exports.transcriptTokens = transcriptTokens;
exports.transcriptSpan = transcriptSpan;
exports.usedBetween = usedBetween;
exports.attribute = attribute;
exports.maxOverlap = maxOverlap;
exports.percentile = percentile;
exports.estimate = estimate;
exports.fit = fit;
// What finished units of work cost, and what the next one will (docs/BUDGET.md; requirement S9,
// S10, S11). Pure: the `budget` CLI and the worker do the reading and appending; this file only
// parses, prices, attributes and estimates. No Node or Orca import (budget.test.ts checks).
//
// The history is `<plugin store>/usage-history.jsonl`, append-only, one JSON object per line,
// written only by the plugin worker and the `budget` CLI (agents are refused direct writes: the
// store folder is protected, docs/GUARD.md rule 3). Lines without `event` are finished units
// (S9); `event: "plan"` lines are what a planner queued (S11).
const budget_1 = require("./budget");
exports.UNIT_KINDS = ['automate-item', 'worker', 'drain-round', 'launch-pad'];
function isUnitKind(value) {
    return typeof value === 'string' && exports.UNIT_KINDS.includes(value);
}
/** S ≤ 3 files touched, M 4-10, L > 10. */
function sizeBucket(files) {
    if (files === null || !Number.isFinite(files) || files < 0)
        return null;
    return files <= 3 ? 'S' : files <= 10 ? 'M' : 'L';
}
/** Every well-formed line, oldest first; malformed lines are skipped (counted). */
function parseHistory(text) {
    const units = [];
    const plans = [];
    let skipped = 0;
    for (const line of (text ?? '').split('\n')) {
        if (!line.trim())
            continue;
        let raw;
        try {
            raw = JSON.parse(line);
        }
        catch {
            skipped++;
            continue;
        }
        if (!raw || typeof raw !== 'object' || raw.v !== 1) {
            skipped++;
            continue;
        }
        if (raw.event === 'plan') {
            if (typeof raw.runId === 'string' && Array.isArray(raw.queued) && typeof raw.reason === 'string' && typeof raw.at === 'string') {
                plans.push(raw);
            }
            else
                skipped++;
            continue;
        }
        if (raw.event !== undefined || !isUnitKind(raw.kind) || typeof raw.at !== 'string') {
            skipped++;
            continue;
        }
        units.push(raw);
    }
    return { units, plans, skipped };
}
function formatHistoryLine(line) {
    return JSON.stringify(line);
}
// --- Tokens and prices -------------------------------------------------------------------------
/** Notional USD per million tokens, by model family. A SHARE KEY for splitting a day's weekly
 *  use between units (S9), not a bill: the weekly limit's own weighting is not published. */
exports.PRICE_TABLE = [
    { match: /opus/i, input: 5, output: 25 },
    { match: /sonnet/i, input: 3, output: 15 },
    { match: /haiku/i, input: 1, output: 5 }
];
const DEFAULT_PRICE = { input: 3, output: 15 };
/** Cache reads cost 0.1 × input, cache writes 1.25 × input. */
const CACHE_READ = 0.1;
const CACHE_WRITE = 1.25;
function emptyTokens() {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, byModel: {} };
}
function addCounts(into, more) {
    into.input += more.input;
    into.output += more.output;
    into.cacheRead += more.cacheRead;
    into.cacheWrite += more.cacheWrite;
}
function addTokens(into, more) {
    addCounts(into, more);
    for (const [model, counts] of Object.entries(more.byModel)) {
        into.byModel[model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        addCounts(into.byModel[model], counts);
    }
    return into;
}
/** Notional dollars of `tokens`, priced per model. */
function costWeight(tokens) {
    let total = 0;
    for (const [model, c] of Object.entries(tokens.byModel)) {
        const price = exports.PRICE_TABLE.find((p) => p.match.test(model)) ?? DEFAULT_PRICE;
        total += (c.input * price.input + c.output * price.output + c.cacheRead * price.input * CACHE_READ + c.cacheWrite * price.input * CACHE_WRITE) / 1_000_000;
    }
    return Math.round(total * 1e6) / 1e6;
}
/** The assistant usage in one Claude Code transcript (`~/.claude/projects/<slug>/<session>.jsonl`),
 *  optionally only messages timestamped in [from, to]. Claude Code writes one line per content
 *  block with the message's usage repeated on each, so usage is counted once per message id. */
function transcriptTokens(text, window) {
    const out = emptyTokens();
    const seen = new Set();
    for (const line of text.split('\n')) {
        if (!line.includes('"usage"'))
            continue;
        let raw;
        try {
            raw = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (raw.type !== 'assistant' || !raw.message?.usage)
            continue;
        const id = typeof raw.message.id === 'string' ? raw.message.id : typeof raw.requestId === 'string' ? raw.requestId : null;
        if (id) {
            if (seen.has(id))
                continue;
            seen.add(id);
        }
        if (window) {
            const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN;
            if (!Number.isFinite(at) || at < window.from || at > window.to)
                continue;
        }
        const u = raw.message.usage;
        const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
        const counts = {
            input: n(u.input_tokens),
            output: n(u.output_tokens),
            cacheRead: n(u.cache_read_input_tokens),
            cacheWrite: n(u.cache_creation_input_tokens)
        };
        const model = typeof raw.message.model === 'string' ? raw.message.model : 'unknown';
        if (model === '<synthetic>')
            continue;
        addTokens(out, { ...counts, byModel: { [model]: { ...counts } } });
    }
    return out;
}
/** The first and last assistant timestamps in a transcript (epoch ms), for a unit's span. */
function transcriptSpan(text) {
    let from = Infinity;
    let to = -Infinity;
    for (const line of text.split('\n')) {
        const m = /"timestamp":"([^"]+)"/.exec(line);
        if (!m)
            continue;
        const at = Date.parse(m[1]);
        if (!Number.isFinite(at))
            continue;
        if (at < from)
            from = at;
        if (at > to)
            to = at;
    }
    return Number.isFinite(from) ? { from, to } : null;
}
// --- Attribution (S9) --------------------------------------------------------------------------
/** Weekly utilization used between two times, from the probe's readings (S2): the last reading at
 *  or before `from` to the last at or before `to`. Null when either end has no reading, or the
 *  utilization fell in between (a reset inside the span). */
function usedBetween(readings, from, to) {
    const at = (t) => {
        let found = null;
        for (const r of readings)
            if (((0, budget_1.isoMs)(r.at) ?? Infinity) <= t)
                found = r;
        return found;
    };
    const start = at(from);
    const end = at(to);
    if (!start || !end)
        return null;
    let prev = start.u;
    for (const r of readings) {
        const t = (0, budget_1.isoMs)(r.at) ?? 0;
        if (t <= ((0, budget_1.isoMs)(start.at) ?? 0) || t > to)
            continue;
        if (r.u + budget_1.EPSILON < prev)
            return null;
        prev = r.u;
    }
    return Math.max(0, end.u - start.u);
}
/** `pct = costWeight / W × Δu` (in percent), with an honest confidence: `high` only when the unit
 *  ran alone and everything was read; `medium` when it shared the window; `low` when anything
 *  was missing. Splitting by priced-token share is an assumption about how the weekly limit
 *  counts, which is why confidence exists at all. */
function attribute(input) {
    const lowInputs = !input.transcriptsFound || input.costWeight === null || input.windowUsed === null || input.degraded || !(input.windowWeight > 0);
    if (lowInputs) {
        const pct = input.costWeight !== null && input.windowUsed !== null && input.windowWeight > 0 && !input.degraded
            ? round3((input.costWeight / input.windowWeight) * input.windowUsed * 100)
            : null;
        return { pct, confidence: 'low', overlap: input.overlap };
    }
    const pct = round3((input.costWeight / input.windowWeight) * input.windowUsed * 100);
    return { pct, confidence: input.overlap > 0 ? 'medium' : 'high', overlap: input.overlap };
}
function round3(n) {
    return Math.round(n * 1000) / 1000;
}
/** The most other units (from `spans`) running at one time during [from, to]. */
function maxOverlap(from, to, spans) {
    const inside = spans.filter((s) => s.from < to && s.to > from);
    const points = [from, ...inside.map((s) => Math.max(s.from, from))];
    let most = 0;
    for (const p of points)
        most = Math.max(most, inside.filter((s) => s.from <= p && s.to > p).length);
    return most;
}
exports.ESTIMATE_DAYS = 30;
/** Nearest-rank percentile of sorted values. */
function percentile(sorted, p) {
    if (sorted.length === 0)
        return null;
    const rank = Math.max(1, Math.ceil(p * sorted.length));
    return sorted[Math.min(sorted.length, rank) - 1];
}
function ceil1(n) {
    return Math.ceil(n * 10 - budget_1.EPSILON) / 10;
}
/** What a unit of `kind` and `size` usually costs: the last 30 days of history, this repo's own
 *  samples first when there are at least 5. p90 when unsure (`low`), else p50 rounded up. */
function estimate(units, q) {
    const since = q.now - exports.ESTIMATE_DAYS * 86_400_000;
    const pool = units.filter((u) => u.kind === q.kind && u.size?.bucket === q.size && typeof u.pct === 'number' && Number.isFinite(u.pct) && ((0, budget_1.isoMs)(u.at) ?? 0) >= since);
    const own = q.repo ? pool.filter((u) => (u.repo ?? '').toLowerCase() === q.repo.toLowerCase()) : [];
    const useOwn = own.length >= 5;
    const samples = useOwn ? own : pool;
    const basis = `last ${exports.ESTIMATE_DAYS} days, ${useOwn ? `this repo (${q.repo})` : q.repo ? `all repos (fewer than 5 from ${q.repo})` : 'all repos'}`;
    const base = { v: 1, kind: q.kind, size: q.size, repo: q.repo, basis };
    if (samples.length === 0)
        return { ...base, estimatePct: null, p50Pct: null, p90Pct: null, samples: 0, confidence: 'none' };
    const sorted = samples.map((u) => u.pct).sort((a, b) => a - b);
    const p50 = percentile(sorted, 0.5);
    const p90 = percentile(sorted, 0.9);
    const lowShare = samples.filter((u) => u.confidence === 'low').length / samples.length;
    const n = samples.length;
    let confidence;
    if (n < 5 || lowShare > 0.5)
        confidence = 'low';
    else if (n < 20)
        confidence = 'medium';
    else
        confidence = 'high';
    return {
        ...base,
        estimatePct: confidence === 'low' ? ceil1(p90) : ceil1(p50),
        p50Pct: p50,
        p90Pct: p90,
        samples: n,
        confidence
    };
}
/** Exit codes of the `budget` CLI (S10). Not 1: node uses it for an uncaught error. */
exports.EXIT = { ok: 0, doesNotFit: 10, unknown: 20, badInput: 2 };
function pct1(fraction) {
    return fraction === null ? null : Math.round(fraction * 1000) / 10;
}
/** Does `count` units of `estimatePct` (percent of weekly) fit today? Reads the decision only. */
function fit(q) {
    const decision = (0, budget_1.decide)({ now: q.now, state: q.state, settings: q.settings, kind: 'new-work', attended: false, estimatePct: q.estimatePct });
    const base = {
        v: 1,
        verdict: 'unknown',
        estimatePct: q.estimatePct,
        count: q.count,
        fitCount: null,
        remainingTodayPct: pct1(decision.remainingToday),
        remainingWeekPct: pct1(decision.remainingWeek),
        binding: null,
        resumeAt: null,
        readingAgeMin: decision.readingAgeMin,
        stale: decision.stale,
        confidence: q.confidence,
        reason: ''
    };
    if (!q.settings.enabled)
        return { ...base, reason: 'the daily budget is disabled (budgetEnabled = false): no answer; a planner decides on its own' };
    if (decision.verdict === 'allow-stale')
        return { ...base, reason: decision.warning ?? decision.reason };
    if (q.estimatePct === null)
        return { ...base, reason: q.noEstimate ?? 'no estimate' };
    if (decision.verdict === 'pause') {
        return {
            ...base,
            verdict: 'does-not-fit',
            fitCount: 0,
            binding: decision.binding,
            resumeAt: decision.resumeAt !== null ? new Date(decision.resumeAt).toISOString() : null,
            reason: decision.reason
        };
    }
    const room = Math.min(decision.remainingToday ?? 0, decision.remainingWeek ?? 0) * 100;
    const each = q.estimatePct;
    const fitCount = each <= 0 ? q.count : Math.min(q.count, Math.max(0, Math.floor(room / each + budget_1.EPSILON)));
    // remainingToday is already min(cap room, week room): compare the cap's own room to the week's.
    const roomToday = (decision.cap - (decision.today ?? 0)) * 100;
    const roomWeek = (decision.remainingWeek ?? 0) * 100;
    // What runs out first: the day's share, or the week before its floor.
    const binding = roomWeek + budget_1.EPSILON < roomToday ? 'weekly-floor' : 'daily';
    // The daily room comes back when the budget day ends (D10), the week's at its reset.
    const resumeAt = binding === 'weekly-floor' ? decision.resetsAt : decision.day?.end ?? null;
    if (fitCount >= q.count && each * q.count <= room + budget_1.EPSILON) {
        return { ...base, verdict: 'fits', fitCount, reason: `${q.count} × ${each}% fits in ${Math.round(room * 10) / 10}% left today` };
    }
    return {
        ...base,
        verdict: 'does-not-fit',
        fitCount,
        binding,
        resumeAt: resumeAt !== null ? new Date(resumeAt).toISOString() : null,
        reason: `${fitCount} of ${q.count} × ${each}% fit in ${Math.round(room * 10) / 10}% left ${binding === 'daily' ? 'today' : 'before the weekly floor'}`
    };
}
