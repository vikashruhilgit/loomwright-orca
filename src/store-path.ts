// Where this plugin's store folder is: the one resolver the worker, the bot CLIs (merge-step,
// claim-step, handoff-step, reply-step) and the Claude Code hook all use (docs/PROJECTS.md, "Which
// folder"). The store holds storage.json (each project's settings), the handoff log and push
// approvals, so every reader and writer has to agree on it.
//
// Orca keeps a plugin's data in `<Orca user data>/plugins-data/<pluginKey>/`, where the plugin
// key is `<source>.<manifest id>`: `vikashruhilgit.loomwright-orca` for the install from
// GitHub, `local.loomwright-orca` for a folder or dev load. Orca's install record,
// `<Orca user data>/plugins/plugins.lock.json`, lists installed plugins by that key; dev loads
// are not in it. A Mac that has run both has both folders, and the `local.` one goes stale once
// the install is used, so the order is:
//
// 1. `LOOMWRIGHT_GUARD_STORE` (a storage.json path): explicit beats discovered. Agents are
//    refused setting or unsetting it (src/settings-guard.ts), so it stays an owner and test tool.
// 2. The installed plugin's folder, from plugins.lock.json, whether or not Orca has made it yet
//    (Orca makes it on the plugin's first storage write). A non-`local.` install wins over a
//    `local.` one; two installs of this plugin is ambiguous.
// 3. With no install recorded: the single `[<source>.]loomwright-orca` folder holding
//    storage.json (a dev load).
// 4. Otherwise none, or ambiguous: the caller fails with `message`, never guesses.
//
// Limit: the lock file does not record whether a plugin is disabled (Orca keeps that in its
// settings database), so a disabled install still wins here. Set LOOMWRIGHT_GUARD_STORE to work
// against a dev load while a disabled install is present.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { orcaDataDir, PLUGIN_KEY } from './settings-guard'

export const STORE_FILE = 'storage.json'
export const LOCK_FILE = 'plugins.lock.json'

export type StoreInputs = {
  /** `<Orca user data>/plugins-data`. */
  dataDir: string
  /** `<Orca user data>/plugins/plugins.lock.json`, for messages. */
  lockPath: string
  /** LOOMWRIGHT_GUARD_STORE, when set. */
  envStore?: string | null
  /** The lock file's text; null when it does not exist. */
  lockText: string | null
  /** `plugins-data`'s entries. */
  entries: readonly string[]
  hasStorage: (dir: string) => boolean
}

export type StoreHow = 'env' | 'installed' | 'single'
export type StoreResolution =
  | { ok: true; how: StoreHow; dir: string; file: string; pluginKey: string | null }
  | { ok: false; how: 'none' | 'ambiguous'; message: string }

/** `<source>.loomwright-orca` or the bare key. */
export function isOurKey(key: string): boolean {
  return key === PLUGIN_KEY || new RegExp(`^[A-Za-z0-9_-]+\\.${PLUGIN_KEY}$`).test(key)
}

function isLocalKey(key: string): boolean {
  return key.startsWith('local.')
}

function sepOf(dir: string): string {
  return dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
}

/** The keys of this plugin that Orca's lock file records as installed, or an error string. */
export function installedKeys(lockText: string | null): string[] | string {
  if (lockText === null) return []
  let lock: unknown
  try {
    lock = JSON.parse(lockText)
  } catch (error) {
    return `not JSON (${String((error as Error).message).split('\n')[0]})`
  }
  const plugins = (lock as { plugins?: unknown } | null)?.plugins
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return 'no "plugins" object'
  return Object.entries(plugins as Record<string, unknown>)
    .filter(([key, value]) => isOurKey(key) && (value as { source?: { kind?: unknown } } | null)?.source?.kind !== 'bundled')
    .map(([key]) => key)
    .sort()
}

