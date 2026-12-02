// Billing source per bot, the pure rules (requirement S13, owner answers Q1-Q8): settings, each
// bot's effective source (safe by default), the settings merge, key shape and redaction, the log.
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import {
  billingSettingsFrom,
  DEFAULT_BILLING_SETTINGS,
  botOfCwd,
  botSource,
  currentHelper,
  HELPER_COMMAND,
  isApiKeyShape,
  lastSetAt,
  MARKER_NAME,
  parseBillingState,
  parseWrites,
  planSettings,
  redactKeys,
  writeLine,
  type HelperTest
} from './billing'

declare const process: { cwd(): string }

const LW_DEV = readFileSync(`${process.cwd()}/src/fixtures/billing/lw-dev-settings.local.json`, 'utf8')
const FAKE_KEY = `sk-ant-api03-${'A'.repeat(40)}`

test('S13: billing.ts imports nothing from Node or Orca (the hook and CLI can compile it)', () => {
  const src = readFileSync(`${process.cwd()}/src/billing.ts`, 'utf8')
  assert.equal(/^import /m.test(src), false)
})

test('S13: settings: defaults, the override list, bad values reported', () => {
  assert.deepEqual(billingSettingsFrom({}).settings, { botChat: 'api-key', botsOnSubscription: [], keychain: { service: 'loomwright-studio-api-key', account: 'api-key' } })
  const s = billingSettingsFrom({ billingBotChat: 'subscription', billingBotsOnSubscription: ' tony, sys-keeper ,tony,../x' })
  assert.deepEqual(s.settings, { botChat: 'subscription', botsOnSubscription: ['tony', 'sys-keeper'], keychain: { service: 'loomwright-studio-api-key', account: 'api-key' } })
  assert.equal(s.problems.length, 1)
  assert.equal(billingSettingsFrom({ billingBotChat: 'bogus' }).settings.botChat, 'api-key')
  assert.equal(billingSettingsFrom({ billingBotChat: 'bogus' }).problems.length, 1)
})

test('S13 + owner addition: a bot is on the key only with the item, not overridden, api-key chosen, and the helper test passed', () => {
  const settings = billingSettingsFrom({ billingBotsOnSubscription: 'tony' }).settings
  const passed: HelperTest = { at: '2026-12-02T10:00:00Z', result: 'passed', why: 'ok' }
  const failed: HelperTest = { ...passed, result: 'failed', why: 'refused' }
  const unsure: HelperTest = { ...passed, result: 'inconclusive', why: 'offline' }
  const src = (bot: string, keyPresent: boolean, test: HelperTest | null, switched = false, s = settings) => botSource(bot, { keyPresent, settings: s, test, switched })
  assert.deepEqual(src('lw-dev', false, passed), { source: 'subscription', label: 'subscription (no key)' })
  assert.deepEqual(src('tony', true, passed), { source: 'subscription', label: 'subscription (override)' })
  assert.deepEqual(src('lw-dev', true, passed, false, { ...DEFAULT_BILLING_SETTINGS, botChat: 'subscription' }), { source: 'subscription', label: 'subscription' })
  assert.deepEqual(src('lw-dev', true, null), { source: 'subscription', label: 'subscription (helper not tested yet)' })
  assert.deepEqual(src('lw-dev', true, passed), { source: 'api-key', label: 'api-key' })
  assert.deepEqual(src('lw-dev', true, failed, true), { source: 'subscription', label: 'subscription (helper test failed)' })
  // Inconclusive (the API could not be reached): never switches a bot, never moves one back.
  assert.equal(src('lw-dev', true, unsure, false).source, 'subscription')
  assert.equal(src('lw-dev', true, unsure, true).source, 'api-key')
})

