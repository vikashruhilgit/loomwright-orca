"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ghRunner = ghRunner;
exports.ghClient = ghClient;
exports.listLabeledPrs = listLabeledPrs;
exports.prInfo = prInfo;
exports.repoOfPath = repoOfPath;
exports.parseGitHubRemote = parseGitHubRemote;
exports.gitRunner = gitRunner;
exports.repoInfo = repoInfo;
exports.branchExists = branchExists;
exports.branchProtection = branchProtection;
exports.branchRules = branchRules;
// The GitHubClient over the `gh` CLI, run as a child process of the worker. The worker does not
// inherit GITHUB_TOKEN-style variables, so this relies on `gh auth login` having stored a login
// in the keychain or ~/.config/gh, which `gh` reads with HOME alone.
const node_child_process_1 = require("node:child_process");
const child_env_1 = require("./child-env");
/** Orca's launch PATH can miss Homebrew's bin on macOS, so try the usual places after `gh`. */
const FALLBACK_GH = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'];
function ghRunner(configured) {
    const candidates = configured ? [configured] : ['gh', ...FALLBACK_GH];
    let resolved = null;
    const runWith = (bin, args, cwd) => new Promise((resolve, reject) => {
        (0, node_child_process_1.execFile)(bin, args, { cwd, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: (0, child_env_1.hostChildEnv)() }, (error, stdout, stderr) => {
            if (error) {
                const code = error.code;
                const wrapped = new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${String(stderr || error.message).trim()}`);
                wrapped.enoent = code === 'ENOENT';
                reject(wrapped);
            }
            else
                resolve(String(stdout));
        });
    });
    return async (args, options) => {
        if (resolved)
            return runWith(resolved, args, options?.cwd);
        let last;
        for (const bin of candidates) {
            try {
                const out = await runWith(bin, args, options?.cwd);
                resolved = bin;
                return out;
            }
            catch (error) {
                last = error;
                if (!error.enoent) {
                    resolved = bin;
                    throw error;
                }
            }
        }
        throw last;
    };
}
function toComment(raw) {
    return {
        id: raw.id,
        body: raw.body ?? '',
        createdAt: raw.created_at,
        author: raw.user?.login ?? '',
        authorAssociation: raw.author_association ?? 'NONE'
    };
}
function checkRepo(repo) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
        throw new Error(`invalid repo: ${repo}`);
    return repo;
}
function ghClient(run) {
    return {
        async listComments(repo, pr) {
            const out = await run([
                'api',
                '--paginate',
                '--slurp',
                `repos/${checkRepo(repo)}/issues/${pr}/comments?per_page=100`
            ]);
            const pages = JSON.parse(out);
            return pages.flat().map(toComment);
        },
        async createComment(repo, pr, body) {
            const out = await run([
                'api',
                '-X',
                'POST',
                `repos/${checkRepo(repo)}/issues/${pr}/comments`,
                '-f',
                `body=${body}`
            ]);
            return toComment(JSON.parse(out));
        },
        async updateComment(repo, commentId, body) {
            await run([
                'api',
                '-X',
                'PATCH',
                `repos/${checkRepo(repo)}/issues/comments/${commentId}`,
                '-f',
                `body=${body}`
            ]);
        },
        async deleteComment(repo, commentId) {
            await run(['api', '-X', 'DELETE', `repos/${checkRepo(repo)}/issues/comments/${commentId}`]);
        },
        async addLabel(repo, pr, label) {
            // The issues labels endpoint creates a label the repo does not have yet.
            await run([
                'api',
                '-X',
                'POST',
                `repos/${checkRepo(repo)}/issues/${pr}/labels`,
                '-f',
                `labels[]=${label}`
            ]);
        },
        async removeLabel(repo, pr, label) {
            try {
                await run([
                    'api',
                    '-X',
                    'DELETE',
                    `repos/${checkRepo(repo)}/issues/${pr}/labels/${encodeURIComponent(label)}`
                ]);
                return true;
            }
            catch (error) {
                // 404: the label was not on the PR (or does not exist). Gone either way.
                if (!/HTTP 404|Label does not exist|Not Found/i.test(String(error.message))) {
                    throw error;
                }
                return false;
            }
        }
    };
}
/** Open PRs carrying the claim label: where the panel and the guard look for claims. Uses the
 *  REST pulls list, not `gh pr list --label`: that goes through GitHub search, whose index lags
 *  a label by seconds, so a refresh right after a take would drop the claim it just made. */
async function listLabeledPrs(run, repo, label) {
    const out = await run([
        'api',
        '--paginate',
        '--slurp',
        `repos/${checkRepo(repo)}/pulls?state=open&per_page=100`
    ]);
    const pulls = JSON.parse(out).flat();
    return pulls
        .filter((pull) => pull.labels.some((l) => l.name === label))
        .map((pull) => ({ number: pull.number, title: pull.title, headRefName: pull.head.ref, url: pull.html_url }));
}
async function prInfo(run, repo, pr) {
    const out = await run([
        'pr',
        'view',
        String(pr),
        '-R',
        checkRepo(repo),
        '--json',
        'number,title,headRefName,url'
    ]);
    return JSON.parse(out);
}
/** `owner/repo` from a workspace's `origin` remote, or null when it is not a GitHub remote. */
async function repoOfPath(path, runGit) {
    try {
        const url = (await runGit(['-C', path, 'remote', 'get-url', 'origin'])).trim();
        return parseGitHubRemote(url);
    }
    catch {
        return null;
    }
}
function parseGitHubRemote(url) {
    const match = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
    return match ? `${match[1]}/${match[2]}` : null;
}
function gitRunner() {
    return (args, options) => new Promise((resolve, reject) => {
        (0, node_child_process_1.execFile)('git', args, { cwd: options?.cwd, timeout: 10_000, env: (0, child_env_1.hostChildEnv)() }, (error, stdout) => error ? reject(error) : resolve(String(stdout)));
    });
}
/** The repo, or null when GitHub says it does not exist (or this login cannot see it). */
async function repoInfo(run, repo) {
    try {
        const out = await run(['api', `repos/${checkRepo(repo)}`]);
        const raw = JSON.parse(out);
        return {
            fullName: raw.full_name,
            defaultBranch: raw.default_branch,
            // Without admin rights GitHub leaves the allow_* fields out: unknown counts as allowed.
            allowSquash: raw.allow_squash_merge ?? true,
            allowMerge: raw.allow_merge_commit ?? true,
            allowRebase: raw.allow_rebase_merge ?? true,
            deleteBranchOnMerge: raw.delete_branch_on_merge ?? false
        };
    }
    catch (error) {
        if (/HTTP 404|Not Found/i.test(error.message))
            return null;
        throw error;
    }
}
/** A branch name in a REST path: each segment encoded, the slashes kept. */
function encodePath(branch) {
    return branch.split('/').map(encodeURIComponent).join('/');
}
async function branchExists(run, repo, branch) {
    try {
        await run(['api', `repos/${checkRepo(repo)}/branches/${encodePath(branch)}`, '--jq', '.name']);
        return true;
    }
    catch (error) {
        if (/HTTP 404|Branch not found|Not Found/i.test(error.message))
            return false;
        throw error;
    }
}
/** Classic branch protection. GitHub answers 404 "Branch not protected" for an unprotected branch
 *  and a bare 404 / 403 when this login is not an admin, which is unreadable, not unprotected. */
async function branchProtection(run, repo, branch) {
    try {
        const out = await run(['api', `repos/${checkRepo(repo)}/branches/${encodePath(branch)}/protection`]);
        return { state: 'protected', body: JSON.parse(out) };
    }
    catch (error) {
        const message = error.message;
        if (/Branch not protected/i.test(message))
            return { state: 'unprotected' };
        if (/HTTP 40[34]|Not Found|Forbidden/i.test(message))
            return { state: 'unreadable', why: 'needs admin on the repo' };
        throw error;
    }
}
/** The ruleset rules that apply to a branch (readable without admin). */
async function branchRules(run, repo, branch) {
    const out = await run(['api', '--paginate', '--slurp', `repos/${checkRepo(repo)}/rules/branches/${encodePath(branch)}`]);
    return JSON.parse(out).flat();
}
