// handoff-step against a fake gh, the in-memory GitHub and a fake Orca send: readiness refusals,
// the claim moving to pr-merge with no gap, the claim coming back when the send fails, and the
// round counting.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'
import { claimCommentBody, claimsFrom, isoSeconds, parseMarker, winner, type GitHubClient } from '../../src/claim'
import { fakeGitHub, type FakeGitHub } from '../../src/fake-github'
import type { GhRunner } from '../../src/gh'
import { parseHandoff } from '../../src/handoff'
import { handoffStep, isWorkerRefusal, MAX_ROUND, notReady, orcaSender, parseHandoffArgs, type HandoffArgs, type SendOutcome, type SendRequest } from './handoff-step-core'
import { parsePrView } from '../../src/merge'
import { formatLogEntry, parseLog, type LogEntry } from '../../src/handoff-log'
import { fileLogWriter, logTargetOf, storeLogFile } from './log-writer'
import { formatReceiversMirror, type MirrorRead } from '../../src/receivers'

const REPO = 'acme/widgets'
const SHA = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const GREEN = [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }]

function view(over: Record<string, unknown> = {}) {
  return {
    number: 7,
    url: `https://github.com/${REPO}/pull/7`,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    statusCheckRollup: GREEN,
    headRefOid: SHA,
    headRefName: 'feat',
    baseRefName: 'main',
    ...over
  }
}

/** Wraps the fake so every write is followed by a read of who holds the PR: the handoff must
 *  never leave a moment with no holder. */
function watched(gh: FakeGitHub): GitHubClient & { holders: (string | null)[] } {
  const holders: (string | null)[] = []
  const after = () => holders.push(winner(claimsFrom(gh.comments(REPO, 7)), gh.clock.now)?.holder ?? null)
  return {
    holders,
    listComments: (r, p) => gh.listComments(r, p),
    createComment: async (r, p, b) => {
      const c = await gh.createComment(r, p, b)
      after()
      return c
    },
    updateComment: async (r, id, b) => {
      await gh.updateComment(r, id, b)
      after()
    },
    deleteComment: async (r, id) => {
      await gh.deleteComment(r, id)
      after()
    },
    addLabel: (r, p, l) => gh.addLabel(r, p, l),
    removeLabel: (r, p, l) => gh.removeLabel(r, p, l)
  }
}

const ACCEPTING = (): MirrorRead => ({ text: formatReceiversMirror([{ bot: 'pr-merge', since: '2026-11-28T11:00:00.000Z' }], 0), file: '/s/handoff-receivers.json' })

