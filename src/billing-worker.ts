// Billing source per bot in the plugin worker (docs/BUDGET.md "Billing source per bot"; requirement
// S13, D13, owner answers Q1-Q8): the one sanctioned writer of bot homes' `.claude/settings.local.json`.
//
//  - Reconciles on start, on a billing-setting change and on its own timer (which notices the
//    Keychain item appearing or going). There is NO request handler, CLI command or argument that
//    runs it: only the owner's settings and the Keychain item decide (billing-worker.test.ts pins
//    the handlers this registers). Agents stay refused editing any `.claude/settings*.json` and the
//    store folder (src/settings-guard.ts); the worker is not an agent, so the guard never sees it.
//  - Safe by default: a bot is switched to the key only after the helper test passed (the exact
//    helper command, the key's shape checked, one tiny authenticated API call; the key is never
//    kept, logged or shown). When a later test fails, every bot the plugin switched goes back to
//    the subscription (its helper removed), logged and shown in the panel.
//  - Each write: merged (every other key kept), atomic (temp + rename), only when the content
//    changes, the previous file backed up in the store, one `billing-writes.jsonl` line.
//    Never `~/.claude/settings*.json`, never a workspace's settings.
import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  BILLING_BACKUP_DIR,
  BILLING_STATE_FILE,
  BILLING_WRITES_FILE,
  billingSettingsFrom,
  botSource,
  helperCommand,
  currentHelper,
  OVERRIDING_ENV,
  parseBillingState,
  parseWrites,
  planSettings,
  redactKeys,
  writeLine,
  type BillingSettings,
  type BillingState,
  type BotRow,
  type HelperTest,
  type KeychainItem,
  type WriteLine
} from './billing'
import type { BillingStatus } from './billing-protocol'

/** How often the timer reconciles (the Keychain check is one `security` call without `-w`). */
export const RECONCILE_EVERY_MS = 5 * 60_000
/** How long a helper test result stands before it is run again. */
export const RETEST_EVERY_MS = 15 * 60_000
/** Reverts kept in the state file for the panel. */
const MAX_REVERTS = 20

export type BillingFs = {
  readText(path: string): string | null
  writeAtomic(path: string, text: string): void
  /** Writes `text` at `path` only when absent (a backup); false when it exists. */
  createExclusive(path: string, text: string): boolean
  appendText(path: string, text: string): void
  mkdirp(path: string): void
  /** Folder names in `path` ([] when unreadable). */
  listDirs(path: string): string[]
  exists(path: string): boolean
}

