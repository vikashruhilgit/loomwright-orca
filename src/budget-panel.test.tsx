// The daily usage budget's strip at the top of the Work panel (requirement S4, S8, S11, D11, D12),
// over a stand-in worker answering `budget.status` with the real decision on cache fixtures.
import { assert, mockHost, mount, test } from 'orca/testing'
import { BUDGET_NOW, budgetCache, budgetStatus } from './fixtures/budget-status'
import type { BudgetStatus } from './budget-protocol'
import * as panel from './work-panel'
import type { WorkStatus } from './work-protocol'

const EMPTY_WORK: WorkStatus = {
  projects: [],
  warnings: [],
  log: { file: '/d/handoff-log.jsonl', entries: 0, skipped: 0, missing: true },
  refreshedAt: BUDGET_NOW,
  refreshSeconds: 60
}

async function view(status: BudgetStatus, extra: Record<string, unknown> = {}) {
  const host = mockHost({ requests: { 'budget.status': () => status, 'work.status': EMPTY_WORK, ...extra } as never })
  const v = await mount(panel, { host })
  await v.settled()
  return { host, view: v }
}

test('S4 / D11: a fresh under-cap reading: today, both caps and which enforces, week, floor, budget day, reset and reading age, to one decimal', async () => {
  const { view: v } = await view(budgetStatus(budgetCache(0.8, 0.768)))
  assert.ok(
    v.find({
      text: 'Today 3.2% of weekly (cap 15% flat · adaptive 3.3%, flat enforces) · weekly 80% (floor 95%) · budget day 1 of 7, next starts 22:30 · week resets Sun 06 Dec 22:30 · read 6 min ago (Asia/Kolkata)'
    })
  )
  assert.ok(v.find({ text: /Recommended: the adaptive cap/ }))
  assert.ok(v.find({ text: 'Usage probe: 9 today, $0.06 notional.' }))
  assert.ok(v.find({ text: 'Credit cap: suggested $5.00/day (suggested, set your limit); not enforced until set.' }))
  assert.equal(v.findAll({ type: 'Callout' }).length, 0)
  await v.unmount()
})

test('S4: over the daily cap, the first warning says until when and that the owner\'s prompts still run; it comes before the Work warnings', async () => {
  const { view: v } = await view(budgetStatus(budgetCache(0.912, 0.76)))
  assert.match(v.summary()[1], /^Callout danger "Daily budget reached/)
  assert.ok(v.find({ type: 'Callout', text: 'Daily budget reached: new unattended work paused until 22:30 Asia/Kolkata (today 15.2% of weekly, cap 15%). Your own prompts still run.' }))
  await v.unmount()
})

test('S4: the weekly floor, stale, probe-error, disabled and no-cache states each show their line', async () => {
  const cases: [BudgetStatus, RegExp][] = [
    [budgetStatus(budgetCache(0.96, 0.93)), /^Weekly usage at 96%: new unattended work paused until the week resets \(Sun 06 Dec 22:30\)\.$/],
    [budgetStatus(budgetCache(0.8, 0.7, { lastGoodAt: '2026-11-30T15:43:00Z', ok: false, error: 'claude probe exited non-zero' })), /^no fresh usage reading \(last 47 min ago, probe error: claude probe exited non-zero\): the budget is not being enforced\.$/],
    [budgetStatus(budgetCache(0.8, 0.79, { ok: false, error: 'timed out after 90 s' })), /last probe failed \(timed out after 90 s\)/],
    [budgetStatus(null), /^no usage reading yet \(the plugin worker has not probed\): the budget is not being enforced\.$/]
  ]
  for (const [status, line] of cases) {
    const { view: v } = await view(status)
    assert.ok(v.find({ type: 'Callout', text: line }), String(line))
    await v.unmount()
  }
  const { view: off } = await view(budgetStatus(budgetCache(0.99, 0.5), {}, { enabled: false }))
  assert.ok(off.find({ text: 'Daily budget off.' }))
  assert.equal(off.findAll({ type: 'Callout' }).length, 0)
  await off.unmount()
})

test('D11: with the adaptive mode on, it enforces and the reason says so', async () => {
  const { view: v } = await view(budgetStatus(budgetCache(0.8, 0.76), {}, { capMode: 'adaptive' }))
  assert.ok(v.find({ type: 'Callout', text: /cap 3\.4% adaptive\)/ }))
  assert.ok(v.find({ text: /cap 15% flat · adaptive 3\.4%, adaptive enforces/ }))
  assert.equal(v.find({ text: /Recommended: the adaptive cap/ }), null)
  await v.unmount()
})

