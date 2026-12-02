// Billing source per bot (docs/BUDGET.md "Billing source per bot"; requirement S13, D13): bot chats
// on an API key through a plugin-written `apiKeyHelper`, everything else on the subscription.
// Pure: no I/O, no Node or Orca import (billing.test.ts checks), so the worker's writer
// (src/billing-worker.ts) and the hook read the same rules.
//
// The key itself never passes through this file: the helper command prints it to Claude Code; the
// worker's helper test (src/billing-node.ts) checks only its shape and that the API accepts it, and
// keeps neither. `redactKeys` scrubs any text that is shown or logged, as a second line of defence.

/** The Keychain item holding the key: settings (`billingKeychainService`, `billingKeychainAccount`),
 *  by default the existing login-keychain entry another app created (owner decision 2026-12-02,
 *  replacing Q6's new `anthropic-api-key` item). */
export const DEFAULT_KEYCHAIN = { service: 'loomwright-studio-api-key', account: 'api-key' } as const
export type KeychainItem = { service: string; account: string }
/** A service or account name the helper may name: no spaces or shell characters, since Claude
 *  Code runs the helper through a shell. */
const KEYCHAIN_NAME = /^[A-Za-z0-9._@+-]{1,100}$/

/** `security`'s arguments that print the key (`-w`: the password only). */
export function helperArgs(k: KeychainItem): string[] {
  return ['find-generic-password', '-s', k.service, '-a', k.account, '-w']
}
/** The exact `apiKeyHelper` value the plugin writes. Absolute path: no PATH lookup. */
export function helperCommand(k: KeychainItem): string {
  return `/usr/bin/security ${helperArgs(k).join(' ')}`
}
/** The helper for the default item (tests, docs). */
export const HELPER_COMMAND = helperCommand(DEFAULT_KEYCHAIN)
/** A helper value the plugin wrote, for this or an earlier item: the only kind it ever replaces
 *  or removes. */
export function isPluginHelper(value: unknown): boolean {
  return typeof value === 'string' && /^\/usr\/bin\/security find-generic-password -s [A-Za-z0-9._@+-]{1,100}(?: -a [A-Za-z0-9._@+-]{1,100})? -w$/.test(value)
}
/** The unattended marker every bot's settings `env` gets (Q1), so the budget's prompt gate knows
 *  bot sessions (docs/BUDGET.md "Enforcement"). */
export const MARKER_NAME = 'LOOMWRIGHT_UNATTENDED'
export const MARKER_VALUE = 'bot'
/** Env names that silently win over `apiKeyHelper` in Claude Code's precedence (S13). */
export const OVERRIDING_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const

/** Every write the worker makes to a bot home, one JSON object per line (store folder). */
export const BILLING_WRITES_FILE = 'billing-writes.jsonl'
/** The worker's view for the panel and the hook: sources, helper test, credit spend. */
export const BILLING_STATE_FILE = 'billing-state.json'
/** A copy of each bot settings file before the worker first changed that content. */
export const BILLING_BACKUP_DIR = 'billing-backups'

export type BotChatSource = 'api-key' | 'subscription'
export type BillingSettings = {
  /** Bot chats' source once a key exists (`billingBotChat`). */
  botChat: BotChatSource
  /** Bots that stay on the subscription (`billingBotsOnSubscription`), folder names. */
  botsOnSubscription: string[]
  /** The Keychain item with the key (`billingKeychainService`, `billingKeychainAccount`). */
  keychain: KeychainItem
}
export const DEFAULT_BILLING_SETTINGS: BillingSettings = { botChat: 'api-key', botsOnSubscription: [], keychain: { ...DEFAULT_KEYCHAIN } }
export const BILLING_SETTING_KEYS = {
  botChat: 'billingBotChat',
  botsOnSubscription: 'billingBotsOnSubscription',
  keychainService: 'billingKeychainService',
  keychainAccount: 'billingKeychainAccount'
} as const

const BOT_NAME = /^[A-Za-z0-9._-]+$/