test('S13 + Q1: the merge sets exactly the helper and the marker, keeping every other key (lw-dev fixture)', () => {
  const plan = planSettings(LW_DEV, 'api-key')
  assert.ok(plan.ok)
  if (!plan.ok) return
  assert.deepEqual(plan.changes, ['set', 'marker'])
  const next = JSON.parse(plan.next!) as Record<string, unknown>
  assert.deepEqual(next, {
    env: { OTEL_RESOURCE_ATTRIBUTES: 'service.name=fixture-bot,team=fixture', [MARKER_NAME]: 'bot' },
    apiKeyHelper: '/usr/bin/security find-generic-password -s loomwright-studio-api-key -a api-key -w'
  })
  // Applied again: nothing changes.
  const again = planSettings(plan.next!, 'api-key')
  assert.ok(again.ok && again.next === null && again.changes.length === 0)
  // Subscription: our helper removed, the marker stays, the rest unchanged.
  const back = planSettings(plan.next!, 'subscription')
  assert.ok(back.ok)
  if (!back.ok) return
  assert.deepEqual(back.changes, ['remove'])
  assert.deepEqual(JSON.parse(back.next!), { env: { OTEL_RESOURCE_ATTRIBUTES: 'service.name=fixture-bot,team=fixture', [MARKER_NAME]: 'bot' } })
})

test('S13 + Q1: no file: created with the marker (and the helper for a credit bot); subscription bots get the marker only', () => {
  const sub = planSettings(null, 'subscription')
  assert.ok(sub.ok && sub.changes.join() === 'marker' && JSON.parse(sub.next!).env[MARKER_NAME] === 'bot')
  const key = planSettings(null, 'api-key')
  assert.ok(key.ok && JSON.parse(key.next!).apiKeyHelper === HELPER_COMMAND)
})

test('S13: a different helper is never set over or removed, and is reported with keys redacted', () => {
  const text = JSON.stringify({ apiKeyHelper: `echo ${FAKE_KEY}`, env: { [MARKER_NAME]: 'bot' } })
  for (const want of ['api-key', 'subscription'] as const) {
    const plan = planSettings(text, want)
    assert.ok(plan.ok)
    if (!plan.ok) continue
    assert.equal(plan.next, null)
    assert.equal(plan.helper, 'foreign')
    assert.equal(plan.foreignHelper?.includes('sk-ant-api03'), false)
    assert.match(plan.foreignHelper ?? '', /sk-ant-\[redacted\]/)
  }
})

test('S13: unparseable JSON, a non-object top level or env is left untouched', () => {
  assert.equal(planSettings('{"env": {', 'api-key').ok, false)
  assert.equal(planSettings('[]', 'api-key').ok, false)
  assert.equal(planSettings('{"env": "x"}', 'api-key').ok, false)
})

