// Runs the `orca` CLI, for what the plugin host API does not offer: in the worker, only
// `orca bot list --json` (which bots exist, so setup can adopt the dev bot already serving a
// repo; read-only); in cli/handoff-step, the `orca orchestration send` of the handoff. Orca's
// launch PATH can miss the CLI, so the app bundle's copy is tried next. `configured` replaces the
// candidates (handoff-step's LOOMWRIGHT_ORCA_BIN, for tests).
import { execFile } from 'node:child_process'
import { parseBotList, type BotRow } from './project'
import { hostChildEnv } from './child-env'

const CANDIDATES = ['orca', '/Applications/Orca.app/Contents/Resources/bin/orca', '/usr/local/bin/orca', '/usr/bin/orca']

export type OrcaCli = (args: string[]) => Promise<string>

export function orcaCli(configured?: string): OrcaCli {
  const candidates = configured ? [configured] : CANDIDATES
  let resolved: string | null = null
  const runWith = (bin: string, args: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(bin, args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024, env: hostChildEnv() }, (error, stdout, stderr) => {
        if (error) {
          const wrapped = new Error(`orca ${args.slice(0, 2).join(' ')} failed: ${String(stderr || error.message).trim()}`) as Error & {
            enoent?: boolean
            exitCode?: number | null
          }
          const code = (error as { code?: unknown }).code
          wrapped.enoent = code === 'ENOENT'
          // execFile's `code` is the exit status when the process ran and failed.
          wrapped.exitCode = typeof code === 'number' ? code : null
          reject(wrapped)
        } else resolve(String(stdout))
      })
    })
  return async (args) => {
    if (resolved) return runWith(resolved, args)
    let last: unknown = new Error('orca CLI not found')
    for (const bin of candidates) {
      try {
        const out = await runWith(bin, args)
        resolved = bin
        return out
      } catch (error) {
        last = error
        if (!(error as { enoent?: boolean }).enoent) throw error
      }
    }
    throw last
  }
}

export async function listBots(run: OrcaCli): Promise<BotRow[]> {
  return parseBotList(await run(['bot', 'list', '--json']))
}