/** The effective billing settings from Orca's raw settings, with what was refused. */
export function billingSettingsFrom(raw: Record<string, unknown> | null | undefined): { settings: BillingSettings; problems: string[] } {
  const problems: string[] = []
  const r = raw ?? {}
  let botChat: BotChatSource = DEFAULT_BILLING_SETTINGS.botChat
  const chat = r[BILLING_SETTING_KEYS.botChat]
  if (chat === 'api-key' || chat === 'subscription') botChat = chat
  else if (chat !== undefined && chat !== null && chat !== '') problems.push(`${BILLING_SETTING_KEYS.botChat}: "${String(chat).slice(0, 40)}" is not api-key or subscription; using api-key`)
  const list = r[BILLING_SETTING_KEYS.botsOnSubscription]
  const botsOnSubscription: string[] = []
  if (typeof list === 'string') {
    for (const part of list.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (BOT_NAME.test(part)) {
        if (!botsOnSubscription.includes(part)) botsOnSubscription.push(part)
      } else problems.push(`${BILLING_SETTING_KEYS.botsOnSubscription}: "${part.slice(0, 40)}" is not a bot folder name; ignored`)
    }
  }
  const name = (key: string, fallback: string): string => {
    const v = r[key]
    if (v === undefined || v === null || v === '') return fallback
    if (typeof v === 'string' && KEYCHAIN_NAME.test(v.trim())) return v.trim()
    problems.push(`${key}: "${String(v).slice(0, 40)}" is not a plain Keychain name (letters, digits and . _ @ + -); using ${fallback}`)
    return fallback
  }
  const keychain = { service: name(BILLING_SETTING_KEYS.keychainService, DEFAULT_KEYCHAIN.service), account: name(BILLING_SETTING_KEYS.keychainAccount, DEFAULT_KEYCHAIN.account) }
  return { settings: { botChat, botsOnSubscription, keychain }, problems }
}

/** How a bot is billed, and why (the panel's label). */
export type SourceLabel =
  | 'api-key'
  | 'subscription'
  | 'subscription (override)'
  | 'subscription (no key)'
  | 'subscription (helper test failed)'
  | 'subscription (helper not tested yet)'
export type BotSource = { source: BotChatSource; label: SourceLabel }

/** The helper test's last outcome (src/billing-node.ts). `retry`: a failure that is not the key's
 *  fault (the API could not be reached, or answered neither 2xx nor 401/403), so it is run again at
 *  the next reconcile instead of waiting out RETEST_EVERY_MS. `inconclusive` is no longer produced
 *  (fail closed: an unreachable API is `failed`); it is still read from an older state file. */
export type HelperTest = { at: string; result: 'passed' | 'failed' | 'inconclusive'; why: string; item?: string; retry?: boolean }

/** The panel's words when the helper could not read the item unattended (owner decision). */
export const ALWAYS_ALLOW = 'Keychain access needs Always Allow once'

/** A bot's effective source (S13): subscription while there is no Keychain item, when listed in
 *  the override, or when the owner chose subscription; else api-key, but only once the helper test
 *  has passed (safe by default: a bot is never switched to a helper that does not work). A bot
 *  already switched stays on the key through an inconclusive test; a failed one moves it back. */
export function botSource(bot: string, input: { keyPresent: boolean; settings: BillingSettings; test: HelperTest | null; switched: boolean }): BotSource {
  if (!input.keyPresent) return { source: 'subscription', label: 'subscription (no key)' }
  if (input.settings.botsOnSubscription.includes(bot)) return { source: 'subscription', label: 'subscription (override)' }
  if (input.settings.botChat === 'subscription') return { source: 'subscription', label: 'subscription' }
  if (!input.test) return { source: 'subscription', label: 'subscription (helper not tested yet)' }
  if (input.test.result === 'passed') return { source: 'api-key', label: 'api-key' }
  if (input.test.result === 'inconclusive' && input.switched) return { source: 'api-key', label: 'api-key' }
  return { source: 'subscription', label: input.test.result === 'failed' ? 'subscription (helper test failed)' : 'subscription (helper not tested yet)' }
}

// --- The settings merge ------------------------------------------------------------------------

export type HelperState = 'ours' | 'foreign' | null
export type SettingsPlan =
  | {
      ok: true
      /** The new file text, or null when nothing changes. */
      next: string | null
      /** What changed: `set` (helper written), `remove` (our helper removed), `marker` (env added). */
      changes: ('set' | 'remove' | 'marker')[]
      /** The helper the file has after the plan. */
      helper: HelperState
      /** A different `apiKeyHelper` (never removed): its value, keys redacted. */
      foreignHelper: string | null
      /** OVERRIDING_ENV names present in the file's `env` (names only). */
      overriddenBy: string[]
      /** `LOOMWRIGHT_UNATTENDED` already set to another value: left alone, reported. */
      markerConflict: boolean
    }
  | { ok: false; why: string }

/** The file text after applying the bot's source (S13, Q1): `want: 'api-key'` sets `helper` (also
 *  over a helper the plugin wrote for another item), `subscription` removes the plugin's helper; both add `env.LOOMWRIGHT_UNATTENDED = "bot"` when the
 *  name is absent. Every other key keeps its value. Unparseable JSON, or a top level or `env` that
 *  is not an object, is left untouched (`ok: false`). `text: null` means no file yet. */