test('S13: overriding env names and a conflicting marker are reported, values never read into the result', () => {
  const plan = planSettings(JSON.stringify({ env: { ANTHROPIC_API_KEY: FAKE_KEY, ANTHROPIC_AUTH_TOKEN: 'x', [MARKER_NAME]: 'worker' } }), 'api-key')
  assert.ok(plan.ok)
  if (!plan.ok) return
  assert.deepEqual(plan.overriddenBy, ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'])
  assert.equal(plan.markerConflict, true)
  assert.deepEqual(plan.changes, ['set']) // the marker's other value is left alone
})

test('S13: key shape: any sk-ant-<kind>[NN]- key passes (not only api03); an admin key, a short or empty one does not; redaction scrubs any sk-ant- token', () => {
  assert.equal(isApiKeyShape(FAKE_KEY), true)
  // The owner's real key kind (fake value, same shape: 106 chars, sk-ant-usr…), with and without a version.
  const usr = `sk-ant-usr01-${'Ab_9-'.repeat(18)}${'x'.repeat(3)}`
  assert.equal(usr.length, 106)
  assert.equal(isApiKeyShape(usr), true)
  assert.equal(isApiKeyShape(`sk-ant-usr-${'B'.repeat(95)}`), true)
  assert.equal(isApiKeyShape(`sk-ant-api04-${'C'.repeat(40)}`), true)
  // Refused: admin kinds (any version), not sk-ant-, bad charset, an over-long token, a bare kind.
  assert.equal(isApiKeyShape(`sk-ant-admin01-${'A'.repeat(40)}`), false)
  assert.equal(isApiKeyShape(`sk-ant-admin-${'A'.repeat(40)}`), false)
  assert.equal(isApiKeyShape(`sk-proj-${'A'.repeat(40)}`), false)
  assert.equal(isApiKeyShape(`sk-ant-${'A'.repeat(40)}`), false)
  assert.equal(isApiKeyShape(`sk-ant-usr01-${'A'.repeat(30)}!`), false)
  assert.equal(isApiKeyShape(`sk-ant-usr01-${'A'.repeat(30)} x`), false)
  assert.equal(isApiKeyShape(`sk-ant-usr01-${'A'.repeat(600)}`), false)
  assert.equal(redactKeys(`k=${usr}.`), 'k=sk-ant-[redacted].')
  assert.equal(isApiKeyShape('sk-ant-api03-short'), false)
  assert.equal(isApiKeyShape(''), false)
  assert.equal(isApiKeyShape(`${FAKE_KEY}\n`), false)
  assert.equal(redactKeys(`a ${FAKE_KEY} b sk-ant-admin01-xyz`), 'a sk-ant-[redacted] b sk-ant-[redacted]')
})

test('S13: the write log: one line per write, set beats marker, the last set per bot', () => {
  const a = writeLine({ at: '2026-12-02T01:00:00Z', bot: 'lw-dev', actions: ['set', 'marker'], beforeSha256: 'a', afterSha256: 'b', reason: 'r', backup: null })
  const b = writeLine({ at: '2026-12-02T02:00:00Z', bot: 'lw-dev', actions: ['remove'], beforeSha256: 'b', afterSha256: 'c', reason: `auto-revert ${FAKE_KEY}`, backup: null })
  const c = writeLine({ at: '2026-12-02T03:00:00Z', bot: 'tony', actions: ['marker'], beforeSha256: null, afterSha256: 'd', reason: 'r', backup: null })
  assert.equal(a.action, 'set')
  assert.equal(b.reason.includes('sk-ant-api03'), false)
  const parsed = parseWrites([a, b, c].map((l) => JSON.stringify(l)).join('\n') + '\n{torn')
  assert.equal(parsed.length, 3)
  assert.equal(lastSetAt(parsed, 'lw-dev'), Date.parse('2026-12-02T01:00:00Z'))
  assert.equal(lastSetAt(parsed, 'tony'), null)
})

test('S13 + Q7: the session folder decides: a cwd under ~/.orca/bots/<bot> is that bot', () => {
  assert.equal(botOfCwd('/Users/me/.orca/bots/lw-dev', '/Users/me'), 'lw-dev')
  assert.equal(botOfCwd('/Users/me/.orca/bots/lw-dev/reports', '/Users/me/'), 'lw-dev')
  assert.equal(botOfCwd('/Users/me/orca/workspaces/repo/x', '/Users/me'), null)
  assert.equal(botOfCwd('/Users/me/.orca/bots/', '/Users/me'), null)
  assert.equal(botOfCwd('/Users/me/.orca/bots-other/x', '/Users/me'), null)
  assert.equal(botOfCwd(null, '/Users/me'), null)
})

test('S13: currentHelper and the state file round-trip', () => {
  assert.equal(currentHelper(JSON.stringify({ apiKeyHelper: HELPER_COMMAND })), 'ours')
  assert.equal(currentHelper(JSON.stringify({ apiKeyHelper: 'x' })), 'foreign')
  assert.equal(currentHelper('{'), null)
  assert.equal(parseBillingState('nope'), null)
  const s = parseBillingState(JSON.stringify({ v: 1, writtenAt: 'x', keyPresent: true, test: null, bots: [{ name: 'a', source: 'api-key', label: 'api-key', helper: 'ours', warnings: [] }, { name: 1 }], warnings: [], reverts: [] }))
  assert.equal(s?.bots.length, 1)
})
