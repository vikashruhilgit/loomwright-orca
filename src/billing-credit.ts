// The credit cap for bots on the API key (docs/BUDGET.md "Billing source per bot"; requirement S13,
// D12 changed by D13, owner answers Q2-Q5). Pure: no I/O, no Node or Orca import, so the worker
// (which estimates the spend) and the Claude Code prompt hook (which enforces it) share it.
//
//  - The spend estimate: each credit bot's transcripts' assistant usage × list prices, counted once
//    per message id, only for messages from the later of the local day's start and the bot's last
//    switch to the key (`set` in billing-writes.jsonl). `source: "token-estimate"`; no admin key
//    for now (Q5).
//  - The cap: ONE total across credit bots (Q3): `budgetCreditDailyUsd` when set, else D12's
//    suggestion, which enforces (Q2); optionally `budgetBotCreditDailyUsd` per bot inside it.
//  - At or over it: a credit bot's new work pauses until local midnight (credit is billed by
//    calendar day), but the owner's typed prompts are only warned, never blocked (Q4).
import { creditSuggestion, EPSILON, localClock, nextLocalMidnight, type BudgetSettings } from './budget'
import type { CreditSpend } from './billing'

/** USD per million tokens (Anthropic list prices, 2026-11). `cacheRead` is per model; cache writes
 *  are 1.25 × input (5 min) and 2 × input (1 h). Most specific first. */
export type Price = { input: number; output: number; cacheRead: number; longInput?: { above: number; input: number; output: number } }
export const CREDIT_PRICES: (Price & { match: RegExp })[] = [
  { match: /(fable|mythos)-5-2/i, input: 8, output: 40, cacheRead: 0.2 },
  { match: /fable|mythos/i, input: 10, output: 50, cacheRead: 1 },
  { match: /opus-5-5/i, input: 4, output: 20, cacheRead: 0.2 },
  { match: /opus/i, input: 5, output: 25, cacheRead: 0.5 },
  { match: /sonnet-5-5/i, input: 2, output: 10, cacheRead: 0.1 },
  { match: /sonnet-5/i, input: 2, output: 10, cacheRead: 0.2 },
  { match: /sonnet/i, input: 3, output: 15, cacheRead: 0.3 },
  { match: /haiku-5-5/i, input: 0.1, output: 0.5, cacheRead: 0.01, longInput: { above: 100_000, input: 0.5, output: 2.5 } },
  { match: /haiku/i, input: 1, output: 5, cacheRead: 0.1 }
]
/** An unknown model is priced as the most expensive one, so the cap errs on the safe side. */
export const UNKNOWN_PRICE: Price = { input: 10, output: 50, cacheRead: 1 }
const CACHE_WRITE_5M = 1.25
const CACHE_WRITE_1H = 2
/** Fast mode costs twice the standard rate. */
const FAST = 2

type Usage = {
  input_tokens?: unknown
  output_tokens?: unknown
  cache_read_input_tokens?: unknown
  cache_creation_input_tokens?: unknown
  cache_creation?: { ephemeral_5m_input_tokens?: unknown; ephemeral_1h_input_tokens?: unknown } | null
  speed?: unknown
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/** One API response's dollars. */
export function messageCost(model: string, usage: Usage): number {
  const p: Price = CREDIT_PRICES.find((x) => x.match.test(model)) ?? UNKNOWN_PRICE
  const input = n(usage.input_tokens)
  const output = n(usage.output_tokens)
  const read = n(usage.cache_read_input_tokens)
  const split = usage.cache_creation && typeof usage.cache_creation === 'object' ? usage.cache_creation : null
  const w1h = split ? n(split.ephemeral_1h_input_tokens) : 0
  const w5m = split ? n(split.ephemeral_5m_input_tokens) : n(usage.cache_creation_input_tokens)
  const long = p.longInput && input + read + w5m + w1h > p.longInput.above ? p.longInput : null
  const inPrice = long ? long.input : p.input
  const outPrice = long ? long.output : p.output
  const readPrice = long ? p.cacheRead * (long.input / p.input) : p.cacheRead
  const usd = (input * inPrice + output * outPrice + read * readPrice + w5m * inPrice * CACHE_WRITE_5M + w1h * inPrice * CACHE_WRITE_1H) / 1_000_000
  return usage.speed === 'fast' ? usd * FAST : usd
}

/** Each message's cost by id, from one transcript, for messages whose timestamp `counts` (today,
 *  while the bot was on the key).
 *  Claude Code writes one line per content block with the message's usage repeated (the last line
 *  carries the final output count), so the last line per id wins. */
export function transcriptCosts(text: string, counts: (at: number) => boolean, into: Map<string, number> = new Map()): Map<string, number> {
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue
    let raw: { type?: unknown; timestamp?: unknown; requestId?: unknown; message?: { id?: unknown; model?: unknown; usage?: Usage } }
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    if (raw.type !== 'assistant' || !raw.message?.usage) continue
    const at = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN
    if (!Number.isFinite(at) || !counts(at)) continue
    const model = typeof raw.message.model === 'string' ? raw.message.model : ''
    if (model === '<synthetic>') continue
    const id = typeof raw.message.id === 'string' ? raw.message.id : typeof raw.requestId === 'string' ? raw.requestId : `line:${at}:${line.length}`
    into.set(id, messageCost(model, raw.message.usage))
  }
  return into
}

