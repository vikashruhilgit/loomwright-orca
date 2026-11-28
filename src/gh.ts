// The GitHubClient over the `gh` CLI, run as a child process of the worker. The worker does not
// inherit GITHUB_TOKEN-style variables, so this relies on `gh auth login` having stored a login
// in the keychain or ~/.config/gh, which `gh` reads with HOME alone.
import { execFile } from 'node:child_process'
import type { GitHubClient, IssueComment } from './claim'

export type GhRunner = (args: string[], options?: { cwd?: string }) => Promise<string>

/** Orca's launch PATH can miss Homebrew's bin on macOS, so try the usual places after `gh`. */
const FALLBACK_GH = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']

export function ghRunner(configured?: string): GhRunner {
  const candidates = configured ? [configured] : ['gh', ...FALLBACK_GH]
  let resolved: string | null = null
  const runWith = (bin: string, args: string[], cwd?: string) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        bin,
        args,
        { cwd, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            const code = (error as { code?: unknown }).code
            const wrapped = new Error(
              `gh ${args.slice(0, 3).join(' ')} failed: ${String(stderr || error.message).trim()}`
            ) as Error & { enoent?: boolean }
            wrapped.enoent = code === 'ENOENT'
            reject(wrapped)
          } else resolve(String(stdout))
        }
      )
    })
  return async (args, options) => {
    if (resolved) return runWith(resolved, args, options?.cwd)
    let last: unknown
    for (const bin of candidates) {
      try {
        const out = await runWith(bin, args, options?.cwd)
        resolved = bin
        return out
      } catch (error) {
        last = error
        if (!(error as { enoent?: boolean }).enoent) {
          resolved = bin
          throw error
        }
      }
    }
    throw last
  }
}

type RestComment = {
  id: number
  body?: string | null
  created_at: string
  user?: { login?: string } | null
  author_association?: string
}

function toComment(raw: RestComment): IssueComment {
  return {
    id: raw.id,
    body: raw.body ?? '',
    createdAt: raw.created_at,
    author: raw.user?.login ?? '',
    authorAssociation: raw.author_association ?? 'NONE'
  }
}

function checkRepo(repo: string): string {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`invalid repo: ${repo}`)
  return repo
}

export function ghClient(run: GhRunner): GitHubClient {
  return {
    async listComments(repo, pr) {
      const out = await run([
        'api',
        '--paginate',
        '--slurp',
        `repos/${checkRepo(repo)}/issues/${pr}/comments?per_page=100`
      ])
      const pages = JSON.parse(out) as RestComment[][]
      return pages.flat().map(toComment)
    },
    async createComment(repo, pr, body) {
      const out = await run([
        'api',
        '-X',
        'POST',
        `repos/${checkRepo(repo)}/issues/${pr}/comments`,
        '-f',
        `body=${body}`
      ])
      return toComment(JSON.parse(out) as RestComment)
    },
    async updateComment(repo, commentId, body) {
      await run([
        'api',
        '-X',
        'PATCH',
        `repos/${checkRepo(repo)}/issues/comments/${commentId}`,
        '-f',
        `body=${body}`
      ])
    },
    async deleteComment(repo, commentId) {
      await run(['api', '-X', 'DELETE', `repos/${checkRepo(repo)}/issues/comments/${commentId}`])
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
      ])
    },
    async removeLabel(repo, pr, label) {
      try {
        await run([
          'api',
          '-X',
          'DELETE',
          `repos/${checkRepo(repo)}/issues/${pr}/labels/${encodeURIComponent(label)}`
        ])
      } catch (error) {
        // 404: the label was not on the PR (or does not exist). Gone either way.
        if (!/HTTP 404|Label does not exist|Not Found/i.test(String((error as Error).message))) {
          throw error
        }
      }
    }
  }
}

export type LabeledPr = { number: number; title: string; headRefName: string; url: string }

/** Open PRs carrying the claim label: where the panel and the guard look for claims. Uses the
 *  REST pulls list, not `gh pr list --label`: that goes through GitHub search, whose index lags
 *  a label by seconds, so a refresh right after a take would drop the claim it just made. */
export async function listLabeledPrs(run: GhRunner, repo: string, label: string): Promise<LabeledPr[]> {
  const out = await run([
    'api',
    '--paginate',
    '--slurp',
    `repos/${checkRepo(repo)}/pulls?state=open&per_page=100`
  ])
  type RestPull = { number: number; title: string; html_url: string; head: { ref: string }; labels: { name: string }[] }
  const pulls = (JSON.parse(out) as RestPull[][]).flat()
  return pulls
    .filter((pull) => pull.labels.some((l) => l.name === label))
    .map((pull) => ({ number: pull.number, title: pull.title, headRefName: pull.head.ref, url: pull.html_url }))
}

export async function prInfo(run: GhRunner, repo: string, pr: number): Promise<LabeledPr> {
  const out = await run([
    'pr',
    'view',
    String(pr),
    '-R',
    checkRepo(repo),
    '--json',
    'number,title,headRefName,url'
  ])
  return JSON.parse(out) as LabeledPr
}

/** `owner/repo` from a workspace's `origin` remote, or null when it is not a GitHub remote. */
export async function repoOfPath(path: string, runGit: GhRunner): Promise<string | null> {
  try {
    const url = (await runGit(['-C', path, 'remote', 'get-url', 'origin'])).trim()
    return parseGitHubRemote(url)
  } catch {
    return null
  }
}

export function parseGitHubRemote(url: string): string | null {
  const match = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match ? `${match[1]}/${match[2]}` : null
}

export function gitRunner(): GhRunner {
  return (args, options) =>
    new Promise((resolve, reject) => {
      execFile('git', args, { cwd: options?.cwd, timeout: 10_000 }, (error, stdout) =>
        error ? reject(error) : resolve(String(stdout))
      )
    })
}
