// The sanctioned bot-home writer (requirement S13, owner answers Q1-Q8 and the safe-by-default
// addition), over TEMP homes and a temp store only: never a real bot home, ~/.claude or store.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { ALWAYS_ALLOW, BILLING_BACKUP_DIR, BILLING_STATE_FILE, BILLING_WRITES_FILE, billingSettingsFrom, DEFAULT_KEYCHAIN, HELPER_COMMAND, helperArgs, MARKER_NAME, parseBillingState, parseWrites, type KeychainItem } from './billing'
import { AUTH_CHECK_URL, callModelsWith, keyPresentWith, runWith, testHelperWith } from './billing-node'
import { nodeBillingFs } from './billing-node'
import { automationHashes, estimateCredit, reconcileOnce, refreshCredit, registerBilling, RETEST_EVERY_MS, sha256, type BillingDeps } from './billing-worker'

declare const process: { cwd(): string }

const LW_DEV = readFileSync(`${process.cwd()}/src/fixtures/billing/lw-dev-settings.local.json`, 'utf8')
const FAKE_KEY = `sk-ant-api03-${'Z'.repeat(60)}`
const NOW = Date.parse('2026-12-02T10:00:00Z')

type World = { home: string; bots: string; store: string; cleanup(): void }

/** A temp home: three bots (lw-dev with the fixture env, tony and studio-dev without settings),
 *  a user ~/.claude/settings.json and a workspace's settings that must never change. */
function world(): World {
  const home = mkdtempSync(`${tmpdir()}/billing-home-`)
  const bots = `${home}/.orca/bots`
  for (const bot of ['lw-dev', 'tony', 'studio-dev']) {
    mkdirSync(`${bots}/${bot}/.claude`, { recursive: true })
    writeFileSync(`${bots}/${bot}/bot.json`, '{}')
  }
  mkdirSync(`${bots}/not-a-bot`, { recursive: true }) // no bot.json: never touched
  writeFileSync(`${bots}/lw-dev/.claude/settings.local.json`, LW_DEV)
  mkdirSync(`${home}/.claude`, { recursive: true })
  writeFileSync(`${home}/.claude/settings.json`, '{"hooks":{}}\n')
  writeFileSync(`${home}/.claude/settings.local.json`, '{}\n')
  mkdirSync(`${home}/orca/workspaces/repo/.claude`, { recursive: true })
  writeFileSync(`${home}/orca/workspaces/repo/.claude/settings.local.json`, '{"env":{}}\n')
  const store = mkdtempSync(`${tmpdir()}/billing-store-`)
  return { home, bots, store, cleanup: () => [home, store].forEach((d) => rmSync(d, { recursive: true, force: true })) }
}

type Fake = BillingDeps & { tests: number; key: boolean; result: 'passed' | 'failed' | 'inconclusive'; retry?: boolean; at: number }

function deps(w: World, over: Partial<BillingDeps> = {}): Fake {
  const d: Fake = {
    tests: 0,
    key: true,
    result: 'passed',
    at: NOW,
    botsDir: w.bots,
    storeDir: () => w.store,
    fs: nodeBillingFs(),
    keyPresent: async () => d.key,
    testHelper: async () => {
      d.tests++
      return { result: d.result, why: `fake ${d.result}`, ...(d.retry ? { retry: true } : {}) }
    },
    now: () => d.at,
    timers: false,
    hostEnvNames: ['PATH', 'HOME'],
    userSettingsText: () => readFileSync(`${w.home}/.claude/settings.json`, 'utf8'),
    ...over
  }
  return d
}

const settings = (raw: Record<string, unknown> = {}) => ({ settings: billingSettingsFrom(raw).settings, problems: [] as string[] })

async function run(d: Fake, raw: Record<string, unknown> = {}, forceTest = false) {
  const prev = parseBillingState(d.fs.readText(`${d.storeDir()}/${BILLING_STATE_FILE}`))
  return reconcileOnce(d, { ...settings(raw), test: prev?.test ?? null, forceTest })
}

const read = (w: World, bot: string) => {
  const path = `${w.bots}/${bot}/.claude/settings.local.json`
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> & { env?: Record<string, string> }) : null
}
const log = (w: World) => parseWrites(existsSync(`${w.store}/${BILLING_WRITES_FILE}`) ? readFileSync(`${w.store}/${BILLING_WRITES_FILE}`, 'utf8') : null)
const untouched = (w: World) => [`${w.home}/.claude/settings.json`, `${w.home}/.claude/settings.local.json`, `${w.home}/orca/workspaces/repo/.claude/settings.local.json`].map((p) => sha256(readFileSync(p, 'utf8')))

