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
  type CreditSpend,
  type BotRow,
  type HelperTest,
  type KeychainItem,
  type WriteLine
} from './billing'
import type { BillingStatus } from './billing-protocol'
import { AUTOMATION_HEAD, creditCap, keySpans, normalizePrompt, projectSlug, sumCosts, transcriptCosts } from './billing-credit'
import { budgetSettingsFrom, effectiveTimezone, localDate, localDayStart, nextLocalMidnight, type BudgetSettings } from './budget'

/** How often the timer reconciles (the Keychain check is one `security` call without `-w`). */
export const RECONCILE_EVERY_MS = 5 * 60_000
/** How long a helper test result stands before it is run again. */
export const RETEST_EVERY_MS = 15 * 60_000
/** How often the credit spend is re-estimated while a bot is (or was today) on the key. */
export const CREDIT_EVERY_MS = 60_000
/** Reverts kept in the state file for the panel. */
const MAX_REVERTS = 20

export type BillingFs = {
  readText(path: string): string | null
  writeAtomic(path: string, text: string): void
  /** Writes `text` at `path` only when absent (a backup); false when it exists. */
  createExclusive(path: string, text: string): boolean
  appendText(path: string, text: string): void
  mkdirp(path: string): void
  /** Entry names in `path`, files and folders ([] when unreadable). */
  listDirs(path: string): string[]
  exists(path: string): boolean
  /** Modification time, epoch ms; null when absent. */
  mtimeMs(path: string): number | null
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
  /** `~/.claude/projects`: the credit bots' transcripts (read only). Absent: no credit estimate. */
  projectsDir?: string
}