/** The spans a bot was on the key today, from its `set` / `remove` writes (oldest first): each
 *  `set` opens one, the next `remove` closes it; clipped to [dayStart, now]. */
export function keySpans(writes: readonly { at: string; bot: string; action: string }[], bot: string, dayStart: number, now: number): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = []
  let open: number | null = null
  for (const w of writes) {
    if (w.bot !== bot) continue
    const t = Date.parse(w.at)
    if (!Number.isFinite(t)) continue
    if (w.action === 'set' && open === null) open = t
    else if (w.action === 'remove' && open !== null) {
      spans.push({ from: open, to: t })
      open = null
    }
  }
  if (open !== null) spans.push({ from: open, to: now })
  return spans.map((s) => ({ from: Math.max(s.from, dayStart), to: Math.min(s.to, now) })).filter((s) => s.to >= s.from)
}

export function sumCosts(costs: Map<string, number>): number {
  let total = 0
  for (const v of costs.values()) total += v
  return Math.round(total * 1e6) / 1e6
}

/** Claude Code's transcript folder name for a cwd: every character outside [A-Za-z0-9] becomes `-`
 *  (`/Users/me/.orca/bots/lw-dev` → `-Users-me--orca-bots-lw-dev`, as on this Mac). */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

// --- The cap -----------------------------------------------------------------------------------

export type CreditCap = { usd: number; basis: 'set' | 'monthly-limit' | 'default'; note: string }

/** The enforced total daily cap (Q2: the suggestion enforces when none is set). */
export function creditCap(settings: BudgetSettings, now: number, timeZone: string): CreditCap {
  if (settings.creditDailyUsd > 0) return { usd: settings.creditDailyUsd, basis: 'set', note: 'set in Settings' }
  const s = creditSuggestion(settings, now, timeZone)
  return { usd: s.usdPerDay, basis: s.basis, note: s.note }
}

export type CreditVerdict =
  | { action: 'allow'; message: null }
  | { action: 'warn'; message: string; once: string }
  | { action: 'block'; reason: string }

/** Older estimates still enforce (spend only grows within a day), with a warning. */
export const CREDIT_STALE_MS = 10 * 60_000

/** The prompt gate for a credit bot's session (S13, Q3, Q4). `ownerTyped`: the prompt is one the
 *  owner typed (src/billing-credit.ts classifyBotPrompt), which is only warned. */