export function planSettings(text: string | null, want: BotChatSource, helperValue: string = HELPER_COMMAND): SettingsPlan {
  let obj: Record<string, unknown>
  if (text === null || !text.trim()) obj = {}
  else {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { ok: false, why: 'unparseable JSON: left untouched' }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, why: 'not a JSON object: left untouched' }
    obj = parsed as Record<string, unknown>
  }
  const envRaw = obj.env
  if (envRaw !== undefined && (envRaw === null || typeof envRaw !== 'object' || Array.isArray(envRaw))) return { ok: false, why: '`env` is not an object: left untouched' }
  const env = (envRaw ?? {}) as Record<string, unknown>
  const changes: ('set' | 'remove' | 'marker')[] = []
  const next: Record<string, unknown> = { ...obj }
  const current = obj.apiKeyHelper
  const isOurs = isPluginHelper(current)
  const foreign = current !== undefined && !isOurs ? redactKeys(typeof current === 'string' ? current : JSON.stringify(current)).slice(0, 200) : null
  let helper: HelperState = current === undefined ? null : isOurs ? 'ours' : 'foreign'
  if (want === 'api-key' && (current === undefined || (isOurs && current !== helperValue))) {
    next.apiKeyHelper = helperValue
    changes.push('set')
    helper = 'ours'
  } else if (want === 'subscription' && isOurs) {
    delete next.apiKeyHelper
    changes.push('remove')
    helper = null
  }
  const markerConflict = env[MARKER_NAME] !== undefined && env[MARKER_NAME] !== MARKER_VALUE
  if (env[MARKER_NAME] === undefined) {
    next.env = { ...env, [MARKER_NAME]: MARKER_VALUE }
    changes.push('marker')
  }
  const overriddenBy = OVERRIDING_ENV.filter((name) => env[name] !== undefined)
  return {
    ok: true,
    next: changes.length ? `${JSON.stringify(next, null, 2)}\n` : null,
    changes,
    helper,
    foreignHelper: foreign,
    overriddenBy,
    markerConflict
  }
}

/** The helper a settings file has now: the plugin's, another, or none (unparseable: none). */
export function currentHelper(text: string | null): HelperState {
  if (!text) return null
  try {
    const obj = JSON.parse(text) as { apiKeyHelper?: unknown } | null
    if (!obj || typeof obj !== 'object' || obj.apiKeyHelper === undefined) return null
    return isPluginHelper(obj.apiKeyHelper) ? 'ours' : 'foreign'
  } catch {
    return null
  }
}

// --- Keys --------------------------------------------------------------------------------------

/** Key kinds that cannot call the Messages API, refused by shape (an admin key manages the
 *  organisation only). */
export const REFUSED_KEY_KINDS = ['admin'] as const

/** An API key's shape: `sk-ant-<kind>[NN]-<rest>`, where `<kind>` is 2-16 lowercase letters with an
 *  optional two-digit version (`api03`, `usr`, …), `<rest>` at least 20 of `[A-Za-z0-9_-]`, and the
 *  whole at most 512 characters. Not one hard-coded prefix: Anthropic issues more than one kind
 *  (an `sk-ant-usr…` key is a working API key), and the helper test's live API call is what decides
 *  whether a key works. Refused here: anything not starting `sk-ant-`, and a known non-Messages kind
 *  (`REFUSED_KEY_KINDS`, any kind starting with one: `sk-ant-admin01-…`). */
export function isApiKeyShape(text: string): boolean {
  if (text.length > 512) return false
  const m = /^sk-ant-([a-z]{2,16})(\d{2})?-[A-Za-z0-9_-]{20,}$/.exec(text)
  return !!m && !REFUSED_KEY_KINDS.some((kind) => m[1].startsWith(kind))
}

/** Any `sk-ant-…` token in `text`, replaced by a fixed placeholder. */
export function redactKeys(text: string): string {
  return text.replace(/sk-ant-[A-Za-z0-9_-]*/g, 'sk-ant-[redacted]')
}

// --- The write log -----------------------------------------------------------------------------

export type WriteAction = 'set' | 'remove' | 'marker'
export type WriteLine = {
  v: 1
  at: string
  bot: string
  /** The changes this write made, in order (one line per write). */
  action: WriteAction
  actions: WriteAction[]
  beforeSha256: string | null
  afterSha256: string
  /** Why: the owner's settings, a missing key, or the helper test that failed (auto-revert). */
  reason: string
  /** The backup of the file before this write, relative to the store; null when it was absent. */
  backup: string | null
}

/** One log line. `action` is the line's main change (set / remove beat the marker). */
export function writeLine(input: { at: string; bot: string; actions: WriteAction[]; beforeSha256: string | null; afterSha256: string; reason: string; backup: string | null }): WriteLine {
  const action: WriteAction = input.actions.includes('set') ? 'set' : input.actions.includes('remove') ? 'remove' : 'marker'
  return { v: 1, at: input.at, bot: input.bot, action, actions: input.actions, beforeSha256: input.beforeSha256, afterSha256: input.afterSha256, reason: redactKeys(input.reason), backup: input.backup }
}