export function resolveStore(input: StoreInputs): StoreResolution {
  const sep = sepOf(input.dataDir)
  const at = (key: string) => `${input.dataDir}${sep}${key}`
  const env = input.envStore?.trim()
  if (env) {
    const cut = Math.max(env.lastIndexOf('/'), env.lastIndexOf('\\'))
    return { ok: true, how: 'env', dir: cut < 0 ? '.' : env.slice(0, cut) || '/', file: env, pluginKey: null }
  }

  const installed = installedKeys(input.lockText)
  if (typeof installed === 'string') {
    return {
      ok: false,
      how: 'ambiguous',
      message:
        `Orca's install record ${input.lockPath} is unreadable (${installed}), so which ${PLUGIN_KEY} store is live ` +
        'is unknown. Not guessing; the owner can set LOOMWRIGHT_GUARD_STORE to the store file.'
    }
  }
  const nonLocal = installed.filter((k) => !isLocalKey(k))
  const pick = nonLocal.length > 0 ? nonLocal : installed
  if (pick.length === 1) {
    const dir = at(pick[0])
    return { ok: true, how: 'installed', dir, file: `${dir}${sep}${STORE_FILE}`, pluginKey: pick[0] }
  }
  if (pick.length > 1) {
    return {
      ok: false,
      how: 'ambiguous',
      message:
        `Orca's install record ${input.lockPath} lists ${pick.join(' and ')}: more than one install of ${PLUGIN_KEY}, ` +
        'so which store is live is unknown. Not guessing; uninstall one, or the owner sets LOOMWRIGHT_GUARD_STORE.'
    }
  }

  const stored = input.entries.filter(isOurKey).sort().filter((key) => input.hasStorage(at(key)))
  if (stored.length === 1) {
    const dir = at(stored[0])
    return { ok: true, how: 'single', dir, file: `${dir}${sep}${STORE_FILE}`, pluginKey: stored[0] }
  }
  if (stored.length > 1) {
    return {
      ok: false,
      how: 'ambiguous',
      message:
        `${stored.map(at).join(' and ')} each hold ${STORE_FILE} and no install of ${PLUGIN_KEY} is recorded in ` +
        `${input.lockPath}, so which store is live is unknown. Not guessing; the owner sets LOOMWRIGHT_GUARD_STORE.`
    }
  }
  return {
    ok: false,
    how: 'none',
    message:
      `no ${PLUGIN_KEY} store on this machine: no install in ${input.lockPath}, and no ` +
      `${input.dataDir}${sep}[<source>.]${PLUGIN_KEY} folder holds ${STORE_FILE}`
  }
}

/** The resolver on this machine's real files. */
export function resolveStoreOnDisk(env: Record<string, string | undefined>, home: string = homedir()): StoreResolution {
  const root = orcaDataDir(platform(), home, env.APPDATA)
  const sep = sepOf(root)
  const dataDir = `${root}${sep}plugins-data`
  const lockPath = `${root}${sep}plugins${sep}${LOCK_FILE}`
  let lockText: string | null = null
  if (existsSync(lockPath)) {
    try {
      lockText = readFileSync(lockPath, 'utf8')
    } catch (error) {
      lockText = `<unreadable: ${String((error as Error).message).split('\n')[0]}>`
    }
  }
  let entries: string[] = []
  try {
    entries = readdirSync(dataDir)
  } catch {
    entries = [] // No plugins-data yet: Orca makes it on the first write.
  }
  return resolveStore({
    dataDir,
    lockPath,
    envStore: env.LOOMWRIGHT_GUARD_STORE,
    lockText,
    entries,
    hasStorage: (dir) => existsSync(`${dir}${sep}${STORE_FILE}`)
  })
}

/** The store folder, or a thrown Error carrying the resolver's message. */
export function storeDirOrThrow(resolution: StoreResolution): string {
  if (!resolution.ok) throw new Error(`Loomwright store: ${resolution.message}`)
  return resolution.dir
}