function setup(over: { view?: Record<string, unknown>; headAfter?: string; send?: (r: SendRequest) => Promise<SendOutcome>; receivers?: (() => MirrorRead) | null } = {}) {
  const gh = fakeGitHub()
  const github = watched(gh)
  const sent: SendRequest[] = []
  const run: GhRunner = async (args) => {
    if (args[0] === 'pr' && args[1] === 'view') {
      const fields = args[args.indexOf('--json') + 1]
      if (fields === 'headRefOid') return JSON.stringify({ headRefOid: over.headAfter ?? SHA })
      return JSON.stringify(view(over.view))
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  const send = async (r: SendRequest) => {
    sent.push(r)
    return over.send ? over.send(r) : { ok: true, detail: 'sent to bot:pr-merge' }
  }
  const receivers = over.receivers === null ? undefined : (over.receivers ?? ACCEPTING)
  const deps = { run, github, send, now: () => gh.clock.now, ...(receivers ? { receivers } : {}) }
  const claim = (holder: string) => gh.seed(REPO, 7, claimCommentBody({ holder, kind: 'orca-bot', leaseUntil: isoSeconds(gh.clock.now + 30 * 60_000) }))
  const args = (a: Partial<HandoffArgs> = {}): HandoffArgs => ({
    repo: REPO, pr: 7, project: 'widgets', devBot: 'widgets-dev', round: 1, to: 'pr-merge', leaseMinutes: 60, allowNoChecks: false, ...a
  })
  const markers = () => gh.comments(REPO, 7).map((c) => parseMarker(c.body)?.holder)
  return { gh, github, sent, deps, claim, args, markers }
}

test('parseHandoffArgs: dev bot from env, must match it, round and lease bounds', () => {
  const base = ['--repo', REPO, '--pr', '7', '--project', 'widgets']
  const a = parseHandoffArgs(base, { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' })
  assert.equal(a.devBot, 'widgets-dev')
  assert.equal(a.to, 'pr-merge')
  assert.equal(a.round, 1)
  assert.equal(a.leaseMinutes, 60)
  assert.equal(parseHandoffArgs([...base, '--dev-bot', 'widgets-dev', '--round', '2'], {}).round, 2)
  assert.throws(() => parseHandoffArgs([...base, '--dev-bot', 'widgets-dev'], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }), /must be the same bot/)
  assert.throws(() => parseHandoffArgs(base, {}), /--dev-bot/)
  assert.throws(() => parseHandoffArgs([...base, '--dev-bot', 'pr-merge'], {}), /another bot/)
  assert.throws(() => parseHandoffArgs([...base, '--dev-bot', 'none'], {}), /not "none"/)
  assert.throws(() => parseHandoffArgs([...base, '--dev-bot', 'x', '--round', '0'], {}), /round/)
  assert.throws(() => parseHandoffArgs([...base, '--dev-bot', 'x', '--lease-minutes', '121'], {}), /1-120/)
  assert.throws(() => parseHandoffArgs(['--repo', REPO, '--pr', '7', '--dev-bot', 'x'], {}), /--project/)
})

test('ready: hands the claim to pr-merge with no gap, then sends the handoff body', async () => {
  const { github, sent, deps, claim, args, markers } = setup()
  claim('widgets-dev')
  const result = await handoffStep(args(), deps)
  assert.equal(result.ok, true)
  assert.equal(result.holder, 'pr-merge')
  assert.deepEqual(markers(), ['pr-merge'])
  // post pr-merge's (dev still holds, older), delete dev's (pr-merge holds): never nobody.
  assert.deepEqual(github.holders, ['widgets-dev', 'pr-merge'])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, 'pr-merge')
  assert.equal(sent[0].subject, `handoff ${REPO}#7`)
  assert.equal(sent[0].type, 'handoff')
  assert.equal(result.sentAs, 'handoff')
  assert.deepEqual(parseHandoff(sent[0].body), { repo: REPO, pr: 7, project: 'widgets', devBot: 'widgets-dev', head: SHA, round: 1 })
})

test('send fails (no such bot): the claim comes back to the dev bot, never unclaimed', async () => {
  const { github, sent, deps, claim, args, markers } = setup({
    send: async () => {
      throw new Error('orca orchestration send failed: error: runtime_error: There is no bot named pr-merge on this computer')
    }
  })
  claim('widgets-dev')
  const result = await handoffStep(args(), deps)
  assert.equal(result.ok, false)
  assert.equal(result.refused, 'send-failed')
  assert.equal(result.restored, true)
  assert.equal(result.holder, 'widgets-dev')
  assert.match(result.reason, /There is no bot named pr-merge/)
  assert.match(result.reason, /back with widgets-dev/)
  assert.deepEqual(markers(), ['widgets-dev'])
  assert.equal(sent.length, 1)
  assert.ok(github.holders.length >= 4)
  assert.ok(github.holders.every((h) => h !== null), `a moment with no holder: ${JSON.stringify(github.holders)}`)
})

test('send refused with ok: false is a failure too', async () => {
  const { deps, claim, args, markers } = setup({ send: async () => ({ ok: false, detail: 'bot is paused' }) })
  claim('widgets-dev')
  const result = await handoffStep(args(), deps)
  assert.equal(result.refused, 'send-failed')
  assert.deepEqual(markers(), ['widgets-dev'])
})

test('not ready: refused before any write, naming why', async () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] }, /checks failed: ci \(failure\)/],
    [{ statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: null }] }, /checks still running: ci/],
    [{ statusCheckRollup: [] }, /reports no checks/],
    [{ isDraft: true }, /draft/],
    [{ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, /merge conflict with main/],
    [{ state: 'MERGED' }, /PR is merged/]
  ]
  for (const [over, why] of cases) {
    const { gh, sent, deps, claim, args, markers } = setup({ view: over })
    claim('widgets-dev')
    const before = gh.calls.length
    const result = await handoffStep(args(), deps)
    assert.equal(result.refused, 'not-ready')
    assert.match(result.reason, why)
    assert.equal(result.holder, 'widgets-dev')
    assert.deepEqual(markers(), ['widgets-dev'])
    assert.deepEqual(gh.calls.slice(before).filter((c) => !c.startsWith('list')), [])
    assert.equal(sent.length, 0)
  }
})