/** The log's well-formed lines, oldest first. */
export function parseWrites(text: string | null): WriteLine[] {
  const out: WriteLine[] = []
  for (const line of (text ?? '').split('\n')) {
    if (!line.trim()) continue
    try {
      const raw = JSON.parse(line) as Partial<WriteLine>
      if (raw && raw.v === 1 && typeof raw.bot === 'string' && typeof raw.at === 'string' && (raw.action === 'set' || raw.action === 'remove' || raw.action === 'marker')) out.push(raw as WriteLine)
    } catch {
      // A torn line: skipped.
    }
  }
  return out
}

/** The bot's last `set` (when it was switched to the key), epoch ms; null when never. */
export function lastSetAt(writes: readonly WriteLine[], bot: string): number | null {
  for (let i = writes.length - 1; i >= 0; i--) {
    const w = writes[i]
    if (w.bot === bot && w.action === 'set') {
      const t = Date.parse(w.at)
      return Number.isFinite(t) ? t : null
    }
  }
  return null
}

// --- The state file ----------------------------------------------------------------------------

export type BotRow = {
  name: string
  source: BotChatSource
  label: SourceLabel
  /** The helper in the bot's settings file now. */
  helper: HelperState
  /** Problems with this bot, most important first (no values, keys redacted). */
  warnings: string[]
}

export type BillingState = {
  v: 1
  writtenAt: string
  keyPresent: boolean
  test: HelperTest | null
  bots: BotRow[]
  /** Problems not tied to one bot: settings, Orca's environment, unknown override names. */
  warnings: string[]
  /** Bots moved back to the subscription because the helper test failed (auto-revert), newest last. */
  reverts: { at: string; bot: string; why: string }[]
  /** Today's credit spend of the bots on the key (src/billing-credit.ts), for the hook and panel. */
  credit: CreditSpend | null
  /** sha256 of each enabled automation's prompt, whitespace folded, in full and its first 160
   *  characters: the hook tells an automation run from the owner's typing (Q4). */
  automationHashes: string[]
}

/** What the worker writes into billing-state.json for the hook and the panel. */
export type CreditSpend = {
  /** Local date (in the budget's zone) the spend is for. */
  date: string
  /** When the worker computed it. */
  at: string
  timezone: string
  totalUsd: number
  perBot: Record<string, { usd: number; since: string; files: number }>
  source: 'token-estimate'
  /** Problems reading transcripts (names only). */
  errors: string[]
}


export function parseBillingState(text: string | null): BillingState | null {
  if (!text) return null
  try {
    const raw = JSON.parse(text) as Partial<BillingState>
    if (!raw || raw.v !== 1 || !Array.isArray(raw.bots)) return null
    return {
      v: 1,
      writtenAt: typeof raw.writtenAt === 'string' ? raw.writtenAt : '',
      keyPresent: raw.keyPresent === true,
      test: raw.test && typeof raw.test === 'object' ? (raw.test as HelperTest) : null,
      bots: raw.bots.filter((b): b is BotRow => !!b && typeof b === 'object' && typeof (b as BotRow).name === 'string' && ((b as BotRow).source === 'api-key' || (b as BotRow).source === 'subscription')),
      warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((w): w is string => typeof w === 'string') : [],
      reverts: Array.isArray(raw.reverts) ? raw.reverts : [],
      credit: parseCredit(raw.credit),
      automationHashes: Array.isArray(raw.automationHashes) ? raw.automationHashes.filter((h): h is string => typeof h === 'string') : []
    }
  } catch {
    return null
  }
}

function parseCredit(raw: unknown): CreditSpend | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Partial<CreditSpend>
  if (typeof c.date !== 'string' || typeof c.at !== 'string' || typeof c.totalUsd !== 'number' || !Number.isFinite(c.totalUsd) || !c.perBot || typeof c.perBot !== 'object') return null
  return {
    date: c.date,
    at: c.at,
    timezone: typeof c.timezone === 'string' ? c.timezone : '',
    totalUsd: c.totalUsd,
    perBot: c.perBot,
    source: 'token-estimate',
    errors: Array.isArray(c.errors) ? c.errors.filter((e): e is string => typeof e === 'string') : []
  }
}

/** The bot a session's cwd is in, when it is under `<home>/.orca/bots/<bot>` (Q7: the session's
 *  folder decides). */
export function botOfCwd(cwd: string | null | undefined, home: string): string | null {
  if (!cwd) return null
  const root = `${home.replace(/\/+$/, '')}/.orca/bots/`
  const path = cwd.replace(/\/+$/, '')
  if (!path.startsWith(root)) return null
  const name = path.slice(root.length).split('/')[0]
  return name && BOT_NAME.test(name) && !name.startsWith('.') ? name : null
}
