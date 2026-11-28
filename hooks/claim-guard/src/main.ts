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
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { ghClient, ghRunner, gitRunner, listLabeledPrs, parseGitHubRemote } from '../../../src/gh'
import { CLAIM_LABEL, isValidHolder } from '../../../src/claim'
import { findWrites } from '../../../src/guard'
import { cached, denyOutput, evaluate, parseOwners, type CacheStore, type HookDeps, type HookPayload } from './core'

declare const process: {
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  exitCode?: number
}

function fileCache(dir: string): CacheStore {
  const file = (key: string) => `${dir}/${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`
  return {
    read(key) {
      try {
        return JSON.parse(readFileSync(file(key), 'utf8')) as { at: number; value: unknown }
      } catch {
        return null
      }
    },
    write(key, entry) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        const tmp = `${file(key)}.${Date.now()}.${Math.random().toString(36).slice(2)}`
        writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 })
        renameSync(tmp, file(key))
      } catch {
        // A cache that cannot be written only costs a GitHub read next time.
      }
    }
  }
}

function realDeps(env: Record<string, string | undefined>): HookDeps {
  const run = ghRunner(env.LOOMWRIGHT_CLAIM_GH || undefined)
  const github = ghClient(run)
  const git = gitRunner()
  const ttlSeconds = Number(env.LOOMWRIGHT_CLAIM_CACHE_SECONDS ?? '15')
  const ttlMs = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds * 1000 : 0
  const store = fileCache(env.LOOMWRIGHT_CLAIM_CACHE_DIR || `${tmpdir()}/loomwright-claim-guard`)
  const holder = (env.LOOMWRIGHT_CLAIM_HOLDER ?? '').trim()
  return {
    async gitContext(raw) {
      const path = raw.startsWith('~') ? `${homedir()}${raw.slice(1)}` : raw
      try {
        await git(['-C', path, 'rev-parse', '--show-toplevel'])
      } catch {
        return null
      }
      let branch: string | null = null
      try {
        branch = (await git(['-C', path, 'symbolic-ref', '--short', '-q', 'HEAD'])).trim() || null
      } catch {
        branch = null // detached HEAD
      }
      let repo: string | null = null
      try {
        repo = parseGitHubRemote(await git(['-C', path, 'remote', 'get-url', 'origin']))
      } catch {
        repo = null
      }
      return { repo, branch, path: raw }
    },
    labeledPrs: (repo) =>
      cached(store, `pulls-${repo.toLowerCase()}`, ttlMs, Date.now(), () => listLabeledPrs(run, repo, CLAIM_LABEL)),
    comments: (repo, pr) =>
      cached(store, `comments-${repo.toLowerCase()}-${pr}`, ttlMs, Date.now(), () => github.listComments(repo, pr)),
    holder: holder && isValidHolder(holder) ? holder : null,
    owners: parseOwners(env.LOOMWRIGHT_CLAIM_OWNERS),
    now: () => Date.now()
  }
}

async function main(): Promise<void> {
  const env = process.env
  if ((env.LOOMWRIGHT_CLAIM_GUARD ?? '').toLowerCase() === 'off') return
  let payload: HookPayload
  try {
    payload = JSON.parse(readFileSync(0, 'utf8')) as HookPayload
  } catch {
    return // Not a PreToolUse payload this hook understands: nothing to guard.
  }
  let result: Awaited<ReturnType<typeof evaluate>>
  try {
    result = await evaluate(payload, realDeps(env))
  } catch (error) {
    // evaluate() catches its own GitHub errors; reaching here is a bug in this file. Fail closed
    // for a PR write, open for anything else, so a bug cannot stop every Bash call.
    const command = (payload.tool_input as { command?: unknown } | undefined)?.command
    if (typeof command !== 'string' || findWrites(command).length === 0) return
    result = { decision: 'deny', reason: `Loomwright claim guard failed (${String((error as Error)?.message ?? error)}); refusing this PR write.` }
  }
  const why = result.decision === 'deny' ? result.reason : result.why
  if (env.LOOMWRIGHT_CLAIM_GUARD_LOG && why !== 'no PR write' && why !== 'not a Bash command') {
    try {
      const command = (payload.tool_input as { command?: string } | undefined)?.command ?? ''
      appendFileSync(
        env.LOOMWRIGHT_CLAIM_GUARD_LOG,
        `${new Date().toISOString()} ${result.decision} ${JSON.stringify(command.slice(0, 200))} ` +
          `${JSON.stringify(why)}\n`
      )
    } catch {
      // Logging is best effort.
    }
  }
  if (result.decision === 'deny') process.stdout.write(`${denyOutput(result.reason)}\n`)
}

void main()
