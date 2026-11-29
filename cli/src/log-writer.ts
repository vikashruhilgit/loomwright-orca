// Appends one entry to the handoff log (src/handoff-log.ts) in the plugin's store folder: the
// folder that holds storage.json (the same one merge-step reads, docs/PROJECTS.md). Only the bot
// CLIs call it: handoff-step.js, reply-step.js, merge-step.js and claim-step.js. The folder is Orca's; when it does not exist (the
// plugin never stored anything on this machine) nothing is written and the result says so,
// rather than creating a folder Orca would not read.
import { appendFileSync, existsSync, readdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { formatLogEntry, HANDOFF_LOG_FILE, type LogEntry } from '../../src/handoff-log'
import { pluginsDataDir, settingsStoreDir } from '../../src/settings-guard'

declare const process: { env: Record<string, string | undefined> }

export type LogOutcome = { written: true; file: string } | { written: false; file: string | null; note: string }
export type LogWriter = (entry: LogEntry) => LogOutcome

/** The log file in this machine's store folder, or null when that folder does not exist.
 *  `storeOverride` (merge-step's and claim-step's `--store <storage.json>`, for tests) puts it
 *  beside that file instead, and only when that file exists. */
export function storeLogFile(storeOverride?: string | null): string | null {
  if (storeOverride) {
    if (!existsSync(storeOverride)) return null
    const cut = storeOverride.replace(/\\/g, '/').lastIndexOf('/')
    return `${cut < 0 ? '.' : storeOverride.slice(0, cut)}/${HANDOFF_LOG_FILE}`
  }
  const dataDir = pluginsDataDir(platform(), homedir(), process.env.APPDATA)
  let entries: string[] = []
  try {
    entries = readdirSync(dataDir)
  } catch {
    return null
  }
  const dir = settingsStoreDir(dataDir, entries, (d) => existsSync(`${d}/storage.json`))
  return existsSync(dir) ? `${dir}/${HANDOFF_LOG_FILE}` : null
}

export function fileLogWriter(file: string | null, append: (path: string, data: string) => void = appendFileSync): LogWriter {
  return (entry) => {
    if (!file) return { written: false, file: null, note: 'no Loomwright plugin store on this machine, so the Work panel will not show this' }
    try {
      // One write of one line: O_APPEND keeps concurrent writers' lines whole.
      append(file, `${formatLogEntry(entry)}\n`)
      return { written: true, file }
    } catch (error) {
      return { written: false, file, note: `handoff log not written: ${String((error as Error).message).split('\n')[0]}` }
    }
  }
}
