// The Work panel over a stand-in worker answering with the fixture view (src/fixtures/work.ts).
import { assert, mockHost, mount, test } from 'orca/testing'
import { claimsFrom, type Claim } from './claim'
import { BOTS, COMMENTS, LOG, NOW, PR_MERGE_LOG, PULLS, REPO } from './fixtures/work'
import { buildProjectWork, claimCandidates, parsePulls, sortWarnings } from './work'
import * as panel from './work-panel'
import type { WorkStatus } from './work-protocol'
import { budgetCache, budgetStatus } from './fixtures/budget-status'
import { billingStatus } from './fixtures/billing-status'

function status(bots = BOTS, log = LOG): WorkStatus {
  const pulls = parsePulls(JSON.stringify(PULLS))
  const claims = new Map<number, Claim[] | { error: string }>()
  for (const pr of claimCandidates(pulls, () => false)) claims.set(pr, claimsFrom(COMMENTS[pr] ?? []))
  const w = buildProjectWork({ repo: REPO, devBot: 'widgets-dev', bots, pulls, claims, log, now: NOW })
  return {
    projects: [w],
    warnings: sortWarnings(w.warnings),
    log: { file: '/data/local.loomwright-orca/handoff-log.jsonl', entries: log.length, skipped: 0, missing: false },
    refreshedAt: NOW,
    refreshSeconds: 60
  }
}

test('warnings first, then the project: bots, each PR with its claim, badges, round and reply', async () => {
  let forced = 0
  const h = mockHost({
    requests: {
      'budget.status': () => budgetStatus(budgetCache(0.8, 0.768)),
      'work.status': (input) => {
        if (input?.force) forced++
        return status()
      }
    }
  })
  const view = await mount(panel, { host: h })
  assert.deepEqual(view.summary().slice(0, 2), ['Heading "Who is working what"', 'Callout danger "3 need attention"'])
  const tree = JSON.stringify(view.tree())
  assert.ok(tree.indexOf('need attention') < tree.indexOf('Dev bot: widgets-dev'))
  assert.ok(view.find({ type: 'Callout', text: /acme\/widgets: #44 is loomwright:parked and nobody holds it/ }))
  assert.ok(view.find({ type: 'Callout', text: /#45 is at round 3 of 3/ }))
  assert.ok(view.find({ type: 'Callout', text: /#43: widgets-dev's lease ended 20m ago/ }))

  assert.ok(view.find({ text: 'Dev bot: widgets-dev' }))
  assert.ok(view.find({ text: 'Merge bot: pr-merge' }))
  assert.equal(view.findAll({ type: 'Badge', text: 'exists' }).length, 2)
  assert.ok(view.find({ type: 'Link', text: '#42' }))
  assert.ok(view.find({ text: 'pr-merge (orca-bot) · 48m left' }))
  assert.ok(view.find({ text: 'widgets-dev (orca-bot) · 25m left' }))
  assert.ok(view.find({ text: 'widgets-dev (orca-bot) · expired 20m ago' }))
  assert.equal(view.findAll({ type: 'Badge', text: 'handed to pr-merge' }).length, 2)
  assert.ok(view.find({ type: 'Badge', text: 'loomwright:parked' }))
  assert.ok(view.find({ type: 'Badge', text: 'draft' }))
  assert.ok(view.find({ text: /round 2 of 3 handed off 12m ago · last reply fix-needed: required check failed: ci \(failure\) 45m ago · waiting for pr-merge/ }))
  assert.ok(view.find({ type: 'Collapsible', text: /1 other open PR\(s\), no claim label/ }))
  assert.ok(view.find({ text: /Handoff log: 9 entries/ }))
  assert.ok(view.find({ text: /Read-only · refreshed/ }))

  // Read-only: the one button is Refresh.
  assert.equal(view.findAll({ type: 'Button' }).length, 1)
  await view.press({ text: 'Refresh' })
  assert.equal(forced, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('no pr-merge bot: the handed-off PRs lead the warnings and the merge bot is flagged', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'work.status': status([BOTS[0]]) } }) })
  assert.ok(view.find({ type: 'Callout', text: /^.*#42 is handed to pr-merge \(it holds the claim, 48m left\), but there is no pr-merge bot/ }))
  assert.ok(view.find({ type: 'Badge', text: 'not in bot list' }))
  await view.unmount()
})

test('nothing set up, no log yet, an unreadable bot list, and a worker error', async () => {
  const empty = await mount(panel, {
    host: mockHost({
      requests: {
        'work.status': {
          projects: [],
          warnings: [],
          botsError: 'orca CLI not found',
          log: { file: '/d/handoff-log.jsonl', entries: 0, skipped: 0, missing: true },
          refreshedAt: NOW,
          refreshSeconds: 60
        }
      }
    })
  })
  assert.ok(empty.find({ text: /No project is set up/ }))
  assert.ok(empty.find({ type: 'Callout', text: /orca bot list failed, so whether the bots exist is unknown: orca CLI not found/ }))
  assert.ok(empty.find({ text: /No handoff log yet/ }))
  await empty.unmount()
  const broken = await mount(panel, {
    host: mockHost({
      requests: {
        'work.status': () => {
          throw new Error('gh timed out')
        }
      }
    })
  })
  assert.ok(broken.find({ type: 'Callout', text: /Could not read who is working what: .*gh timed out/ }))
  await broken.unmount()
})

test("pr-merge's decision and a Loomwright parked pickup render on their PR rows", async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'work.status': status(BOTS, [...LOG, ...PR_MERGE_LOG]) } }) })
  assert.ok(view.find({ text: 'round 1 of 3 (no dev-bot handoff logged) · parked PR picked up by pr-merge (take) 20m ago · last decision pr-merge: wait: required check ci is pending 15m ago' }))
  assert.ok(view.find({ text: /^round 2 of 3 handed off 12m ago · last decision pr-merge: fix: required check failed: ci \(failure\) 5m ago · last reply fix-needed/ }))
  assert.equal(view.find({ text: /round 2 of 3.*waiting for pr-merge/ }), null)
  assert.ok(view.find({ text: /Handoff log: 12 entries/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('S13: the billing section: rows per bot under a collapsible, a revert alert, read-only', async () => {
  const h = mockHost({
    requests: {
      'budget.status': () => budgetStatus(budgetCache(0.8, 0.768)),
      'billing.status': () => ({ ...billingStatus({ reverts: [{ at: new Date(NOW - 60_000).toISOString(), bot: 'lw-dev', why: 'auto-revert: helper test failed (x)' }] }), refreshedAt: NOW }),
      'work.status': () => status()
    }
  })
  const view = await mount(panel, { host: h })
  assert.ok(view.find({ type: 'Callout', text: /Bot lw-dev moved back to the subscription/ }))
  assert.ok(view.find({ type: 'Collapsible', text: /Billing per bot: 1 of 2 on the API key/ }))
  assert.equal(view.findAll({ type: 'Button' }).length, 1)
})
