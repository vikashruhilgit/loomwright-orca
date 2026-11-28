"use strict";
// Per-project settings: what the merge bot (piece B) will read for each GitHub repo, set up once
// by the owner in the panel. Pure: no Orca or Node imports. src/worker.ts reads GitHub and the
// bot list, then hands this module plain data; the settings themselves live in the plugin's own
// storage (`orca.storage`, key `project:<owner>/<repo>`), never in the repo, so an agent working
// the repo cannot rewrite its own merge rule. docs/PROJECTS.md is the contract.
Object.defineProperty(exports, "__esModule", { value: true });
exports.STORAGE_PREFIX = exports.PR_MERGE_BOT = exports.ASK_VIA = exports.MERGE_METHODS = exports.MERGE_RULES = void 0;
exports.isRepo = isRepo;
exports.storageKey = storageKey;
exports.draftProblems = draftProblems;
exports.effectiveRule = effectiveRule;
exports.settle = settle;
exports.nextSteps = nextSteps;
exports.skillInstallCommand = skillInstallCommand;
exports.nextStepGuide = nextStepGuide;
exports.parseProtection = parseProtection;
exports.reposNamed = reposNamed;
exports.botsServing = botsServing;
exports.parseBotList = parseBotList;
exports.MERGE_RULES = ['ask', 'auto-when-green'];
exports.MERGE_METHODS = ['squash', 'merge', 'rebase'];
exports.ASK_VIA = ['orca-item', 'slack'];
exports.PR_MERGE_BOT = 'pr-merge';
exports.STORAGE_PREFIX = 'project:';
/** GitHub owners are letters, digits and dashes; repo names add `_` and `.`, but are never `.` or `..`. */
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;
/** A git ref name, conservatively: no spaces, `..`, `~^:?*[\`, leading `-` or trailing `.lock`. */
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
/** Orca bot names as `orca bot list` prints them. */
const BOT_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const CHECK_RE = /^[^\n\r]{1,200}$/;
/** A merger: a holder id, or a prefix pattern ending in `*` (`loomwright@*`). */
const MERGER_RE = /^[A-Za-z0-9._:@/+-]{1,100}\*?$/;
function isRepo(value) {
    return typeof value === 'string' && REPO_RE.test(value);
}
function storageKey(repo) {
    return `${exports.STORAGE_PREFIX}${repo.toLowerCase()}`;
}
/** Malformed input (wrong types, bad names): a programming or typing error, thrown by the worker
 *  as `invalid_params`. Returns the problems, empty when the draft is well formed. */
function draftProblems(draft) {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft))
        return ['project must be an object'];
    const d = draft;
    const problems = [];
    if (!isRepo(d.repo))
        problems.push(`repo must be owner/name, got ${JSON.stringify(d.repo ?? null)}`);
    if (typeof d.baseBranch !== 'string' || d.baseBranch.trim() === '')
        problems.push('baseBranch is missing');
    else if (!BRANCH_RE.test(d.baseBranch.trim()))
        problems.push(`baseBranch is not a branch name: ${d.baseBranch}`);
    if (!exports.MERGE_RULES.includes(d.mergeRule)) {
        problems.push(`mergeRule must be one of ${exports.MERGE_RULES.join(', ')}, got ${JSON.stringify(d.mergeRule ?? null)}`);
    }
    if (d.mergeMethod !== undefined && !exports.MERGE_METHODS.includes(d.mergeMethod)) {
        problems.push(`mergeMethod must be one of ${exports.MERGE_METHODS.join(', ')}`);
    }
    if (d.deleteBranch !== undefined && typeof d.deleteBranch !== 'boolean')
        problems.push('deleteBranch must be true or false');
    if (d.loomwright !== undefined && typeof d.loomwright !== 'boolean')
        problems.push('loomwright must be true or false');
    if (d.requiredChecks !== undefined && d.requiredChecks !== 'all') {
        if (!Array.isArray(d.requiredChecks) || !d.requiredChecks.every((c) => typeof c === 'string' && CHECK_RE.test(c))) {
            problems.push("requiredChecks must be 'all' or a list of check names");
        }
    }
    if (d.devBot !== undefined && d.devBot !== null && (typeof d.devBot !== 'string' || !BOT_RE.test(d.devBot.trim()))) {
        problems.push(`devBot is not a bot name: ${JSON.stringify(d.devBot)}`);
    }
    if (d.askVia !== undefined && !exports.ASK_VIA.includes(d.askVia))
        problems.push(`askVia must be one of ${exports.ASK_VIA.join(', ')}`);
    if (d.mergers !== undefined) {
        if (!Array.isArray(d.mergers) || d.mergers.length > 20 || !d.mergers.every((m) => typeof m === 'string' && MERGER_RE.test(m.trim()))) {
            problems.push('mergers must be a list of at most 20 holder ids or prefix patterns ending in * (letters, digits and . _ : @ / + -)');
        }
    }
    if (d.askBeforePush !== undefined && typeof d.askBeforePush !== 'boolean')
        problems.push('askBeforePush must be true or false');
    return problems;
}
/** `ask` when the branch needs an approving review: GitHub will not let the owner's account
 *  approve its own PR, so the owner approves and the merge bot merges after (design, limit 2). */
