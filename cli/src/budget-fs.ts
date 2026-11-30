// The `budget` CLI's reads and writes on this machine, shared with the plugin worker (which records
// `worker` lines with the same code): the plugin store the one resolver picks, the Claude Code
// transcripts, and the clock. No child process, no network.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolveStoreOnDisk } from '../../src/store-path'
import type { BudgetDeps, StoreLocation } from './budget-core'

export function storeLocation(env: Record<string, string | undefined>): StoreLocation {
  const r = resolveStoreOnDisk(env)
  if (!r.ok) return { dir: null, note: r.message }
  if (existsSync(r.dir)) return { dir: r.dir }
  // The installed plugin's folder before Orca's first write to it: made on a write only.
  return r.how === 'installed' ? { dir: r.dir, mkdir: true } : { dir: null, note: `the store folder ${r.dir} does not exist` }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function mtime(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** `<root>/<project>/<session>.jsonl` and `<root>/<project>/<session>/subagents/*.jsonl`. */
export function transcriptFiles(root: string, keep: (file: string, session: string) => boolean): string[] {
  const out: string[] = []
  for (const project of list(root)) {
    const dir = `${root}/${project}`
    for (const entry of list(dir)) {
      if (entry.endsWith('.jsonl')) {
        if (keep(`${dir}/${entry}`, entry.slice(0, -'.jsonl'.length))) out.push(`${dir}/${entry}`)
      } else {
        const sub = `${dir}/${entry}/subagents`
        for (const file of list(sub)) if (file.endsWith('.jsonl') && keep(`${sub}/${file}`, entry)) out.push(`${sub}/${file}`)
      }
    }
  }
  return out
}

/** Where Claude Code keeps transcripts: LOOMWRIGHT_BUDGET_TRANSCRIPTS (tests), else
 *  `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`. */
export function transcriptsRoot(env: Record<string, string | undefined>): string {
  return env.LOOMWRIGHT_BUDGET_TRANSCRIPTS || `${env.CLAUDE_CONFIG_DIR || `${homedir()}/.claude`}/projects`
}

export function nodeBudgetDeps(env: Record<string, string | undefined>, store: StoreLocation = storeLocation(env)): BudgetDeps {
  const root = transcriptsRoot(env)
  return {
    now: () => Date.now(),
    store,
    readText: (path) => {
      try {
        return readFileSync(path, 'utf8')
      } catch {
        return null
      }
    },
    append: (path, data) => appendFileSync(path, data),
    mkdir: (path) => void mkdirSync(path, { recursive: true, mode: 0o700 }),
    sessionFiles: (id) => transcriptFiles(root, (_file, session) => session === id),
    transcriptsSince: (since) => transcriptFiles(root, (file) => mtime(file) >= since)
  }
}
