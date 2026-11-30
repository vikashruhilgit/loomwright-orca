// Reads the handoff receivers mirror (src/receivers.ts) for claim-step and handoff-step: from the
// store folder src/store-path.ts resolves, or beside claim-step's `--store <storage.json>` (tests).
// Read-only: it never makes a folder or writes a file.
import { existsSync, readFileSync } from 'node:fs'
import { RECEIVERS_FILE, type MirrorRead } from '../../src/receivers'
import { resolveStoreOnDisk } from '../../src/store-path'

export type ReadFs = { exists(path: string): boolean; read(path: string): string }
const nodeFs: ReadFs = { exists: existsSync, read: (path) => readFileSync(path, 'utf8') }

export function receiversMirrorRead(storeOverride: string | null, env: Record<string, string | undefined>, fs: ReadFs = nodeFs): MirrorRead {
  let dir: string
  if (storeOverride) {
    const cut = storeOverride.replace(/\\/g, '/').lastIndexOf('/')
    dir = cut < 0 ? '.' : storeOverride.slice(0, cut)
  } else {
    const store = resolveStoreOnDisk(env)
    if (!store.ok) return { text: null, why: `plugin store unreadable: ${store.message}` }
    dir = store.dir
  }
  const file = `${dir}/${RECEIVERS_FILE}`
  if (!fs.exists(file)) return { text: null, why: `no receivers mirror at ${file} (the plugin worker writes it on start; is this plugin version running in Orca?)` }
  try {
    return { text: fs.read(file), file }
  } catch (error) {
    return { text: null, why: `receivers mirror unreadable: ${String((error as Error).message).split('\n')[0]}` }
  }
}