function effectiveRule(rule, protection) {
    if (rule === 'auto-when-green' && protection && protection.approvingReviews > 0) {
        return {
            rule: 'ask',
            forcedBy: `branch protection requires ${protection.approvingReviews} approving review(s), so the owner ` +
                'approves each PR and the merge bot merges after'
        };
    }
    return { rule, forcedBy: null };
}
/** A well-formed draft against what GitHub said: the settings to store, or why not. */
function settle(draft, probe, now) {
    if (probe.status !== 'ok')
        return { ok: false, reason: probe.reason ?? probe.status };
    const method = draft.mergeMethod ?? 'squash';
    if (probe.allowedMergeMethods.length > 0 && !probe.allowedMergeMethods.includes(method)) {
        return {
            ok: false,
            reason: `${draft.repo} does not allow ${method} merges (allowed: ${probe.allowedMergeMethods.join(', ')})`
        };
    }
    const ruleset = probe.protection?.rulesetMergeMethods;
    if (ruleset && ruleset.length > 0 && !ruleset.includes(method)) {
        return { ok: false, reason: `a ruleset on ${draft.baseBranch} allows only ${ruleset.join(', ')} merges, not ${method}` };
    }
    const { rule, forcedBy } = effectiveRule(draft.mergeRule, probe.protection);
    const notes = [];
    if (forcedBy)
        notes.push(`Merge rule is "ask": ${forcedBy}.`);
    if (probe.inOrca === false)
        notes.push(`${draft.repo} is not a project in Orca yet; add it before a dev bot can work it.`);
    if (draft.askVia === 'slack')
        notes.push('Asking on Slack is not built yet; the merge bot will use an Orca item until it is.');
    return {
        ok: true,
        notes,
        project: {
            repo: draft.repo,
            baseBranch: draft.baseBranch.trim(),
            mergeRule: draft.mergeRule,
            effectiveRule: rule,
            forcedBy,
            mergeMethod: method,
            deleteBranch: draft.deleteBranch ?? true,
            requiredChecks: draft.requiredChecks ?? 'all',
            loomwright: draft.loomwright ?? false,
            devBot: draft.devBot ? draft.devBot.trim() : null,
            askVia: draft.askVia ?? 'orca-item',
            mergers: [...new Set((draft.mergers ?? []).map((m) => m.trim()).filter((m) => m && m !== exports.PR_MERGE_BOT))],
            askBeforePush: draft.askBeforePush ?? false,
            protection: probe.protection,
            savedAt: new Date(now).toISOString()
        }
    };
}
/** What to propose after a save: adopt the dev bot already serving the repo or a typed one, else
 *  propose `<project>-dev`; and the shared `pr-merge` bot once, while there is none. */
