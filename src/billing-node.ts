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
/** The live check's limit: short, and a timeout fails (retried at the next reconcile). */
export const API_TIMEOUT_MS = 8_000
/** The tiny call: lists one model. Authenticated, free, no tokens. */
export const AUTH_CHECK_URL = 'https://api.anthropic.com/v1/models?limit=1'
export const ANTHROPIC_VERSION = '2023-06-01'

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
 *  status (it throws on a network failure or timeout). The live call is authoritative: 2xx passes,
 *  401/403 fails, and anything else (unreachable, timed out, another status) also FAILS, with
 *  `retry` so the next reconcile tests again; a bot is never put on a key the API has not just
 *  accepted. */
export async function testHelperWith(run: Run, call: (key: string) => Promise<number>, k: KeychainItem): Promise<Omit<HelperTest, 'at'>> {
  const item = `${k.service}/${k.account}`
  const r = await run('/usr/bin/security', helperArgs(k), HELPER_TIMEOUT_MS)
  if (r.code === null) return { result: 'failed', item, why: `the helper did not finish in ${HELPER_TIMEOUT_MS / 1000} s (macOS is likely asking whether /usr/bin/security may read ${item}): ${ALWAYS_ALLOW}` }
  if (r.code === 44) return { result: 'failed', item, why: `the Keychain item ${item} was not found` }
  if (r.code !== 0) return { result: 'failed', item, why: `the helper exited ${r.code} reading ${item}: ${ALWAYS_ALLOW} (or the item is not readable)` }
  const key = r.stdout.trim()
  if (!key) return { result: 'failed', item, why: 'the helper printed nothing' }
  if (key.startsWith('sk-ant-admin')) return { result: 'failed', item, why: 'the helper printed an admin key, which cannot call the Messages API' }
  if (!isApiKeyShape(key)) return { result: 'failed', item, why: 'the helper printed something that is not an API key (expected sk-ant-<kind>-…)' }
  let status: number
  try {
    status = await call(key)
  } catch {
    // The error is dropped unread: a fetch error may quote the request.
    return { result: 'failed', retry: true, item, why: 'the API could not be reached to check the key (will retry next round)' }
  }
  if (status >= 200 && status < 300) return { result: 'passed', item, why: `the helper printed a key the API accepted (HTTP ${status})` }
  if (status === 401 || status === 403) return { result: 'failed', item, why: `the key was refused by the API (HTTP ${status})` }
  return { result: 'failed', retry: true, item, why: `the API check answered HTTP ${status} (will retry next round)` }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: unknown }) => Promise<{ status: number }>

/** The authenticated call over `doFetch` (no body, no tokens), with a hard timeout. It returns only
 *  the HTTP status; a network failure or timeout throws a fixed error that never carries the key. */
export function callModelsWith(doFetch: Fetch, timeoutMs: number = API_TIMEOUT_MS): (key: string) => Promise<number> {
  return async (key) => {
    try {
      const res = await doFetch(AUTH_CHECK_URL, {
        method: 'GET',
        headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION },
        signal: AbortSignal.timeout(timeoutMs)
      })
      return res.status
    } catch {
      throw new Error('the models API could not be reached or timed out')
    }
  }
}

/** The real authenticated call. */
export const callModels = (key: string): Promise<number> => callModelsWith(fetch)(key)

/** `~/.claude/settings.json`, read only. */
export function readUserSettings(home: string): string | null {
  try {
    return readFileSync(`${home}/.claude/settings.json`, 'utf8')
  } catch {
    return null
  }
}
