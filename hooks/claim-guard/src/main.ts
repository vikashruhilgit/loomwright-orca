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
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, platform, tmpdir } from 'node:os'
import { approvalsDir, fsApprovalStore } from '../../../src/approvals-fs'
import { ghClient, ghRunner, gitRunner, listLabeledPrs, parseGitHubRemote } from '../../../src/gh'
import { CLAIM_LABEL, isValidHolder } from '../../../src/claim'
import { findWrites } from '../../../src/guard'
import { policiesFromStore } from '../../../src/policy'
import { guardPaths, installedGuardDirs } from '../../../src/settings-guard'
import { resolveStoreOnDisk } from '../../../src/store-path'
import { toolGate } from '../../../src/budget-gate'
import { readBudget } from './budget-io'
import { cached, denyOutput, evaluate, parseOwners, type CacheStore, type HookDeps, type HookPayload } from './core'

declare const process: {
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  exitCode?: number
}
declare const __filename: string

/** This hook's own `<checkout>/hooks/claim-guard` (main.js is `lib/hooks/claim-guard/src/main.js` in it). */
function ownGuardDir(): string | null {
  const at = __filename.replace(/\\/g, '/').lastIndexOf('/lib/hooks/claim-guard/src/')
  return at > 0 ? __filename.replace(/\\/g, '/').slice(0, at) : null
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null // Missing or unreadable: no projects set up.
  }
}

function resolveReal(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    // A file that does not exist yet: its folder may still be a link.
    const at = path.lastIndexOf('/')
    if (at <= 0) return null
    try {
      return `${realpathSync(path.slice(0, at))}${path.slice(at)}`
    } catch {
      return null
    }
  }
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
  const home = homedir()
  // The store (src/store-path.ts). None at all: nothing is set up on this machine, so no project
  // policy applies. Ambiguous: a PR write needs project policy and which policy is live is
  // unknown, so projects() throws and main() refuses that write with the resolver's message;
  // anything else runs. Either way the settings guard still protects every
  // [<source>.]loomwright-orca folder by pattern.
  const pluginStore = resolveStoreOnDisk(env, home)
  const storeDir = pluginStore.ok ? pluginStore.dir : null
  let userSettings = ''
  try {
    userSettings = readFileSync(`${home}/.claude/settings.json`, 'utf8')
  } catch {
    userSettings = ''
  }
  const own = ownGuardDir()
  const guardDirs = [...new Set([...(own ? [own] : []), ...installedGuardDirs(userSettings)])]
  return {
    projects: () => {
      if (pluginStore.ok) return policiesFromStore(readJson(pluginStore.file))
      if (pluginStore.how === 'none') return []
      throw new Error(`Loomwright store: ${pluginStore.message}`)
    },
    approvals: storeDir ? fsApprovalStore(approvalsDir(storeDir)) : null,
    paths: guardPaths({ platform: platform(), home, appData: env.APPDATA, guardDirs, storeDir }),
    realpath: resolveReal,
    async remoteRepo(path, remote) {
      try {
        return parseGitHubRemote(await git(['-C', path ?? '.', 'remote', 'get-url', remote]))
      } catch {
        return null
      }
    },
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
  let payload: HookPayload
  try {
    payload = JSON.parse(readFileSync(0, 'utf8')) as HookPayload
  } catch {
    return // Not a PreToolUse payload this hook understands: nothing to guard.
  }
  // The daily usage budget first: an unattended session starting new work over the cap. Pure text
  // unless the command starts work; then two file reads (the cache, the settings mirror). Any
  // error lets the call through (the budget fails open).
  const command = (payload.tool_input as { command?: unknown } | undefined)?.command
  if (payload.tool_name === 'Bash' && typeof command === 'string') {
    let budget: { deny: string } | null = null
    try {
      budget = toolGate({ env, command, read: () => readBudget(env, homedir()) })
    } catch {
      budget = null
    }
    if (budget) {
      process.stdout.write(`${denyOutput(budget.deny)}\n`)
      return
    }
  }
  // The claim guard's own switch (the budget has LOOMWRIGHT_BUDGET).
  if ((env.LOOMWRIGHT_CLAIM_GUARD ?? '').toLowerCase() === 'off') return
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