test('S13 AC1: no Keychain item: every bot on the subscription, our helper removed, no helper test, the marker added (Q1)', async () => {
  const w = world()
  try {
    writeFileSync(`${w.bots}/tony/.claude/settings.local.json`, JSON.stringify({ apiKeyHelper: HELPER_COMMAND }))
    const d = deps(w)
    d.key = false
    const { state } = await run(d)
    assert.equal(d.tests, 0)
    assert.equal(state.keyPresent, false)
    for (const bot of state.bots) {
      assert.equal(bot.source, 'subscription')
      assert.equal(bot.label, 'subscription (no key)')
      assert.equal(read(w, bot.name)?.apiKeyHelper, undefined)
      assert.equal(read(w, bot.name)?.env?.[MARKER_NAME], 'bot')
    }
    assert.deepEqual(state.bots.map((b) => b.name), ['lw-dev', 'studio-dev', 'tony'])
    assert.equal(existsSync(`${w.bots}/not-a-bot/.claude`), false)
    assert.equal(log(w).find((l) => l.bot === 'tony')?.reason, 'no Keychain item: back to the subscription')
  } finally {
    w.cleanup()
  }
})

test('S13 AC2: the item, defaults, helper test passed: each bot gains exactly the helper (and the marker), every other key kept; a second reconcile writes nothing', async () => {
  const w = world()
  try {
    const d = deps(w)
    const before = untouched(w)
    await run(d)
    assert.equal(d.tests, 1)
    assert.deepEqual(read(w, 'lw-dev'), {
      env: { OTEL_RESOURCE_ATTRIBUTES: 'service.name=fixture-bot,team=fixture', [MARKER_NAME]: 'bot' },
      apiKeyHelper: HELPER_COMMAND
    })
    for (const bot of ['tony', 'studio-dev']) assert.deepEqual(read(w, bot), { env: { [MARKER_NAME]: 'bot' }, apiKeyHelper: HELPER_COMMAND })
    const lines = log(w).length
    const bytes = readFileSync(`${w.bots}/lw-dev/.claude/settings.local.json`, 'utf8')
    d.at += 60_000
    const second = await run(d)
    assert.equal(second.writes.length, 0)
    assert.equal(log(w).length, lines)
    assert.equal(readFileSync(`${w.bots}/lw-dev/.claude/settings.local.json`, 'utf8'), bytes)
    assert.equal(d.tests, 1) // the last test is still recent
    // AC4: ~/.claude/settings.json, ~/.claude/settings.local.json and a workspace's settings unchanged.
    assert.deepEqual(untouched(w), before)
  } finally {
    w.cleanup()
  }
})