test('S3 / S8 / S11: setup notes: prompt gate not installed, bots without the marker, temporary automations with their removal command, queued plan lines', async () => {
  const status = budgetStatus(budgetCache(0.8, 0.768), {
    promptGateInstalled: false,
    botsWithoutMarker: ['lw-dev', 'tony'],
    temp: { dir: '/h/.local/share/usage-budget', dailyPercent: 15, baseline: null, probeRecent: true, imported: true },
    tempAutomations: [{ id: 'a1', name: "Hourly sweep: answer bots' questions", enabled: true, removal: 'orca automations edit a1 --precheck ""' }],
    plan: [{ at: '2026-11-30T16:00:00Z', runId: 'run-9', queued: ['i3', 'i4'], reason: 'budget: daily, resumes 2026-11-30T17:00:00.000Z' }]
  })
  const { view: v } = await view(status)
  assert.ok(v.find({ text: /^Budget prompt gate not installed/ }))
  assert.ok(v.find({ text: /^Budget does not gate bot lw-dev yet/ }))
  assert.ok(v.find({ text: /^Budget does not gate bot tony yet/ }))
  assert.ok(v.find({ text: 'Temporary usage-budget probe still scheduled (double probe cost).' }))
  assert.ok(v.find({ text: /^Temporary scripts still in use: Hourly sweep: answer bots' questions\. Remove: orca automations edit a1 --precheck ""$/ }))
  assert.ok(v.find({ text: 'Queued by run run-9: i3, i4 (budget: daily, resumes 2026-11-30T17:00:00.000Z)' }))
  await v.unmount()
})

test('S8: the import offer: Import asks the worker once with accept true; Not now asks nothing; no offer without the folder', async () => {
  const calls: unknown[] = []
  const offer = budgetStatus(budgetCache(0.8, 0.768), { temp: { dir: '/h/.local/share/usage-budget', dailyPercent: 20, baseline: 0.76, probeRecent: false, imported: false } })
  const { view: v } = await view(offer, { 'budget.import': (input: never) => (calls.push(input), { imported: true, dailyPercent: 20, seeded: true, why: '' }) })
  assert.ok(v.find({ text: "Import cap 20% and today's baseline 0.76 from the temporary scripts (/h/.local/share/usage-budget)?" }))
  await v.press({ text: 'Import' })
  assert.deepEqual(calls, [{ accept: true }])
  await v.unmount()
  const { view: no } = await view(offer, { 'budget.import': (input: never) => (calls.push(input), { imported: false, dailyPercent: null, seeded: false, why: 'declined' }) })
  await no.press({ text: 'Not now' })
  assert.equal(calls.length, 1)
  assert.equal(no.find({ text: /Import cap/ }), null)
  await no.unmount()
  const { view: none } = await view(budgetStatus(budgetCache(0.8, 0.768)))
  assert.equal(none.find({ text: /Import cap/ }), null)
  await none.unmount()
})

test('S4: the strip is read-only: it writes no storage and no settings; the only buttons are Refresh (and the import offer\'s)', async () => {
  const { host, view: v } = await view(budgetStatus(budgetCache(0.912, 0.76)))
  await v.press({ text: 'Refresh' })
  assert.deepEqual(v.findAll({ type: 'Button' }).map((b) => JSON.stringify(b)).length, 1)
  const writes = host.calls.map((c) => c.method).filter((m) => /^(storage|settings|secrets)\.(set|delete)/.test(m))
  assert.deepEqual(writes, [])
  assert.deepEqual(v.errors, [])
  await v.unmount()
})