function nextSteps(project, bots) {
    const steps = [];
    if (project.devBot)
        steps.push({ kind: 'adopt-dev-bot', bot: project.devBot });
    else
        steps.push({ kind: 'propose-dev-bot', name: `${project.repo.split('/')[1]}-dev` });
    // An unreadable bot list (null) proposes nothing it cannot check: pr-merge may already exist.
    if (bots && !bots.some((b) => b.toLowerCase() === exports.PR_MERGE_BOT))
        steps.push({ kind: 'propose-pr-merge-bot', name: exports.PR_MERGE_BOT });
    return steps;
}
/** `install.sh` of the skill a dev bot needs, from a loomwright-orca checkout. The plugin cannot
 *  learn where its checkout is, so `<checkout>` stays for the owner to fill in. */
function skillInstallCommand(bot) {
    return `bash <checkout>/skills/loomwright-handoff/install.sh ${bot}`;
}
/** The text the panel shows for a next step. Bot creation goes through `orca bot create --offer`,
 *  which only a bot's chat can run, and creates nothing until the owner presses Create bot. */
function nextStepGuide(step, repo) {
    const skillText = (bot) => `Install the loomwright-handoff skill: run \`${skillInstallCommand(bot)}\` (<checkout> is a loomwright-orca checkout that stays put), then follow it for every PR you open on ${repo}: take the claim when you open it, hand it to pr-merge with handoff-step.js when it is ready, and close out with reply-step.js when pr-merge answers.`;
    if (step.kind === 'adopt-dev-bot') {
        return {
            title: `Give ${step.bot} the loomwright-handoff skill`,
            description: `${step.bot} serves ${repo}. Its PRs go to pr-merge once it has the skill.`,
            lines: [{ where: `Send this to ${step.bot} (or to Tony, naming ${step.bot}):`, text: skillText(step.bot) }]
        };
    }
    if (step.kind === 'propose-dev-bot') {
        return {
            title: `Create dev bot ${step.name}`,
            description: 'A plugin cannot create bots. A bot proposes one as a card in its chat; it exists once you press Create bot.',
            lines: [
                {
                    where: "Ask a bot (Tony, say) to run this in its chat, then press Create bot on the card:",
                    text: `orca bot create --offer --name ${step.name} --purpose "I develop ${repo} in child worktrees, take the PR claim on each PR I open, and hand ready PRs to pr-merge with the loomwright-handoff skill."`
                },
                { where: `Then send this to ${step.name}:`, text: skillText(step.name) },
                { where: `Then pick ${step.name} as this project's dev bot here and save again.`, text: null }
            ]
        };
    }
    return {
        title: `Create the shared ${step.name} bot`,
        description: 'Once, for every project. It merges under each project\'s rule and never writes code.',
        lines: [
            {
                where: 'Ask a bot (Tony, say) to run this in its chat, then press Create bot on the card:',
                text: `orca bot create --offer --name ${step.name} --purpose "I merge finished pull requests for every project set up in the Loomwright Projects panel, under each project's rule, and I never write code."`
            },
            { where: `Then give ${step.name} the SOUL drafted in docs/bots/pr-merge.md (ask it to adopt that text as its SOUL.md).`, text: null }
        ]
    };
}
/** Branch protection from the classic endpoint (null when unprotected / unreadable, said by
 *  `classic`) and the branch rules endpoint (rulesets, readable without admin). */
