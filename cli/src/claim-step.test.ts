// claim-step: the claim operations bots run, the lease cap, and the parked label on take.
import { assert, test } from 'orca/testing'
import { CLAIM_LABEL, MAX_LEASE_MINUTES, PARKED_LABEL, parseMarker } from '../../src/claim'
import { fakeGitHub } from '../../src/fake-github'
import { formatLogEntry, parseLog, type LogEntry } from '../../src/handoff-log'
import { claimExitCode, claimStep, parseClaimArgs, receiverStep } from './claim-step-core'
import { formatReceiversMirror, type MirrorRead } from '../../src/receivers'
import { receiversMirrorRead } from './receiver-read'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

declare const process: { cwd(): string; execPath: string; env: Record<string, string | undefined> }

const REPO = 'acme/widgets'
const base = ['--repo', REPO, '--pr', '7']
const SINCE = '2026-11-28T11:00:00.000Z'
/** The owner has switched pr-merge on (docs/HANDOFF.md, "Receiver readiness"). */
const ACCEPTING = (): MirrorRead => ({ text: formatReceiversMirror([{ bot: 'pr-merge', since: SINCE }], Date.parse(SINCE)), file: '/s/handoff-receivers.json' })
const NOT_ACCEPTING = (): MirrorRead => ({ text: formatReceiversMirror([], Date.parse(SINCE)), file: '/s/handoff-receivers.json' })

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
  const options = { github: gh, now: () => gh.clock.now, receivers: ACCEPTING }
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
  const options = { github: gh, now: () => gh.clock.now, receivers: ACCEPTING }
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), options)
  await gh.addLabel(REPO, 7, PARKED_LABEL)
  const refused = await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), options)
  assert.equal(refused.ok, false)
  assert.ok(gh.labels(REPO, 7).includes(PARKED_LABEL))
})

test('handover dev bot → pr-merge, then back', async () => {
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now, receivers: ACCEPTING }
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
  const options = { github: gh, now: () => gh.clock.now, receivers: ACCEPTING }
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
  const options = { github: gh, now: () => gh.clock.now, log, receivers: ACCEPTING }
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
  const o2 = { github: hand, now: () => hand.clock.now, log, receivers: ACCEPTING }
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), o2)
  await claimStep(parseClaimArgs(['handover', ...base, '--to', 'pr-merge'], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), o2)
  await hand.addLabel(REPO, 7, PARKED_LABEL)
  await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }), o2) // refused: not logged
  const un = await claimStep(parseClaimArgs(['unpark', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), o2)
  assert.equal(un.ok, true)
  assert.deepEqual(entries.slice(1).map((e) => e.event === 'parked-pickup' && [e.holder, e.via]), [['pr-merge', 'unpark']])
})

// --- Receiver readiness (docs/HANDOFF.md, "Receiver readiness"; loomwright#1065) ----------------

test('parseClaimArgs receiver: --to only (no PR, no holder); a bad or missing name is bad input', () => {
  assert.deepEqual(parseClaimArgs(['receiver', '--to', 'pr-merge'], {}), {
    op: 'receiver', repo: '', pr: 0, holder: null, to: 'pr-merge', leaseMinutes: 30, store: null
  })
  assert.equal(parseClaimArgs(['receiver', '--to=pr-merge', '--store', '/s/storage.json'], {}).store, '/s/storage.json')
  assert.throws(() => parseClaimArgs(['receiver'], {}), /--to/)
  assert.throws(() => parseClaimArgs(['receiver', '--to', 'none'], {}), /--to/)
  assert.throws(() => parseClaimArgs(['receiver', '--to', 'a b'], {}), /--to/)
  assert.throws(() => parseClaimArgs(['receiver', '--to', 'pr-merge', '--repo', REPO], {}), /only --to/)
})

test('receiverStep answers from the mirror alone', () => {
  const args = parseClaimArgs(['receiver', '--to', 'pr-merge'], {})
  assert.deepEqual(receiverStep(args, ACCEPTING), {
    status: { v: 1, receiver: 'pr-merge', accepting: true, reason: 'pr-merge accepts PR handoffs (switched on by the owner)', since: SINCE },
    exit: 0
  })
  assert.equal(receiverStep(args, NOT_ACCEPTING).exit, 11)
  assert.equal(receiverStep(args, () => ({ text: null, why: 'no store' })).exit, 20)
})

test('handover to a receiver that is not accepting, or unknown, is refused before any GitHub call; the claim stays', async () => {
  for (const [receivers, exit] of [[NOT_ACCEPTING, 11], [() => ({ text: null, why: 'no receivers mirror' }) as MirrorRead, 20], [undefined, 20]] as const) {
    const gh = fakeGitHub()
    await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), { github: gh, now: () => gh.clock.now })
    gh.calls.length = 0
    const result = await claimStep(parseClaimArgs(['handover', ...base, '--to', 'pr-merge'], { LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }), {
      github: gh,
      now: () => gh.clock.now,
      ...(receivers ? { receivers } : {})
    })
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'not-accepting')
    assert.equal(result.receiverExit, exit)
    assert.equal((result.receiver as { accepting: boolean }).accepting, false)
    assert.equal(claimExitCode(result), exit)
    assert.deepEqual(gh.calls, [], 'no GitHub call at all')
    assert.deepEqual(gh.comments(REPO, 7).map((c) => parseMarker(c.body)?.holder), ['loomwright@ci'])
  }
})