export function creditGate(input: {
  now: number
  bot: string
  spend: CreditSpend | null
  settings: BudgetSettings
  timezone: string
  today: string
  ownerTyped: boolean
}): CreditVerdict {
  const { spend, settings } = input
  if (!settings.enabled) return { action: 'allow', message: null }
  if (!spend || spend.date !== input.today) {
    return { action: 'warn', message: 'Loomwright budget: no credit estimate for today yet (the plugin worker has not computed one); this credit bot runs uncapped until it does.', once: 'credit-none' }
  }
  const cap = creditCap(settings, input.now, input.timezone)
  const mine = spend.perBot[input.bot]?.usd ?? 0
  const resumeAt = nextLocalMidnight(input.now, input.timezone)
  const until = `${localClock(resumeAt, input.timezone)} ${input.timezone}`
  let reason: string | null = null
  if (spend.totalUsd + EPSILON >= cap.usd) {
    reason = `daily credit cap reached: credit bots spent ${usd(spend.totalUsd)} of ${usd(cap.usd)} today (${cap.basis === 'set' ? 'cap set in Settings' : `suggested cap, ${cap.note}`}; token estimate)`
  } else if (settings.botCreditDailyUsd > 0 && mine + EPSILON >= settings.botCreditDailyUsd) {
    reason = `this bot's daily credit cap reached: ${usd(mine)} of ${usd(settings.botCreditDailyUsd)} today (token estimate)`
  }
  const age = input.now - (Date.parse(spend.at) || 0)
  if (!reason) {
    if (age > CREDIT_STALE_MS) return { action: 'warn', message: `Loomwright budget: the credit estimate is ${Math.round(age / 60_000)} min old (credit bots ${usd(spend.totalUsd)} of ${usd(cap.usd)} today); the plugin worker may not be running.`, once: 'credit-stale' }
    return { action: 'allow', message: null }
  }
  if (input.ownerTyped) {
    return { action: 'warn', message: `Loomwright budget: ${reason}. Your own prompts to this bot still run (Q4); its unattended work is paused until ${until}.`, once: 'over-credit' }
  }
  return {
    action: 'block',
    reason: `Loomwright budget (binding: credit): ${reason}; this bot's new unattended work is paused until ${until}. Work already running finishes. The owner can raise budgetCreditDailyUsd in Orca → Settings → Loomwright (docs/BUDGET.md).`
  }
}

function usd(v: number): string {
  return `$${v.toFixed(2)}`
}

// --- Who typed the prompt (Q4) -----------------------------------------------------------------

/** Text Orca puts before a bot prompt: `[Orca: …]` / `[Your SOUL.md …]` notes, each optionally
 *  followed by a `<<< … >>>` block, repeated. Returns what follows. */
export function stripOrcaPreamble(prompt: string): string {
  let rest = prompt.replace(/^\s+/, '')
  for (let guard = 0; guard < 20; guard++) {
    const m = /^\[(?:Orca\b|Your SOUL\.md\b)[^\n]*?\](?:[ \t]*\n|$)/.exec(rest)
    if (!m) break
    rest = rest.slice(m[0].length)
    const block = /^<<<\n[\s\S]*?\n>>>(?:[ \t]*\n|$)/.exec(rest)
    if (block) rest = rest.slice(block[0].length)
    rest = rest.replace(/^\s+/, '')
  }
  return rest
}

/** Prompts Orca or another session sends a bot without a person typing them (seen in the bot homes'
 *  transcripts, 2026-12-02): orchestration and item mail, Orca's own runs and notes. */
const UNATTENDED_ENDS = [/Orca: you were just created\. Start your first-run setup\.$/]
const UNATTENDED_STARTS = [/^──── From: /, /^<task-notification>/, /^Orca: /, /^Look around: find what is waiting on your owner/, /^Name this chat from the user's first request/]

export type PromptOrigin = { ownerTyped: boolean; why: string }

/** Whether a prompt to a bot is one its owner typed (Q4: warned only) or unattended work (blocked
 *  over the cap). Unattended: Orca mail and notes, an enabled automation's prompt
 *  (`isAutomationPrompt`, matched after Orca's preamble), or nothing left after the preamble.
 *  Anything else counts as the owner's: the owner is never blocked by a guess. */
export function classifyBotPrompt(prompt: string, isAutomationPrompt: (text: string) => boolean): PromptOrigin {
  const rest = stripOrcaPreamble(prompt).trim()
  if (!rest) return { ownerTyped: false, why: 'an Orca note with no message' }
  if (UNATTENDED_STARTS.some((r) => r.test(rest)) || UNATTENDED_ENDS.some((r) => r.test(rest))) return { ownerTyped: false, why: 'Orca mail or an Orca run' }
  if (isAutomationPrompt(rest)) return { ownerTyped: false, why: 'an automation run' }
  return { ownerTyped: true, why: 'typed by the owner' }
}

/** How an automation prompt is compared: whitespace runs folded, trimmed. Its first
 *  AUTOMATION_HEAD characters are compared too, so a prompt Orca extends still matches. */
export const AUTOMATION_HEAD = 160
export function normalizePrompt(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
