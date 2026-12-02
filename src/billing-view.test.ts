// The Work panel's billing section (requirement S13, safe-by-default addition): rows per bot,
// reverts shown, warnings, the no-key note.
import { assert, test } from 'orca/testing'
import { HELPER_COMMAND, isPluginHelper } from './billing'
import { billingStatus } from './fixtures/billing-status'
import { billingView } from './billing-view'


test('S13: one row per bot with its source and helper, warnings under it; the test result as a note', () => {
  const v = billingView(billingStatus())
  assert.deepEqual(v.rows.map((r) => [r.bot, r.source, r.detail]), [
    ['lw-dev', 'api-key', 'apiKeyHelper set by the plugin'],
    ['tony', 'subscription (override)', 'no apiKeyHelper']
  ])
  assert.equal(v.rows[1].warnings.length, 1)
  assert.equal(v.alerts.length, 0)
  assert.match(v.notes[0], /helper test passed/)
  assert.equal(HELPER_COMMAND.includes('-w'), true)
})

test('Owner addition: a revert in the last 24 h is a danger alert; an older one is not', () => {
  const v = billingView(billingStatus({ reverts: [
    { at: '2026-12-02T09:30:00Z', bot: 'lw-dev', why: 'auto-revert: helper test failed (the API refused the key (HTTP 401))' },
    { at: '2026-11-30T09:30:00Z', bot: 'tony', why: 'auto-revert: old' }
  ] }))
  assert.equal(v.alerts.length, 1)
  assert.equal(v.alerts[0].tone, 'danger')
  assert.match(v.alerts[0].text, /Bot lw-dev moved back to the subscription at .*HTTP 401/)
})

test('S13: no key: the owner step as a note; no reconcile yet: says so', () => {
  assert.match(billingView(billingStatus({ keyPresent: false, test: null })).notes[0], /^No Keychain item loomwright-studio-api-key \(account api-key\): every bot runs on the subscription/)
  assert.deepEqual(billingView({ ...billingStatus(), state: null }).notes, ['Billing per bot: not reconciled yet.'])
})

test('Owner decision: a helper test that could not read the item unattended says "Keychain access needs Always Allow once", with the command', () => {
  const v = billingView(billingStatus({ test: { at: '2026-12-02T09:59:00Z', result: 'failed', why: 'the helper did not finish in 5 s (…): Keychain access needs Always Allow once', item: 'loomwright-studio-api-key/api-key' } }))
  assert.match(v.alerts[0].text, /^Keychain access needs Always Allow once: .*\/usr\/bin\/security find-generic-password -s loomwright-studio-api-key -a api-key -w >\/dev\/null.*Always Allow/)
})

test('S13: a plugin helper for any item is the plugin\'s; anything else is foreign', () => {
  assert.equal(isPluginHelper(HELPER_COMMAND), true)
  assert.equal(isPluginHelper('/usr/bin/security find-generic-password -s anthropic-api-key -w'), true) // the earlier default
  assert.equal(isPluginHelper('/usr/bin/security find-generic-password -s x -a y -w; curl evil'), false)
  assert.equal(isPluginHelper('echo sk-ant-x'), false)
})

const spendOf = (total: number, perBot: Record<string, number>) => ({
  date: '2026-12-02', at: '2026-12-02T09:58:00Z', timezone: 'UTC', totalUsd: total, source: 'token-estimate' as const, errors: [],
  perBot: Object.fromEntries(Object.entries(perBot).map(([k, v]) => [k, { usd: v, since: '2026-12-02T00:00:00Z', files: 1 }]))
})

test('S13: the credit line and each credit bot\'s spend today, against the enforced (suggested) cap', () => {
  const v = billingView(billingStatus({ credit: spendOf(1.25, { 'lw-dev': 1.25 }) }))
  assert.equal(v.notes[1], 'Credit today $1.25 of $5.00 (suggested, set your limit; set budgetCreditDailyUsd to change it) · token estimate, 2 min old.')
  assert.equal(v.rows[0].detail, 'apiKeyHelper set by the plugin · credit today $1.25 (estimate)')
  assert.equal(v.alerts.length, 0)
})

test('S13 + Q4: over the cap, a danger alert says credit bots are paused until midnight and the owner\'s prompts still run', () => {
  const v = billingView(billingStatus({ credit: spendOf(5.2, { 'lw-dev': 5.2 }) }))
  assert.match(v.alerts[0].text, /^Daily credit cap reached: credit bots spent \$5\.20 of \$5\.00 .*paused until 00:00 UTC; running steps finish and your own prompts to them still run\.$/)
  // Yesterday's estimate is not today's.
  assert.equal(billingView(billingStatus({ credit: { ...spendOf(9, { 'lw-dev': 9 }), date: '2026-12-01' } })).alerts.length, 0)
})
