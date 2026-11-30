// Appends one entry to the handoff log (src/handoff-log.ts) in the plugin's store folder, the one
// src/store-path.ts resolves (the same one merge-step reads and the Work panel shows,
// docs/PROJECTS.md). Only the bot CLIs call it: handoff-step.js, reply-step.js, merge-step.js and
// claim-step.js. When the store is the installed plugin's and Orca has not made its folder yet,
// the folder is made here (Orca writes storage.json into it on the first panel save). When the
// store is ambiguous or there is none, nothing is written and the result says why: never into a
// guessed folder, so never into a stale `local.` dev store while an install is recorded.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { formatLogEntry, HANDOFF_LOG_FILE, type LogEntry } from '../../src/handoff-log'
import { resolveStoreOnDisk, type StoreResolution } from '../../src/store-path'

declare const process: { env: Record<string, string | undefined> }

export type LogOutcome = { written: true; file: string } | { written: false; file: string | null; note: string }
export type LogWriter = (entry: LogEntry) => LogOutcome
/** Where the log goes: a file (and a folder to make first, for a new installed store), or why not. */
export type LogTarget = { file: string; mkdir?: string } | { file: null; note: string }

const NO_STORE = 'no Loomwright plugin store on this machine, so the Work panel will not show this'

/** The log's target for a resolved store. Only the installed plugin's folder is ever made here. */
export function logTargetOf(resolution: StoreResolution, exists: (path: string) => boolean = existsSync): LogTarget {
  if (!resolution.ok) return { file: null, note: resolution.how === 'none' ? NO_STORE : `handoff log not written: ${resolution.message}` }
  const file = `${resolution.dir}/${HANDOFF_LOG_FILE}`
  if (exists(resolution.dir)) return { file }
  if (resolution.how === 'installed') return { file, mkdir: resolution.dir }
  return { file: null, note: `handoff log not written: the store folder ${resolution.dir} does not exist` }
}

/** The log's target on this machine. `storeOverride` (merge-step's and claim-step's
 *  `--store <storage.json>`, for tests) puts it beside that file instead, only when it exists. */
export function storeLogFile(storeOverride?: string | null): LogTarget {
  if (storeOverride) {
    if (!existsSync(storeOverride)) return { file: null, note: `handoff log not written: --store ${storeOverride} does not exist` }
    const cut = storeOverride.replace(/\\/g, '/').lastIndexOf('/')
    return { file: `${cut < 0 ? '.' : storeOverride.slice(0, cut)}/${HANDOFF_LOG_FILE}` }
  }
  return logTargetOf(resolveStoreOnDisk(process.env))
}

export function fileLogWriter(
  target: LogTarget | string | null,
  append: (path: string, data: string) => void = appendFileSync,
  mkdir: (path: string) => void = (path) => void mkdirSync(path, { recursive: true, mode: 0o700 })
): LogWriter {
  const t: LogTarget = typeof target === 'string' ? { file: target } : target ?? { file: null, note: NO_STORE }
  return (entry) => {
    if (t.file === null) return { written: false, file: null, note: t.note }
    try {
      if (t.mkdir) mkdir(t.mkdir)
      // One write of one line: O_APPEND keeps concurrent writers' lines whole.
      append(t.file, `${formatLogEntry(entry)}\n`)
      return { written: true, file: t.file }
    } catch (error) {
      return { written: false, file: t.file, note: `handoff log not written: ${String((error as Error).message).split('\n')[0]}` }
    }
  }
}
