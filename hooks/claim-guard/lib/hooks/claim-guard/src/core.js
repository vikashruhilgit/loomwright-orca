"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_OWNERS = void 0;
exports.parseOwners = parseOwners;
exports.ownedBy = ownedBy;
exports.evaluate = evaluate;
exports.denyOutput = denyOutput;
exports.cached = cached;
// The Claude Code PreToolUse half of the claim guard: decides one Bash tool call from GitHub
// directly, so it works in every Claude Code session — Orca terminal, Orca chat / structured
// worker, Orca bot, or plain `claude` — where the plugin's agent.tool.before hook does not reach
// (Orca hooks terminal agents only; see vikashruhilgit/loomwright-orca#3). It also refuses agent
// writes to the plugin's settings store (src/settings-guard.ts), on Bash and the file tools.
//
// It guards only repos whose owner is in `owners` (default vikashruhilgit, env
// LOOMWRIGHT_CLAIM_OWNERS). A write to any other repo, or one whose repo cannot be resolved, is
// allowed at once without calling GitHub, so a GitHub outage cannot block work elsewhere.
//
// Which commands write to which PR, and whether a claim refuses them, is NOT decided here: that
// is src/guard.ts (`findWrites`, `decide`), the same code the Orca worker runs, so the two cannot
// drift. This file only gathers what `decide` needs — the command's git context and the live
// claims on the repos it touches — and turns the answer into a hook decision.
const claim_1 = require("../../../src/claim");
const guard_1 = require("../../../src/guard");
const settings_guard_1 = require("../../../src/settings-guard");
exports.DEFAULT_OWNERS = ['vikashruhilgit'];
/** LOOMWRIGHT_CLAIM_OWNERS: comma- or space-separated owners. Unset or blank: the default. */
function parseOwners(value) {
    const owners = (value ?? '').split(/[\s,]+/).map((o) => o.trim()).filter(Boolean);
    return owners.length > 0 ? owners : [...exports.DEFAULT_OWNERS];
}
/** Whether the guard applies to `repo` (`owner/name`). An unknown repo is not ours to guard. */
function ownedBy(owners, repo) {
    if (!repo || !repo.includes('/'))
        return false;
    const owner = repo.slice(0, repo.indexOf('/')).toLowerCase();
    return owners.some((o) => o.toLowerCase() === owner);
}
const MARKER = '<!-- loomwright-claim v1';
function commandOf(payload) {
    if (payload.tool_name !== 'Bash')
        return null;
    const input = payload.tool_input;
    if (!input || typeof input !== 'object' || Array.isArray(input))
        return null;
    const command = input.command;
    return typeof command === 'string' ? command : null;
}
function unknownAt(path) {
    return { repo: null, branch: null, path };
}
/** The claims on `repo` that hold a PR now: labeled open PRs, plus `extraPrs` read directly
 *  (a marker without the label still counts for a PR the command names). */
async function liveClaims(deps, repo, extraPrs) {
    const out = [];
    const now = deps.now();
    const prs = await deps.labeledPrs(repo);
    const seen = new Set();
    const add = async (pr, branch, title) => {
        if (seen.has(pr))
            return;
        seen.add(pr);
        const held = (0, claim_1.winner)((0, claim_1.claimsFrom)(await deps.comments(repo, pr)), now);
        if (held)
            out.push({ repo, pr, branch, title, claim: held });
    };
    for (const pr of prs)
        await add(pr.number, pr.headRefName, pr.title);
    for (const pr of extraPrs) {
        const labeled = prs.find((p) => p.number === pr);
        await add(pr, labeled?.headRefName ?? '', labeled?.title ?? '');
    }
    return out;
}
/** Decides one PreToolUse call. Fails closed: when a command writes to a PR and the claims on
 *  its repo cannot be read, it is refused (the reason says why and how to retry). */
