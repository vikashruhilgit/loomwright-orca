// Runs the `orca` CLI from the worker, for what the plugin host API does not offer: today only
// `orca bot list --json` (which bots exist, so setup can adopt the dev bot already serving a
// repo). Read-only. Orca's launch PATH can miss the CLI, so the app bundle's copy is tried next.
import { execFile } from 'node:child_process'
import { parseBotList, type BotRow } from './project'

const CANDIDATES = ['orca', '/Applications/Orca.app/Contents/Resources/bin/orca', '/usr/local/bin/orca', '/usr/bin/orca']

export type OrcaCli = (args: string[]) => Promise<string>

export function orcaCli(): OrcaCli {
  let resolved: string | null = null
  const runWith = (bin: string, args: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(bin, args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) {
          const wrapped = new Error(`orca ${args.slice(0, 2).join(' ')} failed: ${String(stderr || error.message).trim()}`) as Error & {
            enoent?: boolean
          }
          wrapped.enoent = (error as { code?: unknown }).code === 'ENOENT'
          reject(wrapped)
        } else resolve(String(stdout))
      })
    })
  return async (args) => {
    if (resolved) return runWith(resolved, args)
    let last: unknown = new Error('orca CLI not found')
    for (const bin of CANDIDATES) {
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
