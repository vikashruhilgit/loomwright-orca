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
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const gh_1 = require("../../../src/gh");
const claim_1 = require("../../../src/claim");
const guard_1 = require("../../../src/guard");
const core_1 = require("./core");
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
    return {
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
    if ((env.LOOMWRIGHT_CLAIM_GUARD ?? '').toLowerCase() === 'off')
        return;
    let payload;
    try {
        payload = JSON.parse((0, node_fs_1.readFileSync)(0, 'utf8'));
    }
    catch {
        return; // Not a PreToolUse payload this hook understands: nothing to guard.
    }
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