test('S13 AC3: the override moves tony back, the others keep theirs; a different helper is never removed and is reported', async () => {
  const w = world()
  try {
    const d = deps(w)
    await run(d)
    writeFileSync(`${w.bots}/studio-dev/.claude/settings.local.json`, JSON.stringify({ apiKeyHelper: '/opt/my-helper.sh', env: { [MARKER_NAME]: 'bot' } }))
    const { state } = await run(d, { billingBotsOnSubscription: 'tony, studio-dev, ghost' })
    assert.equal(read(w, 'tony')?.apiKeyHelper, undefined)
    assert.equal(read(w, 'lw-dev')?.apiKeyHelper, HELPER_COMMAND)
    assert.equal(read(w, 'studio-dev')?.apiKeyHelper, '/opt/my-helper.sh')
    const studio = state.bots.find((b) => b.name === 'studio-dev')!
    assert.equal(studio.helper, 'foreign')
    assert.match(studio.warnings.join(), /not the plugin's: left alone/)
    assert.equal(state.bots.find((b) => b.name === 'tony')?.label, 'subscription (override)')
    assert.ok(state.warnings.some((x) => /"ghost", which is not a bot folder/.test(x)))
  } finally {
    w.cleanup()
  }
})

test('S13 AC4: every write appends one log line with both hashes, and backs up the file it replaced', async () => {
  const w = world()
  try {
    const d = deps(w)
    const { writes } = await run(d)
    assert.equal(writes.length, 3)
    const lines = log(w)
    assert.equal(lines.length, 3)
    const lw = lines.find((l) => l.bot === 'lw-dev')!
    assert.equal(lw.action, 'set')
    assert.deepEqual(lw.actions, ['set', 'marker'])
    assert.equal(lw.beforeSha256, sha256(LW_DEV))
    assert.equal(lw.afterSha256, sha256(readFileSync(`${w.bots}/lw-dev/.claude/settings.local.json`, 'utf8')))
    assert.equal(readFileSync(`${w.store}/${lw.backup}`, 'utf8'), LW_DEV)
    const tony = lines.find((l) => l.bot === 'tony')!
    assert.equal(tony.beforeSha256, null) // there was no file: nothing to back up
    assert.equal(tony.backup, null)
    assert.deepEqual(readdirSync(`${w.store}/${BILLING_BACKUP_DIR}`).length, 1)
  } finally {
    w.cleanup()
  }
})

test('Owner addition: safe by default: a failed or inconclusive helper test never switches a bot', async () => {
  for (const result of ['failed', 'inconclusive'] as const) {
    const w = world()
    try {
      const d = deps(w)
      d.result = result
      const { state } = await run(d)
      for (const bot of ['lw-dev', 'tony', 'studio-dev']) assert.equal(read(w, bot)?.apiKeyHelper, undefined, `${result} ${bot}`)
      assert.ok(state.bots.every((b) => b.source === 'subscription'))
      assert.match(state.warnings[0], new RegExp(`API key helper test ${result}`))
    } finally {
      w.cleanup()
    }
  }
})

test('Owner addition: auto-revert: when a later helper test fails, every switched bot goes back to the subscription, logged and listed', async () => {
  const w = world()
  try {
    const d = deps(w)
    await run(d)
    assert.equal(read(w, 'lw-dev')?.apiKeyHelper, HELPER_COMMAND)
    // An inconclusive re-test keeps the switched bots on the key.
    d.result = 'inconclusive'
    d.at += RETEST_EVERY_MS
    await run(d)
    assert.equal(read(w, 'lw-dev')?.apiKeyHelper, HELPER_COMMAND)
    // A failed one reverts them.
    d.result = 'failed'
    d.at += RETEST_EVERY_MS
    const { state, writes } = await run(d)
    assert.equal(d.tests, 3)
    for (const bot of ['lw-dev', 'tony', 'studio-dev']) assert.equal(read(w, bot)?.apiKeyHelper, undefined)
    assert.equal(read(w, 'lw-dev')?.env?.OTEL_RESOURCE_ATTRIBUTES, 'service.name=fixture-bot,team=fixture')
    assert.equal(writes.length, 3)
    assert.ok(writes.every((l) => l.action === 'remove' && /^auto-revert: helper test failed \(fake failed\)/.test(l.reason)))
    assert.deepEqual(state.reverts.map((r) => r.bot).sort(), ['lw-dev', 'studio-dev', 'tony'])
    assert.equal(state.bots[0].label, 'subscription (helper test failed)')
    // It comes back once a test passes again (the next re-test).
    d.result = 'passed'
    d.at += RETEST_EVERY_MS
    await run(d)
    assert.equal(read(w, 'lw-dev')?.apiKeyHelper, HELPER_COMMAND)
  } finally {
    w.cleanup()
  }
})

test('S13: the key appearing forces a helper test at once; removing it moves every bot back', async () => {
  const w = world()
  try {
    const d = deps(w)
    d.key = false
    await run(d)
    d.key = true
    d.at += 60_000
    await run(d, {}, true)
    assert.equal(d.tests, 1)
    assert.equal(read(w, 'tony')?.apiKeyHelper, HELPER_COMMAND)
    d.key = false
    await run(d)
    assert.equal(read(w, 'tony')?.apiKeyHelper, undefined)
  } finally {
    w.cleanup()
  }
})

test('S13: an unparseable settings file is left untouched and reported', async () => {
  const w = world()
  try {
    writeFileSync(`${w.bots}/lw-dev/.claude/settings.local.json`, '{"env": {')
    const { state } = await run(deps(w))
    assert.equal(readFileSync(`${w.bots}/lw-dev/.claude/settings.local.json`, 'utf8'), '{"env": {')
    assert.match(state.bots.find((b) => b.name === 'lw-dev')!.warnings[0], /unparseable/)
  } finally {
    w.cleanup()
  }
})

test('S13 AC9: an overriding key in a bot env, Orca\'s environment or the user settings env is warned about (names only)', async () => {
  const w = world()
  try {
    writeFileSync(`${w.bots}/tony/.claude/settings.local.json`, JSON.stringify({ env: { ANTHROPIC_API_KEY: FAKE_KEY } }))
    writeFileSync(`${w.home}/.claude/settings.json`, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'x' } }))
    const { state } = await run(deps(w, { hostEnvNames: ['PATH', 'ANTHROPIC_API_KEY'] }))
    assert.match(state.bots.find((b) => b.name === 'tony')!.warnings.join(), /ANTHROPIC_API_KEY in its settings env overrides the helper/)
    assert.ok(state.warnings.some((x) => /ANTHROPIC_API_KEY is set in Orca's environment/.test(x)))
    assert.ok(state.warnings.some((x) => /ANTHROPIC_AUTH_TOKEN is set in ~\/.claude\/settings.json env/.test(x)))
    assert.equal(JSON.stringify(state).includes('sk-ant-api03'), false)
  } finally {
    w.cleanup()
  }
})