function parseProtection(classic, rules) {
    const read = [];
    let approving = 0;
    const checks = new Set();
    let conversation = false;
    let methods = null;
    if (classic.state === 'protected') {
        const p = (classic.body ?? {});
        const count = p.required_pull_request_reviews?.required_approving_review_count ?? 0;
        approving = Math.max(approving, count);
        const named = [
            ...(p.required_status_checks?.contexts ?? []),
            ...(p.required_status_checks?.checks ?? []).map((c) => c.context)
        ];
        for (const c of named)
            checks.add(c);
        conversation ||= p.required_conversation_resolution?.enabled === true;
        read.push(`Branch protection: ${p.required_pull_request_reviews ? `${count} approving review(s) required` : 'no review required'}` +
            `, required checks: ${named.length ? [...new Set(named)].join(', ') : 'none'}` +
            (conversation ? ', conversations must be resolved' : ''));
    }
    else if (classic.state === 'unprotected') {
        read.push('Branch protection: none on this branch');
    }
    else {
        read.push(`Branch protection: could not be read${classic.why ? ` (${classic.why})` : ''}; rulesets still read`);
    }
    const ruleList = Array.isArray(rules) ? rules : [];
    for (const rule of ruleList) {
        const params = rule.parameters ?? {};
        if (rule.type === 'pull_request') {
            const count = typeof params.required_approving_review_count === 'number' ? params.required_approving_review_count : 0;
            approving = Math.max(approving, count);
            if (params.required_review_thread_resolution === true)
                conversation = true;
            const allowed = Array.isArray(params.allowed_merge_methods)
                ? params.allowed_merge_methods.filter((m) => exports.MERGE_METHODS.includes(m))
                : null;
            if (allowed && allowed.length < exports.MERGE_METHODS.length)
                methods = allowed;
            read.push(`Ruleset${rule.ruleset_source ? ` (${rule.ruleset_source})` : ''}: pull request rule, ${count} approving review(s)` +
                (params.required_review_thread_resolution === true ? ', threads must be resolved' : '') +
                (allowed ? `, merge methods ${allowed.join('/')}` : ''));
        }
        else if (rule.type === 'required_status_checks') {
            const list = Array.isArray(params.required_status_checks)
                ? params.required_status_checks.map((c) => c.context ?? '').filter(Boolean)
                : [];
            for (const c of list)
                checks.add(c);
            read.push(`Ruleset: required checks ${list.join(', ') || 'none'}`);
        }
    }
    if (ruleList.length === 0)
        read.push('Rulesets: none apply to this branch');
    return {
        classic: classic.state,
        approvingReviews: approving,
        requiredChecks: [...checks],
        conversationResolution: conversation,
        rulesetMergeMethods: methods,
        read
    };
}
/** The `owner/repo` names a bot's description mentions (`orca bot list` gives no structured
 *  repo field; the bots that serve a project say so in their description, e.g. "github
 *  vikashruhilgit/loomwright"). Lower-cased. */
function reposNamed(text) {
    const out = new Set();
    const plain = text.replace(/(?:https?:\/\/)?(?:www\.)?github\.com[/:]/gi, ' ');
    for (const match of plain.matchAll(/(?<![A-Za-z0-9_.\/-])([A-Za-z0-9_-][A-Za-z0-9_.-]*)\/([A-Za-z0-9_-][A-Za-z0-9_.-]*)/g)) {
        const name = match[2].replace(/[.]+$/, '');
        if (!name)
            continue;
        out.add(`${match[1]}/${name}`.toLowerCase());
    }
    return [...out];
}
function botsServing(bots, repo) {
    const key = repo.toLowerCase();
    return bots.filter((bot) => reposNamed(bot.specialty).includes(key)).map((bot) => bot.name);
}
/** Parses `orca bot list --json`. */
function parseBotList(stdout) {
    const parsed = JSON.parse(stdout);
    if (parsed.ok === false)
        throw new Error(parsed.error?.message ?? 'orca bot list failed');
    const bots = parsed.result?.bots;
    if (!Array.isArray(bots))
        throw new Error('orca bot list: no bots in the answer');
    return bots.flatMap((raw) => {
        const b = raw;
        if (typeof b.name !== 'string')
            return [];
        return [
            {
                name: b.name,
                agent: typeof b.agent === 'string' ? b.agent : '',
                paused: b.paused === true,
                specialty: typeof b.specialty === 'string' ? b.specialty : ''
            }
        ];
    });
}
