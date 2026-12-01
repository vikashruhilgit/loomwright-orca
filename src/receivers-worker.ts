// The handoff receivers list in the plugin worker (src/receivers.ts, docs/HANDOFF.md "Receiver
// readiness"): the owner's list in the plugin's storage, `receivers.list` / `receivers.set` for the
// Projects panel, and the mirror `<store>/handoff-receivers.json` the CLIs read, written on start
// and on every change, atomically (like usage-budget-settings.json).
//
// Default: an empty list, so every handover to pr-merge is refused until the owner switches it on.
import type { OrcaWorkerApi } from 'orca/worker'
import type { ReceiverList } from './protocol'
import {
  formatReceiversMirror,
  isReceiverName,
  RECEIVERS_FILE,
  RECEIVERS_STORAGE_KEY,
  receiversFrom,
  setAccepting,
  type Receiver
} from './receivers'

export type ReceiversDeps = {
  /** The plugin store folder (src/store-path.ts); throws when it is ambiguous or absent, and
   *  always under `orca plugin check` (never the real store). */
  storeDir(): string
  /** Writes `text` to `path` atomically (temp file, then rename). */
  writeAtomic(path: string, text: string): void
  now(): number
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid_params' })
}

function errorText(error: unknown): string {
  return String(error instanceof Error ? error.message : error).split('\n')[0]
}

export function registerReceivers(orca: OrcaWorkerApi, deps: ReceiversDeps): { ready: Promise<void>; set(bot: string, accepting: boolean): Promise<void> } {
  let mirror: string | null = null
  let mirrorError: string | null = null

  const hasStorage = () => orca.grantedCapabilities.includes('storage:own')

  async function load(): Promise<{ receivers: Receiver[]; problems: string[] }> {
    if (!hasStorage()) return { receivers: [], problems: ['storage:own is not granted'] }
    return receiversFrom(await orca.storage.get(RECEIVERS_STORAGE_KEY))
  }

  function writeMirror(receivers: Receiver[]): void {
    try {
      const file = `${deps.storeDir()}/${RECEIVERS_FILE}`
      deps.writeAtomic(file, formatReceiversMirror(receivers, deps.now()))
      mirror = file
      mirrorError = null
    } catch (error) {
      mirror = null
      mirrorError = errorText(error)
      orca.log(`handoff receivers mirror not written: ${mirrorError}`)
    }
  }

  function listOf(loaded: { receivers: Receiver[]; problems: string[] }): ReceiverList {
    return { receivers: loaded.receivers, mirror, ...(mirrorError ? { mirrorError } : {}), problems: loaded.problems }
  }

  orca.panels.handle('receivers.list', async () => listOf(await load()))

  /** The one switch: the panel's `receivers.set`, and an approved phone proposal. */
  async function set(bot: unknown, accepting: unknown, by: string): Promise<ReceiverList> {
    if (!isReceiverName(bot)) throw invalid('bot must be a bot name: letters, digits, . _ : @ / + - (not "none")')
    if (typeof accepting !== 'boolean') throw invalid('accepting must be true or false')
    if (!hasStorage()) throw Object.assign(new Error('storage:own is not granted'), { code: 'capability_denied' })
    const current = await load()
    const next = setAccepting(current.receivers, bot, accepting, deps.now())
    await orca.storage.set(RECEIVERS_STORAGE_KEY, { receivers: next.map((r) => ({ bot: r.bot, since: r.since })) })
    writeMirror(next)
    orca.log(`handoff receiver ${bot} switched ${accepting ? 'on' : 'off'} by ${by}`)
    orca.panels.post('receivers.changed', {})
    return listOf({ receivers: next, problems: [] })
  }

  orca.panels.handle('receivers.set', (input) => set(typeof input?.bot === 'string' ? input.bot.trim() : input?.bot, input?.accepting, 'the owner'))

  // On start: the mirror always says what storage says (an empty list on a new install).
  const ready = load()
    .then((loaded) => {
      for (const p of loaded.problems) orca.log(`handoff receivers: ${p}`)
      writeMirror(loaded.receivers)
    })
    .catch((error) => {
      // Fail closed: a stale mirror could still say a receiver accepts.
      orca.log(`handoff receivers unreadable, mirror written empty: ${errorText(error)}`)
      writeMirror([])
    })
  return { ready, set: (bot: string, accepting: boolean) => set(bot, accepting, "the owner's approved proposal").then(() => undefined) }
}