// --- The helper test (src/billing-node.ts) -------------------------------------------------------

test('Owner decision: the helper test runs the exact helper argv on the configured item, unattended, failing closed; outcomes', async () => {
  const K = DEFAULT_KEYCHAIN
  const calls: { file: string; args: readonly string[]; timeoutMs: number }[] = []
  const runner = (code: number | null, stdout: string) => async (file: string, args: readonly string[], timeoutMs: number) => {
    calls.push({ file, args, timeoutMs })
    return { code, stdout }
  }
  const seen: string[] = []
  const ok = async (key: string) => (seen.push(key), 200)
  assert.deepEqual(await testHelperWith(runner(0, `${FAKE_KEY}\n`), ok, K), { result: 'passed', item: 'loomwright-studio-api-key/api-key', why: 'the helper printed a key the API accepted (HTTP 200)' })
  assert.equal(calls[0].file, '/usr/bin/security')
  assert.deepEqual(calls[0].args, ['find-generic-password', '-s', 'loomwright-studio-api-key', '-a', 'api-key', '-w'])
  assert.equal(`${calls[0].file} ${calls[0].args.join(' ')}`, HELPER_COMMAND) // the very command Claude Code runs
  assert.ok(calls[0].timeoutMs <= 5_000) // a hard limit of a few seconds
  assert.deepEqual(seen, [FAKE_KEY]) // trimmed, and only handed to the call
  // A timeout (an allow dialog nobody answers) FAILS, in the owner's words.
  const timedOut = await testHelperWith(runner(null, ''), ok, K)
  assert.equal(timedOut.result, 'failed')
  assert.ok(timedOut.why.endsWith(ALWAYS_ALLOW))
  const denied = await testHelperWith(runner(51, ''), ok, K)
  assert.ok(denied.result === 'failed' && denied.why.includes(ALWAYS_ALLOW))
  assert.match((await testHelperWith(runner(44, ''), ok, K)).why, /was not found/)
  assert.equal((await testHelperWith(runner(0, '\n'), ok, K)).result, 'failed')
  assert.equal((await testHelperWith(runner(0, `sk-ant-admin01-${'A'.repeat(40)}`), ok, K)).result, 'failed')
  assert.equal((await testHelperWith(runner(0, 'not a key'), ok, K)).result, 'failed')
  assert.equal(seen.length, 1) // no API call after any failure above
  assert.match((await testHelperWith(runner(0, `sk-ant-admin01-${'A'.repeat(40)}`), ok, K)).why, /admin key/)
  assert.equal(seen.length, 1)
  assert.deepEqual(await testHelperWith(runner(0, FAKE_KEY), async () => 401, K), { result: 'failed', item: 'loomwright-studio-api-key/api-key', why: 'the key was refused by the API (HTTP 401)' })
  assert.equal((await testHelperWith(runner(0, FAKE_KEY), async () => 403, K)).result, 'failed')
  // Fail closed: an odd status or an unreachable API FAILS, marked for a retry next round.
  assert.deepEqual(await testHelperWith(runner(0, FAKE_KEY), async () => 529, K), { result: 'failed', retry: true, item: 'loomwright-studio-api-key/api-key', why: 'the API check answered HTTP 529 (will retry next round)' })
  const offline = await testHelperWith(runner(0, FAKE_KEY), async () => {
    throw new Error(`fetch failed for ${FAKE_KEY}`)
  }, K)
  assert.deepEqual(offline, { result: 'failed', retry: true, item: 'loomwright-studio-api-key/api-key', why: 'the API could not be reached to check the key (will retry next round)' })
  // An sk-ant-usr key (the owner's kind) reaches the live check and passes on 200.
  const USR = `sk-ant-usr01-${'u'.repeat(93)}`
  const usrSeen: string[] = []
  assert.equal((await testHelperWith(runner(0, `${USR}\n`), async (key) => (usrSeen.push(key), 200), K)).result, 'passed')
  assert.deepEqual(usrSeen, [USR])
  // The Keychain check names the item and never asks for the password (no dialog).
  const kc: (readonly string[])[] = []
  assert.equal(await keyPresentWith(async (_f, args) => (kc.push(args), { code: 0, stdout: 'attributes' }), K), true)
  assert.deepEqual(kc[0], ['find-generic-password', '-s', 'loomwright-studio-api-key', '-a', 'api-key'])
  assert.equal(await keyPresentWith(async () => ({ code: 44, stdout: '' }), K), false)
  assert.deepEqual(helperArgs({ service: 's', account: 'a' }), ['find-generic-password', '-s', 's', '-a', 'a', '-w'])
})

