"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// Entry point Claude Code runs for each PreToolUse call (see hooks/claim-guard/README.md). Reads
// the hook payload on stdin, decides with core.ts, and prints a deny decision or nothing.
//
// Environment (the session's own, which the hook inherits):
//   LOOMWRIGHT_CLAIM_HOLDER         who this session is; its own claims never block it
//   LOOMWRIGHT_CLAIM_OWNERS         repo owners to guard, comma/space separated (default vikashruhilgit)
//   LOOMWRIGHT_CLAIM_GUARD=off      turn the guard off for this session
//   LOOMWRIGHT_CLAIM_CACHE_SECONDS  how long GitHub reads are reused (default 15, 0 = never)
//   LOOMWRIGHT_CLAIM_CACHE_DIR      where they are kept (default <tmpdir>/loomwright-claim-guard)
//   LOOMWRIGHT_CLAIM_GUARD_LOG      append one line per PR-write decision to this file
//   LOOMWRIGHT_CLAIM_GH             path to gh (default: gh on PATH, then Homebrew's)
//   LOOMWRIGHT_GUARD_STORE          the plugin store file to read project policies from (owner and
//                                   tests; default: src/store-path.ts's resolution)
//   LOOMWRIGHT_UNATTENDED, LOOMWRIGHT_RUN_ID, LOOMWRIGHT_BUDGET
//                                   the daily usage budget: an unattended session's command that
//                                   starts new work is refused over the cap (docs/BUDGET.md)
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const approvals_fs_1 = require("../../../src/approvals-fs");
const gh_1 = require("../../../src/gh");
const claim_1 = require("../../../src/claim");
const guard_1 = require("../../../src/guard");
const policy_1 = require("../../../src/policy");
const settings_guard_1 = require("../../../src/settings-guard");
const store_path_1 = require("../../../src/store-path");
const budget_gate_1 = require("../../../src/budget-gate");
const budget_io_1 = require("./budget-io");
const core_1 = require("./core");
/** This hook's own `<checkout>/hooks/claim-guard` (main.js is `lib/hooks/claim-guard/src/main.js` in it). */
function ownGuardDir() {
    const at = __filename.replace(/\\/g, '/').lastIndexOf('/lib/hooks/claim-guard/src/');
    return at > 0 ? __filename.replace(/\\/g, '/').slice(0, at) : null;
}
function readJson(file) {
    try {
        return JSON.parse((0, node_fs_1.readFileSync)(file, 'utf8'));
    }
    catch {
        return null; // Missing or unreadable: no projects set up.
    }
}
function resolveReal(path) {
    try {
        return (0, node_fs_1.realpathSync)(path);
    }
    catch {
        // A file that does not exist yet: its folder may still be a link.
        const at = path.lastIndexOf('/');
        if (at <= 0)
            return null;
        try {
            return `${(0, node_fs_1.realpathSync)(path.slice(0, at))}${path.slice(at)}`;
        }
        catch {
            return null;
        }
    }
}
function fileCache(dir) {
    const file = (key) => `${dir}/${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
    return {
        read(key) {
            try {
                return JSON.parse((0, node_fs_1.readFileSync)(file(key), 'utf8'));
            }
            catch {
                return null;
            }
        },
        write(key, entry) {
            try {
                (0, node_fs_1.mkdirSync)(dir, { recursive: true, mode: 0o700 });
                const tmp = `${file(key)}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
                (0, node_fs_1.writeFileSync)(tmp, JSON.stringify(entry), { mode: 0o600 });
                (0, node_fs_1.renameSync)(tmp, file(key));
            }
            catch {
                // A cache that cannot be written only costs a GitHub read next time.
            }
        }
    };
}
function realDeps(env) {
    const run = (0, gh_1.ghRunner)(env.LOOMWRIGHT_CLAIM_GH || undefined);
    const github = (0, gh_1.ghClient)(run);
    const git = (0, gh_1.gitRunner)();
    const ttlSeconds = Number(env.LOOMWRIGHT_CLAIM_CACHE_SECONDS ?? '15');
    const ttlMs = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds * 1000 : 0;
    const store = fileCache(env.LOOMWRIGHT_CLAIM_CACHE_DIR || `${(0, node_os_1.tmpdir)()}/loomwright-claim-guard`);
    const holder = (env.LOOMWRIGHT_CLAIM_HOLDER ?? '').trim();
    const home = (0, node_os_1.homedir)();
    // The store (src/store-path.ts). None at all: nothing is set up on this machine, so no project
    // policy applies. Ambiguous: a PR write needs project policy and which policy is live is
    // unknown, so projects() throws and main() refuses that write with the resolver's message;
    // anything else runs. Either way the settings guard still protects every
    // [<source>.]loomwright-orca folder by pattern.
    const pluginStore = (0, store_path_1.resolveStoreOnDisk)(env, home);
    const storeDir = pluginStore.ok ? pluginStore.dir : null;
    let userSettings = '';
    try {
        userSettings = (0, node_fs_1.readFileSync)(`${home}/.claude/settings.json`, 'utf8');
    }
    catch {
        userSettings = '';
    }
    const own = ownGuardDir();
    const guardDirs = [...new Set([...(own ? [own] : []), ...(0, settings_guard_1.installedGuardDirs)(userSettings)])];
    return {
        projects: () => {
            if (pluginStore.ok)
                return (0, policy_1.policiesFromStore)(readJson(pluginStore.file));
            if (pluginStore.how === 'none')
                return [];
            throw new Error(`Loomwright store: ${pluginStore.message}`);
        },
        approvals: storeDir ? (0, approvals_fs_1.fsApprovalStore)((0, approvals_fs_1.approvalsDir)(storeDir)) : null,
        paths: (0, settings_guard_1.guardPaths)({ platform: (0, node_os_1.platform)(), home, appData: env.APPDATA, guardDirs, storeDir }),
        realpath: resolveReal,
        async remoteRepo(path, remote) {
            try {
                return (0, gh_1.parseGitHubRemote)(await git(['-C', path ?? '.', 'remote', 'get-url', remote]));
            }
            catch {
                return null;
            }
        },
        async gitContext(raw) {
            const path = raw.startsWith('~') ? `${(0, node_os_1.homedir)()}${raw.slice(1)}` : raw;
            try {
                await git(['-C', path, 'rev-parse', '--show-toplevel']);
            }
            catch {
                return null;
            }
            let branch = null;
            try {
                branch = (await git(['-C', path, 'symbolic-ref', '--short', '-q', 'HEAD'])).trim() || null;
            }
            catch {
                branch = null; // detached HEAD
            }
            let repo = null;
            try {
                repo = (0, gh_1.parseGitHubRemote)(await git(['-C', path, 'remote', 'get-url', 'origin']));
            }
            catch {
                repo = null;
            }
            return { repo, branch, path: raw };
        },
        labeledPrs: (repo) => (0, core_1.cached)(store, `pulls-${repo.toLowerCase()}`, ttlMs, Date.now(), () => (0, gh_1.listLabeledPrs)(run, repo, claim_1.CLAIM_LABEL)),
        comments: (repo, pr) => (0, core_1.cached)(store, `comments-${repo.toLowerCase()}-${pr}`, ttlMs, Date.now(), () => github.listComments(repo, pr)),
        holder: holder && (0, claim_1.isValidHolder)(holder) ? holder : null,
        owners: (0, core_1.parseOwners)(env.LOOMWRIGHT_CLAIM_OWNERS),
        now: () => Date.now()
    };
}
async function main() {
    const env = process.env;
    let payload;
    try {
        payload = JSON.parse((0, node_fs_1.readFileSync)(0, 'utf8'));
    }
    catch {
        return; // Not a PreToolUse payload this hook understands: nothing to guard.
    }
    // The daily usage budget first: an unattended session starting new work over the cap. Pure text
    // unless the command starts work; then two file reads (the cache, the settings mirror). Any
    // error lets the call through (the budget fails open).
    const command = payload.tool_input?.command;
    if (payload.tool_name === 'Bash' && typeof command === 'string') {
        let budget = null;
        try {
            budget = (0, budget_gate_1.toolGate)({ env, command, read: () => (0, budget_io_1.readBudget)(env, (0, node_os_1.homedir)()) });
        }
        catch {
            budget = null;
        }
        if (budget) {
            process.stdout.write(`${(0, core_1.denyOutput)(budget.deny)}\n`);
            return;
        }
    }
    // The claim guard's own switch (the budget has LOOMWRIGHT_BUDGET).
    if ((env.LOOMWRIGHT_CLAIM_GUARD ?? '').toLowerCase() === 'off')
        return;
    let result;
    try {
        result = await (0, core_1.evaluate)(payload, realDeps(env));
    }
    catch (error) {
        // evaluate() catches its own GitHub errors; reaching here is a bug in this file. Fail closed
        // for a PR write, open for anything else, so a bug cannot stop every Bash call.
        const command = payload.tool_input?.command;
        if (typeof command !== 'string' || (0, guard_1.findWrites)(command).length === 0)
            return;
        result = { decision: 'deny', reason: `Loomwright claim guard failed (${String(error?.message ?? error)}); refusing this PR write.` };
    }
    const why = result.decision === 'deny' ? result.reason : result.why;
    if (env.LOOMWRIGHT_CLAIM_GUARD_LOG && why !== 'no PR write' && why !== 'not a Bash command') {
        try {
            const command = payload.tool_input?.command ?? '';
            (0, node_fs_1.appendFileSync)(env.LOOMWRIGHT_CLAIM_GUARD_LOG, `${new Date().toISOString()} ${result.decision} ${JSON.stringify(command.slice(0, 200))} ` +
                `${JSON.stringify(why)}\n`);
        }
        catch {
            // Logging is best effort.
        }
    }
    if (result.decision === 'deny')
        process.stdout.write(`${(0, core_1.denyOutput)(result.reason)}\n`);
}
void main();
