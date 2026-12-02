// The billing writer's real reaches outside Orca (src/billing-worker.ts): bot-home files, the
// Keychain item's existence, and the helper test. docs/BUDGET.md "Billing source per bot".
//
// The helper test (owner's addition: safe by default) runs the EXACT helper command Claude Code
// will run, checks that what it printed has an API key's shape, then makes one tiny authenticated
// call (GET /v1/models?limit=1: no tokens, no charge). The printed key lives only in a local
// variable of `testHelperWith` for that one call: it is never returned, logged, written or put in
// an error text (every `why` below is a fixed sentence plus a status code or exit code).
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { ALWAYS_ALLOW, helperArgs, isApiKeyShape, type HelperTest, type KeychainItem } from './billing'
import type { BillingFs } from './billing-worker'
import { nodeBudgetFs } from './budget-worker'

declare const fetch: (url: string, init: { method: string; headers: Record<string, string>; signal?: unknown }) => Promise<{ status: number }>
declare const AbortSignal: { timeout(ms: number): unknown }

/** A hard limit on the helper: `security` waits forever on an allow dialog nobody answers, so the
 *  child is killed (SIGKILL) after this and the test fails closed. */
export const HELPER_TIMEOUT_MS = 5_000
export const API_TIMEOUT_MS = 15_000
/** The tiny call: lists one model. Authenticated, free, no tokens. */
export const AUTH_CHECK_URL = 'https://api.anthropic.com/v1/models?limit=1'

export function nodeBillingFs(): BillingFs {
  const budget = nodeBudgetFs()
  return {
    readText: budget.readText,
    writeAtomic: budget.writeAtomic,
    createExclusive: budget.createExclusive,
    exists: budget.exists,
    appendText: (path, text) => writeFileSync(path, text, { flag: 'a', mode: 0o600 }),
    mkdirp: (path) => void mkdirSync(path, { recursive: true, mode: 0o700 }),
    mtimeMs: (path) => {
      try {
        return statSync(path).mtimeMs
      } catch {
        return null
      }
    },
    listDirs: (path) => {
      try {
        return readdirSync(path).filter((name) => existsSync(`${path}/${name}`))
      } catch {
        return []
      }
    }
  }
}

type Run = (file: string, args: readonly string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string }>

/** Runs a program; resolves with its exit code (null: killed or not started) and stdout. Its
 *  output never reaches a log from here. */
export function runWith(env: Record<string, string | undefined>): Run {
  return (file, args, timeoutMs) =>
    new Promise((resolve) => {
      const child = execFile(file, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, env }, (error, stdout) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
        resolve({ code, stdout: typeof stdout === 'string' ? stdout : '' })
      }) as { stdin?: { end(): void } | null }
      child.stdin?.end()
    })
}

/** Whether the Keychain has the item: `security find-generic-password -s <service> -a <account>`
 *  WITHOUT `-w` (exit 0 found, 44 not found). It reads only attributes, so macOS shows no dialog;
 *  the listing is discarded unread. */
export async function keyPresentWith(run: Run, k: KeychainItem): Promise<boolean> {
  const r = await run('/usr/bin/security', ['find-generic-password', '-s', k.service, '-a', k.account], HELPER_TIMEOUT_MS)
  return r.code === 0
}

/** The helper test, unattended and failing closed. `run` runs the helper's exact argv
 *  (`/usr/bin/security find-generic-password -s … -a … -w`) directly, so the hard timeout kills
 *  `security` itself, not a shell around it. A timeout (an allow dialog), a non-zero exit, empty
 *  output or a malformed key FAIL. `call` makes the authenticated request and returns its HTTP
 *  status (it throws on a network failure). */
export async function testHelperWith(run: Run, call: (key: string) => Promise<number>, k: KeychainItem): Promise<Omit<HelperTest, 'at'>> {
  const item = `${k.service}/${k.account}`
  const r = await run('/usr/bin/security', helperArgs(k), HELPER_TIMEOUT_MS)
  if (r.code === null) return { result: 'failed', item, why: `the helper did not finish in ${HELPER_TIMEOUT_MS / 1000} s (macOS is likely asking whether /usr/bin/security may read ${item}): ${ALWAYS_ALLOW}` }
  if (r.code === 44) return { result: 'failed', item, why: `the Keychain item ${item} was not found` }
  if (r.code !== 0) return { result: 'failed', item, why: `the helper exited ${r.code} reading ${item}: ${ALWAYS_ALLOW} (or the item is not readable)` }
  const key = r.stdout.trim()
  if (!key) return { result: 'failed', item, why: 'the helper printed nothing' }
  if (!isApiKeyShape(key)) return { result: 'failed', item, why: 'the helper printed something that is not an API key (expected sk-ant-api…)' }
  let status: number
  try {
    status = await call(key)
  } catch {
    return { result: 'inconclusive', item, why: 'the key has the right shape, but the API could not be reached to check it' }
  }
  if (status >= 200 && status < 300) return { result: 'passed', item, why: `the helper printed a key the API accepted (HTTP ${status})` }
  if (status === 401 || status === 403) return { result: 'failed', item, why: `the API refused the key (HTTP ${status})` }
  return { result: 'inconclusive', item, why: `the key has the right shape; the API check answered HTTP ${status}` }
}

/** The real authenticated call (no body, no tokens). */
export async function callModels(key: string): Promise<number> {
  const res = await fetch(AUTH_CHECK_URL, {
    method: 'GET',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    signal: AbortSignal.timeout(API_TIMEOUT_MS)
  })
  return res.status
}

/** `~/.claude/settings.json`, read only. */
export function readUserSettings(home: string): string | null {
  try {
    return readFileSync(`${home}/.claude/settings.json`, 'utf8')
  } catch {
    return null
  }
}