test('Owner decision: the real runner kills a helper that hangs (an unanswered dialog) within the hard timeout', async () => {
  const started = Date.now()
  const r = await runWith({ PATH: '/usr/bin:/bin' })('/bin/sleep', ['30'], 300)
  assert.equal(r.code, null)
  assert.ok(Date.now() - started < 5_000)
})

test('Owner decision: a failed helper test is logged in billing-writes.jsonl once per distinct failure, even when nothing is written', async () => {
  const w = world()
  try {
    const d = deps(w, { testHelper: async () => ({ result: 'failed', why: `the helper did not finish in 5 s: ${ALWAYS_ALLOW}` }) })
    await run(d)
    d.at += RETEST_EVERY_MS
    await run(d)
    const events = readFileSync(`${w.store}/${BILLING_WRITES_FILE}`, 'utf8').split('\n').filter((l) => l.includes('"event":"helper-test"')).map((l) => JSON.parse(l) as { result: string; item: string })
    assert.equal(events.length, 1)
    assert.equal(events[0].result, 'failed')
    assert.equal(events[0].item, 'loomwright-studio-api-key/api-key')
    assert.ok(log(w).every((l) => l.action === 'marker')) // no bot switched
  } finally {
    w.cleanup()
  }
})

test('Owner decision: the Keychain item is a setting; changing it re-tests and rewrites the plugin\'s helper, never a foreign one', async () => {
  const w = world()
  try {
    const seen: string[] = []
    const d = deps(w, { keyPresent: async (k) => (seen.push(`${k.service}/${k.account}`), true) })
    await run(d)
    assert.equal(read(w, 'tony')?.apiKeyHelper, HELPER_COMMAND)
    writeFileSync(`${w.bots}/studio-dev/.claude/settings.local.json`, JSON.stringify({ apiKeyHelper: '/opt/my-helper.sh', env: { [MARKER_NAME]: 'bot' } }))
    d.at += 60_000
    await run(d, { billingKeychainService: 'other-service', billingKeychainAccount: 'me' })
    assert.equal(d.tests, 2) // the earlier test was of another item
    assert.equal(read(w, 'tony')?.apiKeyHelper, '/usr/bin/security find-generic-password -s other-service -a me -w')
    assert.equal(read(w, 'studio-dev')?.apiKeyHelper, '/opt/my-helper.sh')
    assert.deepEqual(seen, ['loomwright-studio-api-key/api-key', 'other-service/me'])
    // A name with shell characters is refused (Claude Code runs the helper in a shell).
    const bad = billingSettingsFrom({ billingKeychainService: 'x; rm -rf ~' })
    assert.equal(bad.settings.keychain.service, 'loomwright-studio-api-key')
    assert.equal(bad.problems.length, 1)
  } finally {
    w.cleanup()
  }
})

test('S13 AC5: the key never appears in the store, the log, the state, the panel or the worker log (grep sk-ant-)', async () => {
  const w = world()
  try {
    const realTest = (k: KeychainItem) => testHelperWith(async () => ({ code: 0, stdout: `${FAKE_KEY}\n` }), async () => 200, k)
    const failing = (k: KeychainItem) => testHelperWith(async () => ({ code: 0, stdout: `${FAKE_KEY}\n` }), async () => 401, k)
    const d = deps(w, { testHelper: realTest })
    const { worker } = await mounted(d, {})
    await run(d)
    d.at += RETEST_EVERY_MS
    await reconcileOnce({ ...d, testHelper: failing }, { ...settings(), test: parseBillingState(readFileSync(`${w.store}/${BILLING_STATE_FILE}`, 'utf8'))!.test, forceTest: false })
    const status = await worker.request('billing.status')
    const texts = [JSON.stringify(status), JSON.stringify(worker.logs)]
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = `${dir}/${name}`
        try {
          texts.push(readFileSync(p, 'utf8'))
        } catch {
          walk(p)
        }
      }
    }
    walk(w.store)
    walk(w.bots)
    assert.ok(texts.length > 5)
    for (const t of texts) assert.equal(t.includes('sk-ant-'), false)
    await worker.deactivate()
  } finally {
    w.cleanup()
  }
})