/** Parsed transcript costs kept between estimates, by file: reread only when the file changed. */
export type CostCache = Map<string, { mtime: number; window: string; costs: Map<string, number> }>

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
  /** The budget settings: the zone for the credit day (the cap itself is the hook's). */
  budget?: BudgetSettings
  /** Hashes of the enabled automations' prompts (Q4), carried into the state for the hook. */
  automationHashes?: string[]
  cache?: CostCache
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
  // A failure that is not the key's fault (`retry`: API unreachable or an odd status) is tested
  // again at the next reconcile; every other result stands for RETEST_EVERY_MS.
  if (wantsKey && (input.forceTest || !test || test.retry === true || now - (Date.parse(test.at) || 0) >= RETEST_EVERY_MS)) {
    try {
      const t = await deps.testHelper(item)
      test = { at, result: t.result, why: redactKeys(t.why), item: itemName, ...(t.retry ? { retry: true } : {}) }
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

  const state: BillingState = {
    v: 1,
    writtenAt: at,
    keyPresent,
    test,
    bots: rows,
    warnings,
    reverts: reverts.slice(-MAX_REVERTS),
    credit: null,
    automationHashes: input.automationHashes ?? prev?.automationHashes ?? []
  }
  state.credit = estimateCredit(deps, { bots, budget: input.budget ?? budgetSettingsFrom({}).settings, cache: input.cache })
  deps.fs.writeAtomic(`${store}/${BILLING_STATE_FILE}`, `${JSON.stringify(state, null, 2)}\n`)
  return { state, writes }
}

/** Today's credit spend (S13): for each bot that was on the key at some time today (its `set` /
 *  `remove` writes), the priced usage of its transcripts in those spans. Null without a
 *  transcripts folder. Exported for tests. */
export function estimateCredit(deps: BillingDeps, input: { bots: string[]; budget: BudgetSettings; cache?: CostCache }): CreditSpend | null {
  if (!deps.projectsDir) return null
  const now = deps.now()
  const zone = effectiveTimezone(input.budget.timezone).zone
  const dayStart = localDayStart(now, zone)
  const writes = parseWrites(deps.fs.readText(`${deps.storeDir()}/${BILLING_WRITES_FILE}`))
  const cache = input.cache ?? new Map()
  const perBot: CreditSpend['perBot'] = {}
  const errors: string[] = []
  let total = 0
  for (const bot of input.bots) {
    const spans = keySpans(writes, bot, dayStart, now)
    if (!spans.length) continue
    const window = spans.map((s) => `${s.from}-${s.to === now ? 'open' : s.to}`).join(',')
    const counts = (t: number) => spans.some((s) => t >= s.from && t <= (s.to === now ? Infinity : s.to))
    const dir = `${deps.projectsDir}/${projectSlug(`${deps.botsDir}/${bot}`)}`
    const files: string[] = []
    for (const name of deps.fs.listDirs(dir)) {
      if (name.endsWith('.jsonl')) files.push(`${dir}/${name}`)
      else for (const sub of deps.fs.listDirs(`${dir}/${name}/subagents`)) if (sub.endsWith('.jsonl')) files.push(`${dir}/${name}/subagents/${sub}`)
    }
    const costs = new Map<string, number>()
    let read = 0
    for (const file of files) {
      const mtime = deps.fs.mtimeMs(file)
      if (mtime === null || mtime < spans[0].from) continue
      read++
      let hit = cache.get(file)
      if (!hit || hit.mtime !== mtime || hit.window !== window) {
        const text = deps.fs.readText(file)
        if (text === null) {
          errors.push(`${bot}: a transcript could not be read`)
          continue
        }
        hit = { mtime, window, costs: transcriptCosts(text, counts) }
        cache.set(file, hit)
      }
      for (const [id, usd] of hit.costs) costs.set(id, usd)
    }
    const usd = sumCosts(costs)
    perBot[bot] = { usd, since: new Date(spans[0].from).toISOString(), files: read }
    total += usd
  }
  return { date: localDate(now, zone), at: new Date(now).toISOString(), timezone: zone, totalUsd: Math.round(total * 1e6) / 1e6, perBot, source: 'token-estimate', errors }
}

/** Re-estimates the credit spend into the state file (the 60 s timer between reconciles). */
export function refreshCredit(deps: BillingDeps, budget: BudgetSettings, cache?: CostCache): CreditSpend | null {
  const file = `${deps.storeDir()}/${BILLING_STATE_FILE}`
  const state = parseBillingState(deps.fs.readText(file))
  if (!state) return null
  const credit = estimateCredit(deps, { bots: state.bots.map((b) => b.name), budget, cache })
  deps.fs.writeAtomic(file, `${JSON.stringify({ ...state, credit }, null, 2)}\n`)
  return credit
}

/** The hashes the hook compares a bot prompt with (Q4): each prompt, whitespace folded, in full and
 *  its first AUTOMATION_HEAD characters. */
export function automationHashes(prompts: readonly string[]): string[] {
  const out = new Set<string>()
  for (const p of prompts) {
    const text = normalizePrompt(p)
    if (!text) continue
    out.add(sha256(text))
    out.add(sha256(text.slice(0, AUTOMATION_HEAD)))
  }
  return [...out].sort()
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
  let budget: BudgetSettings = budgetSettingsFrom({}).settings
  let problems: string[] = []
  let hashes: string[] | undefined
  const cache: CostCache = new Map()
  let creditTimer: ReturnType<typeof setInterval> | null = null
  let chain: Promise<unknown> = Promise.resolve()
  let lastKeyPresent: boolean | null = null
  let lastError: string | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  async function loadSettings(): Promise<void> {
    if (!orca.grantedCapabilities.includes('settings:own')) return
    try {
      const raw = (await orca.settings.get()) as Record<string, unknown>
      const next = billingSettingsFrom(raw)
      settings = next.settings
      problems = next.problems
      budget = budgetSettingsFrom(raw).settings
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
        await loadAutomations()
        const prev = readState()
        const result = await reconcileOnce(deps, { settings, problems, test: prev?.test ?? null, forceTest: lastKeyPresent === false, budget, automationHashes: hashes, cache })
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

  /** The enabled automations' prompts, hashed (Q4). Unknown without automation:read: the hook then
   *  counts an automation's prompt to a credit bot as the owner's (warned, not blocked). */
  async function loadAutomations(): Promise<void> {
    if (!orca.host.has('automation.list')) return
    try {
      const listed = (await orca.host.call('automation.list', {})).automations
      hashes = automationHashes(listed.filter((a) => a.enabled).map((a) => a.prompt))
    } catch (error) {
      orca.log(`billing: automation.list failed: ${errorText(error)}`)
    }
  }

  /** The 60 s credit estimate, in the same queue as reconciles. */
  function credit(): Promise<unknown> {
    chain = chain.then(() => {
      try {
        const state = readState()
        if (state && (state.bots.some((b) => b.source === 'api-key') || Object.keys(state.credit?.perBot ?? {}).length)) refreshCredit(deps, budget, cache)
      } catch (error) {
        orca.log(`billing: credit estimate failed: ${errorText(error)}`)
      }
    })
    return chain
  }

  // Read-only: what the last reconcile found, and the recent writes. It never reconciles.
  orca.panels.handle('billing.status', async (): Promise<BillingStatus> => {
    await loadSettings()
    const now = deps.now()
    const zone = effectiveTimezone(budget.timezone).zone
    let writes: WriteLine[] = []
    let storeError: string | null = null
    try {
      writes = parseWrites(deps.fs.readText(`${deps.storeDir()}/${BILLING_WRITES_FILE}`)).slice(-10)
    } catch (error) {
      storeError = errorText(error)
    }
    return {
      state: readState(),
      settings,
      writes,
      creditCap: { total: creditCap(budget, now, zone), perBotUsd: budget.botCreditDailyUsd, resumeAt: nextLocalMidnight(now, zone), timezone: zone, today: localDate(now, zone) },
      error: lastError ?? storeError,
      refreshedAt: now
    }
  })

  if (orca.grantedCapabilities.includes('settings:own')) orca.settings.onDidChange(() => void reconcile('settings changed'))
  void reconcile('start')
  if (deps.timers) {
    timer = setInterval(() => void reconcile('timer'), RECONCILE_EVERY_MS)
    creditTimer = setInterval(() => void credit(), CREDIT_EVERY_MS)
  }
  return {
    stop: () => {
      if (timer) clearInterval(timer)
      if (creditTimer) clearInterval(creditTimer)
      timer = null
      creditTimer = null
    }
  }
}