test('handing a claim back to a dev bot is never checked', async () => {
  const gh = fakeGitHub()
  await claimStep(parseClaimArgs(['take', ...base], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), { github: gh, now: () => gh.clock.now })
  const back = await claimStep(parseClaimArgs(['handover', ...base, '--to', 'widgets-dev'], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), { github: gh, now: () => gh.clock.now, receivers: NOT_ACCEPTING })
  assert.equal(back.ok, true)
  assert.equal(claimExitCode(back), 0)
  assert.equal(claimExitCode({ ok: false, reason: 'held' }), 1)
})

test('receiversMirrorRead: beside --store, or why there is none; reads only', () => {
  const dir = mkdtempSync(`${tmpdir()}/receivers-read-`)
  try {
    const missing = receiversMirrorRead(`${dir}/storage.json`, {})
    assert.equal(missing.text, null)
    assert.match(missing.text === null ? missing.why : '', /no receivers mirror at .*handoff-receivers\.json/)
    writeFileSync(`${dir}/handoff-receivers.json`, 'x')
    assert.deepEqual(receiversMirrorRead(`${dir}/storage.json`, {}), { text: 'x', file: `${dir}/handoff-receivers.json` })
    const viaEnv = receiversMirrorRead(null, { LOOMWRIGHT_GUARD_STORE: `${dir}/storage.json` })
    assert.equal(viaEnv.text, 'x')
    assert.deepEqual(readdirSync(dir).sort(), ['handoff-receivers.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const CLI = `${process.cwd()}/cli/lib/cli/src/claim-step.js`

test('the compiled CLI: receiver exits 0 / 11 / 20 / 2, and a refused handover exits 11 / 20, with no gh call and nothing written', () => {
  const dir = mkdtempSync(`${tmpdir()}/receiver-cli-`)
  try {
    // A stand-in gh that records every call: there must be none.
    const calls = `${dir}/gh-calls`
    const gh = `${dir}/fake-gh`
    writeFileSync(gh, `#!/bin/sh\necho "$@" >> '${calls}'\necho '[]'\n`, { mode: 0o755 })
    const store = `${dir}/store`
    mkdirSync(store)
    writeFileSync(`${store}/storage.json`, '{}')
    const env = { ...process.env, LOOMWRIGHT_CLAIM_GH: gh, LOOMWRIGHT_GUARD_STORE: `${store}/storage.json`, LOOMWRIGHT_CLAIM_HOLDER: 'loomwright@ci' }
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' })
    const snapshot = () => readdirSync(store).sort().map((f) => `${f}:${readFileSync(`${store}/${f}`, 'utf8')}`)

    // No mirror: unknown.
    const unknown = run('receiver', '--to', 'pr-merge')
    assert.equal(unknown.status, 20, unknown.stderr)
    assert.equal(JSON.parse(unknown.stdout).accepting, false)
    const over20 = run('handover', ...base, '--to', 'pr-merge')
    assert.equal(over20.status, 20, over20.stderr)
    assert.equal(JSON.parse(over20.stdout).reason, 'not-accepting')

    writeFileSync(`${store}/handoff-receivers.json`, formatReceiversMirror([], Date.parse(SINCE)))
    const before = snapshot()
    const off = run('receiver', '--to', 'pr-merge')
    assert.equal(off.status, 11)
    assert.deepEqual(Object.keys(JSON.parse(off.stdout)), ['v', 'receiver', 'accepting', 'reason', 'since'])
    const over11 = run('handover', ...base, '--to', 'pr-merge')
    assert.equal(over11.status, 11)
    assert.deepEqual(JSON.parse(over11.stdout).receiver, JSON.parse(off.stdout))

    writeFileSync(`${store}/handoff-receivers.json`, formatReceiversMirror([{ bot: 'pr-merge', since: SINCE }], Date.parse(SINCE)))
    const on = run('receiver', '--to', 'pr-merge')
    assert.equal(on.status, 0, on.stderr)
    assert.deepEqual(JSON.parse(on.stdout), { v: 1, receiver: 'pr-merge', accepting: true, reason: 'pr-merge accepts PR handoffs (switched on by the owner)', since: SINCE })
    // --store beside another file.
    assert.equal(run('receiver', '--to', 'pr-merge', '--store', `${dir}/elsewhere/storage.json`).status, 20)

    const bad = run('receiver')
    assert.equal(bad.status, 2)
    assert.equal(bad.stdout, '')

    assert.equal(existsSync(calls), false, 'gh was never run')
    assert.deepEqual(snapshot().filter((f) => !f.startsWith('handoff-receivers.json')), before.filter((f) => !f.startsWith('handoff-receivers.json')))
    assert.deepEqual(readdirSync(store).sort(), ['handoff-receivers.json', 'storage.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