// --- In the worker -----------------------------------------------------------------------------

async function mounted(d: BillingDeps, raw: Record<string, unknown>) {
  let api: OrcaWorkerApi | null = null
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        api = orca
        registerBilling(orca, d)
      }
    },
    { host: mockHost({ settings: raw as never }) }
  )
  await new Promise((resolve) => setTimeout(resolve, 30))
  return { worker, orca: api! }
}

test('S13 AC6: no request triggers the write: billing.status is the only handler and it never reconciles', async () => {
  const w = world()
  try {
    let keyChecks = 0
    const d = deps(w, { keyPresent: async () => (keyChecks++, true) })
    const { worker } = await mounted(d, {})
    assert.equal(keyChecks, 1) // the start reconcile
    const lines = log(w).length
    assert.ok(lines > 0)
    for (let i = 0; i < 3; i++) {
      const status = await worker.request('billing.status')
      assert.equal(status.state?.bots.length, 3)
    }
    assert.equal(keyChecks, 1)
    assert.equal(log(w).length, lines)
    await worker.deactivate()
    // The only code paths into the writer: the worker's own start, settings and timer triggers.
    const src = readFileSync(`${process.cwd()}/src/billing-worker.ts`, 'utf8')
    const handlers = [...src.matchAll(/panels\.handle\('([^']+)'/g)].map((m) => m[1])
    assert.deepEqual(handlers, ['billing.status'])
    const callers = [...src.matchAll(/reconcile\('([^']+)'\)/g)].map((m) => m[1]).sort()
    assert.deepEqual(callers, ['settings changed', 'start', 'timer'])
    // No CLI, hook or other module reaches the writer.
    const grep = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const p = `${dir}/${name}`
        if (/\.(ts|tsx|js)$/.test(name)) return /from '[./]*billing-worker'|reconcileOnce\(|registerBilling\(/.test(readFileSync(p, 'utf8')) ? [p.slice(process.cwd().length + 1)] : []
        return name === 'node_modules' || name.startsWith('.') || /\.\w+$/.test(name) ? [] : grep(p)
      })
    const reach = [...grep(`${process.cwd()}/src`), ...grep(`${process.cwd()}/cli`), ...grep(`${process.cwd()}/hooks`)].filter((p) => !p.endsWith('.test.ts')).sort()
    assert.deepEqual(reach, ['src/billing-node.ts', 'src/billing-worker.ts', 'src/worker.ts'])
  } finally {
    w.cleanup()
  }
})

test('S13: a settings change reconciles (the owner\'s settings are a trigger)', async () => {
  const w = world()
  try {
    const d = deps(w)
    const { worker, orca } = await mounted(d, {})
    assert.equal(read(w, 'tony')?.apiKeyHelper, HELPER_COMMAND)
    await orca.settings.set('billingBotsOnSubscription', 'tony')
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(read(w, 'tony')?.apiKeyHelper, undefined)
    const status = await worker.request('billing.status')
    assert.deepEqual(status.settings.botsOnSubscription, ['tony'])
    assert.ok(status.writes.some((l) => l.bot === 'tony' && l.action === 'remove'))
    await worker.deactivate()
  } finally {
    w.cleanup()
  }
})

test('S13: orca plugin check never mounts the writer (it would reach the real bot homes)', () => {
  const src = readFileSync(`${process.cwd()}/src/worker.ts`, 'utf8')
  assert.match(src, /billing: isPluginHarness\(process\.env\) \? undefined : realBillingDeps\(\)/)
})

// --- The credit estimate (PR 2) ----------------------------------------------------------------

test('S13 AC7: the estimate per credit bot from its transcripts and subagents, only while on the key today; others not counted', async () => {
  const w = world()
  const projects = mkdtempSync(`${tmpdir()}/billing-projects-`)
  try {
    const d = deps(w, { projectsDir: projects, now: () => Date.parse('2026-12-02T10:00:00Z') })
    const slug = (bot: string) => `${projects}/${`${w.bots}/${bot}`.replace(/[^A-Za-z0-9]/g, '-')}`
    mkdirSync(`${slug('lw-dev')}/sess-1/subagents`, { recursive: true })
    writeFileSync(`${slug('lw-dev')}/sess-1.jsonl`, readFileSync(`${process.cwd()}/src/fixtures/billing/credit-transcript.jsonl`, 'utf8'))
    writeFileSync(`${slug('lw-dev')}/sess-1/subagents/agent-1.jsonl`, readFileSync(`${process.cwd()}/src/fixtures/billing/credit-subagent.jsonl`, 'utf8'))
    mkdirSync(slug('tony'), { recursive: true })
    writeFileSync(`${slug('tony')}/t.jsonl`, readFileSync(`${process.cwd()}/src/fixtures/billing/credit-transcript.jsonl`, 'utf8'))
    // Modified at 09:00 on the test's day (the files' real mtime depends on when the test runs).
    const at = Date.parse('2026-12-02T09:00:00Z') / 1000
    for (const f of [`${slug('lw-dev')}/sess-1.jsonl`, `${slug('lw-dev')}/sess-1/subagents/agent-1.jsonl`, `${slug('tony')}/t.jsonl`]) utimesSync(f, at, at)
    // lw-dev on the key from 04:00 (its set); tony never was.
    writeFileSync(`${w.store}/${BILLING_WRITES_FILE}`, `${JSON.stringify({ v: 1, at: '2026-12-02T04:00:00.000Z', bot: 'lw-dev', action: 'set', actions: ['set'], beforeSha256: null, afterSha256: 'x', reason: 'r', backup: null })}\n`)
    const budget = { ...(await import('./budget')).DEFAULT_BUDGET_SETTINGS, timezone: 'UTC' }
    const credit = estimateCredit(d, { bots: ['lw-dev', 'tony', 'studio-dev'], budget })!
    // msg_b $0.028 + msg_c $0.021 (transcript) + msg_e 1000×0.1 + 1000×0.5 = $0.0006 (subagent).
    assert.ok(Math.abs(credit.totalUsd - 0.0496) < 1e-9, String(credit.totalUsd))
    assert.deepEqual(Object.keys(credit.perBot), ['lw-dev'])
    assert.equal(credit.perBot['lw-dev'].files, 2)
    assert.equal(credit.perBot['lw-dev'].since, '2026-12-02T04:00:00.000Z')
    assert.equal(credit.date, '2026-12-02')
    // Moved back at 05:30, on again at 06:30: msg_c (06:00) no longer counts.
    writeFileSync(`${w.store}/${BILLING_WRITES_FILE}`, [
      { at: '2026-12-02T04:00:00.000Z', action: 'set' },
      { at: '2026-12-02T05:30:00.000Z', action: 'remove' },
      { at: '2026-12-02T06:30:00.000Z', action: 'set' }
    ].map((l) => JSON.stringify({ v: 1, bot: 'lw-dev', actions: [l.action], beforeSha256: null, afterSha256: 'x', reason: 'r', backup: null, ...l })).join('\n') + '\n')
    assert.ok(Math.abs(estimateCredit(d, { bots: ['lw-dev'], budget })!.totalUsd - 0.0286) < 1e-9)
    // The reconcile carries it into the state file for the hook and the panel.
    const { state } = await reconcileOnce(d, { ...settings(), test: null, forceTest: false, budget, automationHashes: automationHashes(['  Hourly   sweep ']) })
    assert.ok(state.credit && state.credit.totalUsd > 0)
    assert.equal(state.automationHashes.length, 1)
    assert.equal(state.automationHashes[0], sha256('Hourly sweep'))
    assert.equal(refreshCredit(d, budget)?.totalUsd, state.credit?.totalUsd)
  } finally {
    w.cleanup()
    rmSync(projects, { recursive: true, force: true })
  }
})

// --- The live check (callModelsWith) over a fake fetch: never the network, never a real key ------

test('Owner decision: the live check: GET /v1/models with the key as x-api-key; 200 passes, 401 fails, a timeout fails (retry); the key is in no output or log', async () => {
  const KEY = `sk-ant-usr01-${'k'.repeat(93)}`
  const K = DEFAULT_KEYCHAIN
  const helper = async () => ({ code: 0, stdout: `${KEY}\n` })
  const requests: { url: string; method: string; headers: Record<string, string> }[] = []
  const fakeFetch = (status: number) => async (url: string, init: { method: string; headers: Record<string, string> }) => (requests.push({ url, method: init.method, headers: init.headers }), { status })
  const passed = await testHelperWith(helper, callModelsWith(fakeFetch(200)), K)
  assert.equal(passed.result, 'passed')
  assert.equal(requests[0].url, AUTH_CHECK_URL)
  assert.ok(requests[0].url.startsWith('https://api.anthropic.com/v1/models'))
  assert.equal(requests[0].method, 'GET')
  assert.deepEqual(requests[0].headers, { 'x-api-key': KEY, 'anthropic-version': '2023-06-01' })
  const refused = await testHelperWith(helper, callModelsWith(fakeFetch(401)), K)
  assert.equal(refused.result, 'failed')
  assert.equal(refused.retry, undefined)
  assert.match(refused.why, /refused by the API/)
  // A fetch that never answers: the short timeout aborts it, and the test fails closed with a retry.
  const hanging = async (_url: string, init: { signal?: unknown }) =>
    new Promise<{ status: number }>((_resolve, reject) => {
      const signal = init.signal as { addEventListener(type: string, fn: () => void): void }
      signal.addEventListener('abort', () => reject(new Error(`aborted request with ${KEY}`)))
    })
  const started = Date.now()
  const timedOut = await testHelperWith(helper, callModelsWith(hanging, 50), K)
  assert.ok(Date.now() - started < 5_000)
  assert.equal(timedOut.result, 'failed')
  assert.equal(timedOut.retry, true)
  // The error the call throws never carries the key, even when fetch's own error does.
  let thrown = ''
  try {
    await callModelsWith(async () => {
      throw new Error(`fetch failed: ${KEY}`)
    })(KEY)
  } catch (error) {
    thrown = (error as Error).message
  }
  assert.ok(thrown.length > 0)
  assert.equal(thrown.includes('sk-ant'), false)
  for (const r of [passed, refused, timedOut]) assert.equal(JSON.stringify(r).includes('sk-ant'), false)

  // Through the worker: no state, log line or bot file holds the key, for pass, refuse and timeout.
  const w = world()
  try {
    const outputs: string[] = []
    for (const call of [callModelsWith(fakeFetch(200)), callModelsWith(fakeFetch(401)), callModelsWith(hanging, 50)]) {
      const d = deps(w, { testHelper: (k) => testHelperWith(helper, call, k) })
      const { state, writes } = await run(d, {}, true)
      outputs.push(JSON.stringify(state), JSON.stringify(writes))
    }
    for (const name of readdirSync(w.store)) if (name.endsWith('.json') || name.endsWith('.jsonl')) outputs.push(readFileSync(`${w.store}/${name}`, 'utf8'))
    for (const bot of ['lw-dev', 'tony', 'studio-dev']) outputs.push(readFileSync(`${w.bots}/${bot}/.claude/settings.local.json`, 'utf8'))
    assert.ok(outputs.some((t) => t.includes('"event":"helper-test"'))) // the logs were really read
    for (const text of outputs) assert.equal(text.includes(KEY) || text.includes('sk-ant-usr'), false)
  } finally {
    w.cleanup()
  }
})

test('Fail closed: an unreachable API fails the test (switched bots revert) and it is retried at the next reconcile, not after 15 min', async () => {
  const w = world()
  try {
    const d = deps(w)
    await run(d)
    assert.equal(read(w, 'lw-dev')?.apiKeyHelper, HELPER_COMMAND)
    // The API cannot be reached on a re-test: failed, every switched bot back on the subscription.
    d.result = 'failed'
    d.retry = true
    d.at += RETEST_EVERY_MS
    const { state } = await run(d)
    assert.equal(d.tests, 2)
    assert.equal(state.test?.retry, true)
    for (const bot of ['lw-dev', 'tony', 'studio-dev']) assert.equal(read(w, bot)?.apiKeyHelper, undefined)
    // The next reconcile (well inside RETEST_EVERY_MS) tests again; the API is back: switched again.
    d.result = 'passed'
    d.retry = false
    d.at += 60_000
    const back = await run(d)
    assert.equal(d.tests, 3)
    assert.equal(back.state.test?.retry, undefined)
    assert.equal(read(w, 'lw-dev')?.apiKeyHelper, HELPER_COMMAND)
    // A passed result stands: the next reconcile does not test.
    d.at += 60_000
    await run(d)
    assert.equal(d.tests, 3)
    // A refusal (no retry) also stands for RETEST_EVERY_MS.
    d.result = 'failed'
    d.at += RETEST_EVERY_MS
    await run(d)
    d.at += 60_000
    await run(d)
    assert.equal(d.tests, 4)
  } finally {
    w.cleanup()
  }
})