export type BillingDeps = {
  /** `~/.orca/bots`: each folder with a `bot.json` is a bot home. */
  botsDir: string
  storeDir(): string
  fs: BillingFs
  /** Whether the Keychain has the item (`security find-generic-password -s … -a …`, no `-w`). */
  keyPresent(k: KeychainItem): Promise<boolean>
  /** Runs the helper test (src/billing-node.ts): never returns or logs the key. */
  testHelper(k: KeychainItem): Promise<Omit<HelperTest, 'at'>>
  now(): number
  timers: boolean
  /** Env NAMES of Orca's own process (the plugin host inherits it): an overriding key there wins
   *  over every bot's helper. */
  hostEnvNames: string[]
  /** `~/.claude/settings.json`, read only, for an overriding key in its `env`; absent: unknown. */
  userSettingsText?: () => string | null
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function errorText(error: unknown): string {
  return redactKeys((error instanceof Error ? error.message : String(error)).split('\n')[0].trim().slice(0, 300))
}

function envNames(text: string | null | undefined): string[] {
  if (!text) return []
  try {
    const env = (JSON.parse(text) as { env?: unknown }).env
    return env && typeof env === 'object' && !Array.isArray(env) ? Object.keys(env) : []
  } catch {
    return []
  }
}

/** The bot homes: folders with a `bot.json`, sorted. */
export function listBots(deps: Pick<BillingDeps, 'botsDir' | 'fs'>): string[] {
  return deps.fs
    .listDirs(deps.botsDir)
    .filter((name) => !name.startsWith('.') && deps.fs.exists(`${deps.botsDir}/${name}/bot.json`))
    .sort()
}

export type ReconcileInput = {
  settings: BillingSettings
  problems: string[]
  /** The last helper test, kept across reconciles (and restarts, from the state file). */
  test: HelperTest | null
  /** Run the test even when the last one is recent (the key just appeared). */
  forceTest: boolean
}

export type ReconcileResult = { state: BillingState; writes: WriteLine[] }

/** One reconcile over every bot home. Exported for tests; the worker's own triggers are the only
 *  callers in production. */
export async function reconcileOnce(deps: BillingDeps, input: ReconcileInput): Promise<ReconcileResult> {
  const now = deps.now()
  const at = new Date(now).toISOString()
  const store = deps.storeDir()
  const item = input.settings.keychain
  const itemName = `${item.service}/${item.account}`
  const helperValue = helperCommand(item)
  const keyPresent = await deps.keyPresent(item)
  const bots = listBots(deps)
  const file = (bot: string) => `${deps.botsDir}/${bot}/.claude/settings.local.json`
  const texts = new Map(bots.map((bot) => [bot, deps.fs.readText(file(bot))]))
  const switched = (bot: string) => currentHelper(texts.get(bot) ?? null) === 'ours'

  // The helper test runs only when some bot would be on the key (no key, no test; no call).
  const wantsKey = keyPresent && input.settings.botChat === 'api-key' && bots.some((b) => !input.settings.botsOnSubscription.includes(b))
  // A test of another item (the owner changed the setting) does not count.
  const prevTest = input.test
  let test = keyPresent && input.test && (input.test.item ?? itemName) === itemName ? input.test : null
  if (wantsKey && (input.forceTest || !test || now - (Date.parse(test.at) || 0) >= RETEST_EVERY_MS)) {
    try {
      const t = await deps.testHelper(item)
      test = { at, result: t.result, why: redactKeys(t.why), item: itemName }
    } catch (error) {
      test = { at, result: 'failed', why: `helper test crashed: ${errorText(error)}`, item: itemName }
    }
    // A failed test is logged even when it writes nothing (no bot was switched yet), once per
    // distinct failure (owner decision: the failure is in billing-writes.jsonl).
    if (test.result === 'failed' && (prevTest?.result !== 'failed' || prevTest.why !== test.why)) {
      deps.fs.appendText(`${store}/${BILLING_WRITES_FILE}`, `${JSON.stringify({ v: 1, at, event: 'helper-test', result: test.result, item: itemName, why: test.why })}\n`)
    }
  }

  const prev = parseBillingState(deps.fs.readText(`${store}/${BILLING_STATE_FILE}`))
  const reverts = [...(prev?.reverts ?? [])]
  const writes: WriteLine[] = []
  const rows: BotRow[] = []
  for (const bot of bots) {
    const text = texts.get(bot) ?? null
    const source = botSource(bot, { keyPresent, settings: input.settings, test, switched: switched(bot) })
    const plan = planSettings(text, source.source, helperValue)
    const warnings: string[] = []
    if (!plan.ok) {
      rows.push({ name: bot, source: 'subscription', label: source.label, helper: null, warnings: [`.claude/settings.local.json ${plan.why}`] })
      continue
    }
    let helper = plan.helper
    if (plan.next !== null) {
      const reason =
        plan.changes.includes('set')
          ? `billingBotChat api-key, helper test ${test?.result ?? 'not run'}`
          : plan.changes.includes('remove')
            ? source.label === 'subscription (helper test failed)'
              ? `auto-revert: helper test failed (${test?.why ?? 'unknown'})`
              : source.label === 'subscription (no key)'
                ? 'no Keychain item: back to the subscription'
                : source.label === 'subscription (override)'
                  ? 'listed in billingBotsOnSubscription'
                  : 'billingBotChat subscription'
            : 'add the unattended marker (Q1)'
      try {
        const backup = text === null ? null : backupOf(deps, store, bot, text)
        deps.fs.mkdirp(`${deps.botsDir}/${bot}/.claude`)
        deps.fs.writeAtomic(file(bot), plan.next)
        const line = writeLine({ at, bot, actions: plan.changes, beforeSha256: text === null ? null : sha256(text), afterSha256: sha256(plan.next), reason, backup })
        deps.fs.appendText(`${store}/${BILLING_WRITES_FILE}`, `${JSON.stringify(line)}\n`)
        writes.push(line)
        if (line.reason.startsWith('auto-revert')) reverts.push({ at, bot, why: line.reason })
      } catch (error) {
        warnings.push(`could not write .claude/settings.local.json: ${errorText(error)}`)
        helper = currentHelper(text)
      }
    }
    if (plan.foreignHelper !== null) warnings.push(`its own apiKeyHelper (${plan.foreignHelper}) is not the plugin's: left alone, the plugin neither sets nor removes it`)
    for (const name of plan.overriddenBy) warnings.push(`${name} in its settings env overrides the helper: this bot does not use the Keychain key`)
    if (plan.markerConflict) warnings.push('LOOMWRIGHT_UNATTENDED in its settings env is not "bot": left alone')
    rows.push({ name: bot, source: source.source, label: source.label, helper, warnings })
  }

  const warnings = [...input.problems]
  for (const name of input.settings.botsOnSubscription) if (!bots.includes(name)) warnings.push(`billingBotsOnSubscription names "${name}", which is not a bot folder in ~/.orca/bots`)
  for (const name of OVERRIDING_ENV) if (deps.hostEnvNames.includes(name)) warnings.push(`${name} is set in Orca's environment: it overrides every bot's apiKeyHelper`)
  const userEnv = envNames(deps.userSettingsText?.())
  for (const name of OVERRIDING_ENV) if (userEnv.includes(name)) warnings.push(`${name} is set in ~/.claude/settings.json env: it overrides every bot's apiKeyHelper`)
  if (test && test.result !== 'passed' && keyPresent) warnings.unshift(`API key helper test ${test.result}: ${test.why}`)

  const state: BillingState = { v: 1, writtenAt: at, keyPresent, test, bots: rows, warnings, reverts: reverts.slice(-MAX_REVERTS) }
  deps.fs.writeAtomic(`${store}/${BILLING_STATE_FILE}`, `${JSON.stringify(state, null, 2)}\n`)
  return { state, writes }
}

/** A copy of `text` in the store before it is replaced, named by bot and content hash (written once
 *  per distinct content). Returns its path relative to the store. */
function backupOf(deps: BillingDeps, store: string, bot: string, text: string): string {
  const rel = `${BILLING_BACKUP_DIR}/${bot}.${sha256(text).slice(0, 16)}.settings.local.json`
  deps.fs.mkdirp(`${store}/${BILLING_BACKUP_DIR}`)
  deps.fs.createExclusive(`${store}/${rel}`, text)
  return rel
}

export function registerBilling(orca: OrcaWorkerApi, deps: BillingDeps): { stop(): void } {
  let settings: BillingSettings = billingSettingsFrom({}).settings
  let problems: string[] = []
  let chain: Promise<unknown> = Promise.resolve()
  let lastKeyPresent: boolean | null = null
  let lastError: string | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  async function loadSettings(): Promise<void> {
    if (!orca.grantedCapabilities.includes('settings:own')) return
    try {
      const next = billingSettingsFrom((await orca.settings.get()) as Record<string, unknown>)
      settings = next.settings
      problems = next.problems
    } catch (error) {
      orca.log(`billing settings unreadable, using defaults: ${errorText(error)}`)
    }
  }

  function readState(): BillingState | null {
    try {
      return parseBillingState(deps.fs.readText(`${deps.storeDir()}/${BILLING_STATE_FILE}`))
    } catch {
      return null
    }
  }

  /** One reconcile at a time, in order. */
  function reconcile(why: string): Promise<unknown> {
    chain = chain.then(async () => {
      try {
        await loadSettings()
        const prev = readState()
        const result = await reconcileOnce(deps, { settings, problems, test: prev?.test ?? null, forceTest: lastKeyPresent === false })
        lastKeyPresent = result.state.keyPresent
        lastError = null
        for (const w of result.writes) orca.log(`billing: ${w.bot}: ${w.actions.join('+')} (${w.reason})`)
        if (result.writes.length) orca.panels.post('billing.changed', {})
      } catch (error) {
        lastError = errorText(error)
        orca.log(`billing: reconcile (${why}) failed: ${lastError}`)
      }
    })
    return chain
  }

  // Read-only: what the last reconcile found, and the recent writes. It never reconciles.
  orca.panels.handle('billing.status', (): BillingStatus => {
    let writes: WriteLine[] = []
    let storeError: string | null = null
    try {
      writes = parseWrites(deps.fs.readText(`${deps.storeDir()}/${BILLING_WRITES_FILE}`)).slice(-10)
    } catch (error) {
      storeError = errorText(error)
    }
    return { state: readState(), settings, writes, error: lastError ?? storeError, refreshedAt: deps.now() }
  })

  if (orca.grantedCapabilities.includes('settings:own')) orca.settings.onDidChange(() => void reconcile('settings changed'))
  void reconcile('start')
  if (deps.timers) timer = setInterval(() => void reconcile('timer'), RECONCILE_EVERY_MS)
  return {
    stop: () => {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}