async function evaluate(payload, deps) {
    // The plugin's settings store (each project's merge rule) is read-only to agents, for every
    // tool and every repo; decided from the tool call alone, with no GitHub call.
    const settingsDeny = (0, settings_guard_1.settingsWriteDenial)(payload.tool_name, payload.tool_input);
    if (settingsDeny)
        return { decision: 'deny', reason: settingsDeny };
    const command = commandOf(payload);
    if (command === null)
        return { decision: 'allow', why: 'not a Bash command' };
    // The claim protocol's own writes (posting or renewing a marker) are never refused.
    if (command.includes(MARKER))
        return { decision: 'allow', why: 'claim protocol write' };
    const writes = (0, guard_1.findWrites)(command);
    if (writes.length === 0)
        return { decision: 'allow', why: 'no PR write' };
    try {
        const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : null;
        const context = (cwd ? await deps.gitContext(cwd) : null) ?? unknownAt(cwd);
        // Every `cd <dir>` / `git -C <dir>` path decide() will ask about, resolved the same way.
        const byPath = new Map();
        for (const target of writes) {
            if (!target.cwd)
                continue;
            const path = (0, guard_1.resolveCwd)(target.cwd, context.path);
            if (!byPath.has(path))
                byPath.set(path, await deps.gitContext(path));
        }
        const repoOf = (target) => {
            if (target.repo)
                return target.repo;
            const at = target.cwd ? byPath.get((0, guard_1.resolveCwd)(target.cwd, context.path)) ?? null : context;
            return at?.repo ?? null;
        };
        // GitHub repo names are case-insensitive: one lookup per repo, under its first spelling.
        const repos = new Map();
        for (const target of writes) {
            const repo = repoOf(target);
            if (!repo || !ownedBy(deps.owners, repo))
                continue;
            const key = repo.toLowerCase();
            if (!repos.has(key))
                repos.set(key, { name: repo, prs: new Set() });
            if (target.pr !== null)
                repos.get(key).prs.add(target.pr);
        }
        // Nothing in scope: every write goes to another owner's repo, or to one that cannot be
        // resolved (not a checkout, no -R, no PR URL). Allowed without a GitHub call.
        if (repos.size === 0)
            return { decision: 'allow', why: 'no write to a guarded owner' };
        const claims = [];
        for (const { name, prs } of repos.values())
            claims.push(...(await liveClaims(deps, name, prs)));
        const denied = (0, guard_1.decide)({
            line: command,
            context,
            contextOfPath: (path) => byPath.get(path) ?? null,
            claims,
            localHolder: deps.holder ?? '',
            now: deps.now(),
            inScope: (repo) => ownedBy(deps.owners, repo)
        });
        if (!denied)
            return { decision: 'allow', why: `checked ${[...repos.values()].map((r) => r.name).join(', ')}` };
        return {
            decision: 'deny',
            reason: `${denied.deny} If this session is the holder, set LOOMWRIGHT_CLAIM_HOLDER=${denied.claim.claim.holder} ` +
                'in its environment (or prefix the command with it).'
        };
    }
    catch (error) {
        return {
            decision: 'deny',
            reason: `Loomwright claim guard could not read PR claims (${firstLine(error.message)}), so this PR ` +
                'write is refused: the guard fails closed. Retry once GitHub (`gh auth status`) is reachable; the owner ' +
                `can turn the guard off for a session with LOOMWRIGHT_CLAIM_GUARD=off. Label: ${claim_1.CLAIM_LABEL}.`
        };
    }
}
function firstLine(text) {
    return text.split('\n')[0].slice(0, 300);
}
/** The PreToolUse output Claude Code honours for a deny: `hookSpecificOutput.permissionDecision`.
 *  (`{"ok": false}` is the prompt-hook response shape and is ignored by command hooks.) */
function denyOutput(reason) {
    return JSON.stringify({
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: reason
        }
    });
}
/** Reads through a short-lived cache: an entry younger than `ttlMs` is reused, anything else is
 *  fetched again. Fetch errors are never cached, so a failure is retried on the next call. */
async function cached(store, key, ttlMs, now, fetch) {
    if (ttlMs > 0) {
        const hit = store.read(key);
        if (hit && now - hit.at >= 0 && now - hit.at < ttlMs)
            return hit.value;
    }
    const value = await fetch();
    if (ttlMs > 0)
        store.write(key, { at: now, value });
    return value;
}
