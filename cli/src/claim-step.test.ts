// claim-step: the claim operations bots run, the lease cap, and the parked label on take.
import { assert, test } from 'orca/testing'
import { CLAIM_LABEL, MAX_LEASE_MINUTES, PARKED_LABEL, parseMarker } from '../../src/claim'
import { fakeGitHub } from '../../src/fake-github'
import { formatLogEntry, parseLog, type LogEntry } from '../../src/handoff-log'
import { claimStep, parseClaimArgs } from './claim-step-core'

const REPO = 'acme/widgets'
const base = ['--repo', REPO, '--pr', '7']

test('parseClaimArgs: ops, holder from env, the 120-minute lease cap', () => {
  assert.deepEqual(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), {
    op: 'take', repo: REPO, pr: 7, holder: 'pr-merge', to: null, leaseMinutes: 30, store: null
  })
  assert.equal(parseClaimArgs(['take', ...base, '--store', '/tmp/s/storage.json'], { LOOMWRIGHT_CLAIM_HOLDER: 'a' }).store, '/tmp/s/storage.json')
  assert.equal(parseClaimArgs(['check', ...base], {}).holder, null)
  assert.equal(parseClaimArgs(['take', ...base, '--lease-minutes', String(MAX_LEASE_MINUTES)], { LOOMWRIGHT_CLAIM_HOLDER: 'a' }).leaseMinutes, 120)
  assert.throws(() => parseClaimArgs(['take', ...base, '--lease-minutes', '121'], { LOOMWRIGHT_CLAIM_HOLDER: 'a' }), /1-120/)
  assert.throws(() => parseClaimArgs(['take', ...base], {}), /holder is needed/)
  assert.throws(() => parseClaimArgs(['handover', ...base, '--holder', 'dev'], {}), /--to/)
  assert.throws(() => parseClaimArgs(['steal', ...base], {}), /first argument/)
})

test('take removes the parked label; release and check report', async () => {
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now }
  await gh.addLabel(REPO, 7, PARKED_LABEL)
  const took = await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(took.ok, true)
  assert.equal(took.unparked, true)
  assert.deepEqual(gh.labels(REPO, 7), [CLAIM_LABEL])
  const checked = await claimStep(parseClaimArgs(['check', ...base], {}), options)
  assert.equal(checked.status, 'held')
  const released = await claimStep(parseClaimArgs(['release', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(released.released, true)
  assert.deepEqual(gh.labels(REPO, 7), [])
})

test('a refused take leaves the parked label for the holder-to-be', async () => {
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now }
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), options)
  await gh.addLabel(REPO, 7, PARKED_LABEL)
  const refused = await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(refused.ok, false)
  assert.ok(gh.labels(REPO, 7).includes(PARKED_LABEL))
})

test('handover dev bot → pr-merge, then back', async () => {
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now }
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }), options)
  const over = await claimStep(parseClaimArgs(['handover', ...base, '--to', 'pr-merge', '--lease-minutes', '60'], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }), options)
  assert.equal(over.ok, true)
  assert.deepEqual(gh.comments(REPO, 7).map((c) => parseMarker(c.body)?.holder), ['pr-merge'])
  const back = await claimStep(parseClaimArgs(['handover', ...base, '--to', 'widgets-dev'], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(back.ok, true)
  assert.deepEqual(gh.comments(REPO, 7).map((c) => parseMarker(c.body)?.holder), ['widgets-dev'])
})

test('unpark: the holder removes the parked label after a handover; anyone else is refused', async () => {
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now }
  // Loomwright's drain holds it, hands it to pr-merge, then labels it.
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), options)
  await claimStep(parseClaimArgs(['handover', ...base, '--to', 'pr-merge'], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), options)
  await gh.addLabel(REPO, 7, PARKED_LABEL)

  const other = await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }), options)
  assert.equal(other.ok, false)
  assert.equal(other.reason, 'held')
  assert.ok(gh.labels(REPO, 7).includes(PARKED_LABEL))

  const mine = await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(mine.ok, true)
  assert.deepEqual(gh.labels(REPO, 7), [CLAIM_LABEL])

  // Fallback path: Loomwright released and labelled; nobody holds it, so unpark refuses (take it).
  const free = fakeGitHub()
  await free.addLabel(REPO, 7, PARKED_LABEL)
  const none = await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), { github: free, now: () => free.clock.now })
  assert.equal(none.reason, 'not-held')
  assert.deepEqual(free.labels(REPO, 7), [PARKED_LABEL])
})

test('parked pickups go to the handoff log: a take that removed the label, and unpark; nothing else', async () => {
  const entries: LogEntry[] = []
  const log = (e: LogEntry) => {
    entries.push(e)
    return { written: true as const, file: '/store/handoff-log.jsonl' }
  }
  // Fallback path: Loomwright released and labelled; pr-merge takes it.
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now, log }
  await gh.addLabel(REPO, 7, PARKED_LABEL)
  const took = await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(took.wasParked, true)
  assert.deepEqual(took.log, { written: true, file: '/store/handoff-log.jsonl' })
  assert.deepEqual(entries, [{ v: 1, at: '2026-11-28T12:00:00.000Z', event: 'parked-pickup', repo: REPO, pr: 7, holder: 'pr-merge', via: 'take' }])
  assert.equal(parseLog(`${formatLogEntry(entries[0])}\n`).entries.length, 1)
  // A renewing take, a take on an unparked PR, a refused take, release and check: no line.
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  const plain = await claimStep(parseClaimArgs(['take', '--repo', REPO, '--pr', '8'], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(plain.wasParked, false)
  assert.equal(plain.log, undefined)
  await gh.addLabel(REPO, 7, PARKED_LABEL)
  const refused = await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }), options)
  assert.equal(refused.ok, false)
  await claimStep(parseClaimArgs(['check', ...base], {}), options)
  await claimStep(parseClaimArgs(['release', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(entries.length, 1)

  // Main path: Loomwright handed it to pr-merge and labelled it; pr-merge unparks.
  const hand = fakeGitHub()
  const o2 = { github: hand, now: () => hand.clock.now, log }
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), o2)
  await claimStep(parseClaimArgs(['handover', ...base, '--to', 'pr-merge'], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), o2)
  await hand.addLabel(REPO, 7, PARKED_LABEL)
  await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }), o2) // refused: not logged
  const un = await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), o2)
  assert.equal(un.ok, true)
  assert.deepEqual(entries.slice(1).map((e) => e.event === 'parked-pickup' && [e.holder, e.via]), [['pr-merge', 'unpark']])
})