test('--allow-no-checks hands off a PR that reports no checks', async () => {
  const { deps, claim, args } = setup({ view: { statusCheckRollup: [] } })
  claim('widgets-dev')
  assert.equal((await handoffStep(args({ allowNoChecks: true }), deps)).ok, true)
})

test('claim not the dev bot\'s: refused, nothing sent', async () => {
  const free = setup()
  const a = await handoffStep(free.args(), free.deps)
  assert.equal(a.refused, 'claim')
  assert.match(a.reason, /not-held.*take it first/)
  assert.equal(free.sent.length, 0)

  const merged = setup()
  merged.claim('pr-merge')
  const b = await handoffStep(merged.args(), merged.deps)
  assert.equal(b.refused, 'claim')
  assert.match(b.reason, /already handed over/)
  assert.deepEqual(merged.markers(), ['pr-merge'])

  const other = setup()
  other.claim('loomwright@ci')
  const c = await handoffStep(other.args(), other.deps)
  assert.match(c.reason, /loomwright@ci holds it.*tell the owner/)
  assert.deepEqual(other.markers(), ['loomwright@ci'])
})

test('head moved during the handover: the claim comes back, nothing sent', async () => {
  const { sent, deps, claim, args, markers } = setup({ headAfter: OTHER })
  claim('widgets-dev')
  const result = await handoffStep(args(), deps)
  assert.equal(result.refused, 'head-moved')
  assert.equal(result.restored, true)
  assert.deepEqual(markers(), ['widgets-dev'])
  assert.equal(sent.length, 0)
})

test('round counting: the round goes into the body; past the last round the owner decides', async () => {
  const two = setup()
  two.claim('widgets-dev')
  const r2 = await handoffStep(two.args({ round: 2 }), two.deps)
  assert.equal(r2.ok, true)
  assert.equal(parseHandoff(two.sent[0].body).round, 2)

  const last = setup()
  last.claim('widgets-dev')
  assert.equal((await handoffStep(last.args({ round: MAX_ROUND }), last.deps)).ok, true)

  const past = setup()
  past.claim('widgets-dev')
  const r4 = await handoffStep(past.args({ round: MAX_ROUND + 1 }), past.deps)
  assert.equal(r4.refused, 'not-ready')
  assert.match(r4.reason, /owner decides/)
  assert.deepEqual(past.markers(), ['widgets-dev'])
  assert.equal(past.sent.length, 0)
})

test('notReady ignores neutral and skipped checks', () => {
  const pr = parsePrView(view({ statusCheckRollup: [...GREEN, { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SKIPPED' }] }), 0)
  assert.equal(notReady(pr, false), null)
})

test('orcaSender: the exact orca command, and its JSON answer', async () => {
  const calls: string[][] = []
  const ok = orcaSender(async (a) => {
    calls.push(a)
    return JSON.stringify({ ok: true, result: {} })
  })
  assert.deepEqual(await ok({ to: 'pr-merge', subject: 's', body: 'b', type: 'handoff' }), { ok: true, detail: 'sent to bot:pr-merge as --type handoff' })
  assert.deepEqual(calls[0], ['orchestration', 'send', '--to', 'bot:pr-merge', '--type', 'handoff', '--subject', 's', '--body', 'b', '--json'])
  await ok({ to: 'pr-merge', subject: 's', body: 'b', type: 'status' })
  assert.deepEqual(calls[1].slice(4, 6), ['--type', 'status'])
  const no = orcaSender(async () => JSON.stringify({ ok: false, error: { message: 'There is no bot named pr-merge' } }))
  assert.deepEqual(await no({ to: 'pr-merge', subject: 's', body: 'b', type: 'handoff' }), { ok: false, detail: 'There is no bot named pr-merge' })
})

/** What src/orca-cli.ts throws when orca exits non-zero: stderr in the message, the exit status. */
function orcaFailure(stderr: string, exitCode: number | null = 1): Error {
  return Object.assign(new Error(`orca orchestration send failed: ${stderr}`), { exitCode })
}
const WORKER_STDERR =
  'error: runtime_error: Giving the job away is the call of the bot that started you, so report to it, or send --type question or --type status.'

test('isWorkerRefusal: the worker message on a failed exit, case and line wraps aside; nothing else', () => {
  assert.equal(isWorkerRefusal(WORKER_STDERR, 1), true)
  assert.equal(isWorkerRefusal(WORKER_STDERR.toUpperCase().replace(/ /g, '\n  '), 1), true)
  // A reworded lead still counts when it names the starting bot and offers --type status.
  assert.equal(isWorkerRefusal('Only the bot that started you may hand work on; send --type status instead', 1), true)
  assert.equal(isWorkerRefusal(WORKER_STDERR, 0), false)
  assert.equal(isWorkerRefusal('There is no bot named pr-merge on this computer', 1), false)
  assert.equal(isWorkerRefusal('send --type question or --type status', 1), false)
})

test('orcaSender: the worker refusal comes back as workerRefused; any other failure throws', async () => {
  const worker = orcaSender(async () => {
    throw orcaFailure(WORKER_STDERR)
  })
  const refused = await worker({ to: 'pr-merge', subject: 's', body: 'b', type: 'handoff' })
  assert.equal(refused.ok, false)
  assert.equal(refused.workerRefused, true)
  assert.match(refused.detail, /Giving the job away/)
  const missing = orcaSender(async () => {
    throw orcaFailure('error: runtime_error: There is no bot named pr-merge on this computer')
  })
  await assert.rejects(missing({ to: 'pr-merge', subject: 's', body: 'b', type: 'handoff' }), /There is no bot named pr-merge/)
})

test('worker refusal: sent once more as --type status, same body, and the log says so', async () => {
  const entries: LogEntry[] = []
  const log = (e: LogEntry) => {
    entries.push(e)
    return { written: true as const, file: '/store/handoff-log.jsonl' }
  }
  const { sent, deps, claim, args, markers } = setup({
    send: async (r) => (r.type === 'handoff' ? { ok: false, detail: WORKER_STDERR, workerRefused: true } : { ok: true, detail: 'sent to bot:pr-merge as --type status' })
  })
  claim('widgets-dev')
  const result = await handoffStep(args(), { ...deps, log })
  assert.equal(result.ok, true)
  assert.equal(result.sentAs, 'status')
  assert.match(result.reason, /sent as --type status/)
  assert.equal(result.holder, 'pr-merge')
  assert.deepEqual(markers(), ['pr-merge'])
  assert.deepEqual(sent.map((r) => r.type), ['handoff', 'status'])
  assert.equal(sent[1].body, sent[0].body)
  assert.ok(sent[1].body.startsWith('loomwright-handoff v1'))
  assert.deepEqual(entries.map((e) => e.event === 'handoff' && [e.ok, e.sentAs]), [[true, 'status']])
  const [read] = parseLog(`${formatLogEntry(entries[0])}\n`).entries
  assert.equal(read.event === 'handoff' && read.sentAs, 'status')
})

test('any other send failure: no status retry, the claim comes back', async () => {
  const { sent, deps, claim, args, markers } = setup({ send: async () => ({ ok: false, detail: 'There is no bot named pr-merge on this computer' }) })
  claim('widgets-dev')
  const result = await handoffStep(args(), deps)
  assert.equal(result.refused, 'send-failed')
  assert.equal(result.restored, true)
  assert.equal(result.sentAs, undefined)
  assert.deepEqual(sent.map((r) => r.type), ['handoff'])
  assert.deepEqual(markers(), ['widgets-dev'])
})

test('worker refusal, then status refused too: the claim comes back, both failures named', async () => {
  const { github, sent, deps, claim, args, markers } = setup({
    send: async (r) => (r.type === 'handoff' ? { ok: false, detail: WORKER_STDERR, workerRefused: true } : { ok: false, detail: 'bot is paused' })
  })
  claim('widgets-dev')
  const result = await handoffStep(args(), deps)
  assert.equal(result.ok, false)
  assert.equal(result.refused, 'send-failed')
  assert.equal(result.restored, true)
  assert.equal(result.holder, 'widgets-dev')
  assert.match(result.reason, /as handoff: .*Giving the job away.*; as status: bot is paused/)
  assert.deepEqual(sent.map((r) => r.type), ['handoff', 'status'])
  assert.deepEqual(markers(), ['widgets-dev'])
  assert.ok(github.holders.every((h) => h !== null), `a moment with no holder: ${JSON.stringify(github.holders)}`)
})

test('the handoff log gets every attempt past readiness: sent, and send-failed; not-ready is not logged', async () => {
  const entries: LogEntry[] = []
  const log = (e: LogEntry) => {
    entries.push(e)
    return { written: true as const, file: '/store/handoff-log.jsonl' }
  }
  const ok = setup()
  ok.claim('widgets-dev')
  const sent = await handoffStep(ok.args({ round: 2 }), { ...ok.deps, log })
  assert.deepEqual(sent.log, { written: true, file: '/store/handoff-log.jsonl' })
  assert.deepEqual(entries.map((e) => e.event === 'handoff' && [e.repo, e.pr, e.round, e.devBot, e.to, e.head, e.ok, e.refused]), [
    [REPO, 7, 2, 'widgets-dev', 'pr-merge', SHA, true, undefined]
  ])
  assert.equal(parseLog(`${formatLogEntry(entries[0])}\n`).entries.length, 1)

  const failed = setup({ send: async () => ({ ok: false, detail: 'There is no bot named pr-merge' }) })
  failed.claim('widgets-dev')
  await handoffStep(failed.args(), { ...failed.deps, log })
  assert.deepEqual(entries[1].event === 'handoff' && [entries[1].ok, entries[1].refused], [false, 'send-failed'])

  const draft = setup({ view: { isDraft: true } })
  draft.claim('widgets-dev')
  const refused = await handoffStep(draft.args(), { ...draft.deps, log })
  assert.equal(refused.refused, 'not-ready')
  assert.equal(refused.log, undefined)
  assert.equal(entries.length, 2)
})

test('fileLogWriter: appends one line; no store folder or a failed write is reported, never thrown', () => {
  const writes: [string, string][] = []
  const entry: LogEntry = { v: 1, at: '2026-11-28T12:00:00.000Z', event: 'handoff', repo: REPO, pr: 7, round: 1, devBot: 'widgets-dev', to: 'pr-merge', head: null, ok: true, reason: 'r' }
  assert.deepEqual(fileLogWriter('/s/handoff-log.jsonl', (p, d) => writes.push([p, d]))(entry), { written: true, file: '/s/handoff-log.jsonl' })
  assert.equal(writes.length, 1)
  assert.ok(writes[0][1].endsWith('}\n') && writes[0][1].split('\n').length === 2)
  const none = fileLogWriter(null)(entry)
  assert.equal(none.written, false)
  const broken = fileLogWriter('/s/x', () => {
    throw new Error('EACCES: permission denied')
  })(entry)
  assert.deepEqual(broken.written === false && broken.note, 'handoff log not written: EACCES: permission denied')
})

test('storeLogFile: a --store override puts the log beside that file, only when it exists', () => {
  const dir = mkdtempSync(`${tmpdir()}/lwo-store-`)
  try {
    writeFileSync(`${dir}/storage.json`, '{}')
    assert.deepEqual(storeLogFile(`${dir}/storage.json`), { file: `${dir}/handoff-log.jsonl` })
    assert.equal(storeLogFile(`${dir}/missing.json`).file, null)
    const entry: LogEntry = { v: 1, at: '2026-11-28T12:00:00.000Z', event: 'parked-pickup', repo: REPO, pr: 7, holder: 'pr-merge', via: 'unpark' }
    assert.equal(fileLogWriter(storeLogFile(`${dir}/storage.json`))(entry).written, true)
    assert.equal(fileLogWriter(storeLogFile(`${dir}/storage.json`))(entry).written, true)
    assert.deepEqual(parseLog(readFileSync(`${dir}/handoff-log.jsonl`, 'utf8')).entries, [entry, entry])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('logTargetOf: makes only a not-yet-created installed store; ambiguous or none writes nothing', () => {
  const ok = (how: 'env' | 'installed' | 'single', dir: string) => ({ ok: true as const, how, dir, file: `${dir}/storage.json`, pluginKey: null })
  const D = '/d/plugins-data/vikashruhilgit.loomwright-orca'
  assert.deepEqual(logTargetOf(ok('installed', D), () => true), { file: `${D}/handoff-log.jsonl` })
  assert.deepEqual(logTargetOf(ok('installed', D), () => false), { file: `${D}/handoff-log.jsonl`, mkdir: D })
  assert.equal(logTargetOf(ok('single', '/d/plugins-data/local.loomwright-orca'), () => false).file, null)
  assert.equal(logTargetOf(ok('env', '/tmp/gone'), () => false).file, null)
  assert.deepEqual(logTargetOf({ ok: false, how: 'ambiguous', message: 'two installs' }), { file: null, note: 'handoff log not written: two installs' })
  assert.equal(logTargetOf({ ok: false, how: 'none', message: 'x' }).file, null)

  const made: string[] = []
  const writes: string[] = []
  const entry: LogEntry = { v: 1, at: '2026-11-28T12:00:00.000Z', event: 'parked-pickup', repo: REPO, pr: 7, holder: 'pr-merge', via: 'unpark' }
  const out = fileLogWriter({ file: `${D}/handoff-log.jsonl`, mkdir: D }, (p) => void writes.push(p), (p) => void made.push(p))(entry)
  assert.deepEqual(out, { written: true, file: `${D}/handoff-log.jsonl` })
  assert.deepEqual(made, [D])
  assert.deepEqual(writes, [`${D}/handoff-log.jsonl`])
})

// --- Receiver readiness (docs/HANDOFF.md, "Receiver readiness"; loomwright#1065) ----------------

test('pr-merge not accepting, or unknown: refused not-accepting before any claim write; the dev bot keeps the claim; nothing sent; logged', async () => {
  const cases: [string, (() => MirrorRead) | null][] = [
    ['empty list', () => ({ text: formatReceiversMirror([], 0), file: '/s/handoff-receivers.json' })],
    ['no mirror', () => ({ text: null, why: 'no receivers mirror at /s/handoff-receivers.json' })],
    ['no reader', null]
  ]
  for (const [name, receivers] of cases) {
    const entries: LogEntry[] = []
    const log = (e: LogEntry) => {
      entries.push(e)
      return { written: true as const, file: '/store/handoff-log.jsonl' }
    }
    const { gh, github, sent, deps, claim, args, markers } = setup({ receivers })
    claim('widgets-dev')
    const writesBefore = gh.calls.filter((c) => !c.startsWith('list')).length
    const result = await handoffStep(args(), { ...deps, log })
    assert.equal(result.ok, false, name)
    assert.equal(result.refused, 'not-accepting', name)
    assert.equal(result.holder, 'widgets-dev', name)
    assert.equal(result.receiver?.accepting, false, name)
    assert.match(result.reason, /widgets-dev keeps the claim/, name)
    assert.equal(sent.length, 0, name)
    assert.deepEqual(markers(), ['widgets-dev'], name)
    assert.deepEqual(github.holders, [], `${name}: no claim write`)
    assert.equal(gh.calls.filter((c) => !c.startsWith('list')).length, writesBefore, name)
    assert.deepEqual(entries.map((e) => e.event === 'handoff' && [e.ok, e.refused, e.to, e.head]), [[false, 'not-accepting', 'pr-merge', SHA]], name)
    assert.equal(parseLog(`${formatLogEntry(entries[0])}\n`).entries.length, 1, name)
  }
})

test('a not-ready PR is still refused not-ready first (the more useful reason), whatever the receiver says', async () => {
  const { deps, claim, args } = setup({ view: { isDraft: true }, receivers: () => ({ text: null, why: 'x' }) })
  claim('widgets-dev')
  assert.equal((await handoffStep(args(), deps)).refused, 'not-ready')
})
