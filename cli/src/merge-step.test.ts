// merge-step against a fake gh and the in-memory GitHub: the decision it prints, and the guarded
// apply (claim holder only, evaluated SHA only, project method and branch deletion).
import { assert, test } from 'orca/testing'
import { claimCommentBody, isoSeconds, parseMarker } from '../../src/claim'
import { fakeGitHub } from '../../src/fake-github'
import type { GhRunner } from '../../src/gh'
import { formatLogEntry, parseLog, type DecisionLogEntry, type LogEntry } from '../../src/handoff-log'
import { mergeStep, parseArgs, type MergeStepArgs } from './merge-step-core'

const REPO = 'acme/widgets'
const SHA = 'a'.repeat(40)
const NEW_SHA = 'b'.repeat(40)
const MERGED = 'c'.repeat(40)

const storedProject = (over: Record<string, unknown> = {}) => ({
  repo: REPO,
  baseBranch: 'main',
  mergeRule: 'auto-when-green',
  effectiveRule: 'auto-when-green',
  forcedBy: null,
  mergeMethod: 'squash',
  deleteBranch: true,
  requiredChecks: 'all',
  loomwright: false,
  devBot: 'widgets-dev',
  askVia: 'orca-item',
  mergers: [],
  askBeforePush: false,
  protection: null,
  savedAt: '2026-11-28T12:00:00Z',
  ...over
})

type World = {
  view: Record<string, unknown>
  /** The head the second read (just before merging) sees. */
  headAtMerge?: string
  mergeError?: string
  calls: string[][]
}

function world(over: Partial<Record<string, unknown>> = {}): World {
  return {
    view: {
      number: 7,
      url: `https://github.com/${REPO}/pull/7`,
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: '',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      headRefOid: SHA,
      headRefName: 'feat',
      baseRefName: 'main',
      ...over
    },
    calls: []
  }
}

function runner(w: World): GhRunner {
  return async (args) => {
    w.calls.push(args)
    if (args[0] === 'api' && args[1] === 'graphql') {
      return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [] } } } } })
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      const fields = args[args.indexOf('--json') + 1]
      if (fields === 'headRefOid,state') return JSON.stringify({ headRefOid: w.headAtMerge ?? w.view.headRefOid, state: 'OPEN' })
      if (fields === 'state,mergeCommit') return JSON.stringify({ state: 'MERGED', mergeCommit: { oid: MERGED } })
      return JSON.stringify(w.view)
    }
    if (args[0] === 'pr' && args[1] === 'merge') {
      if (w.mergeError) throw new Error(w.mergeError)
      return ''
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
}

function setup(over: { view?: Record<string, unknown>; project?: Record<string, unknown> | null; holder?: string | null } = {}) {
  const gh = fakeGitHub()
  const w = world(over.view)
  const store = over.project === null ? {} : { [`project:${REPO}`]: storedProject(over.project) }
  const deps = { run: runner(w), github: gh, readStore: () => ({ source: 'test-store', json: store }), now: () => gh.clock.now }
  const claim = (holder: string) => gh.seed(REPO, 7, claimCommentBody({ holder, kind: 'orca-bot', leaseUntil: isoSeconds(gh.clock.now + 30 * 60_000) }))
  const args = (a: Partial<MergeStepArgs> = {}): MergeStepArgs => ({
    repo: REPO, pr: 7, apply: false, expectSha: null, fixRounds: 0, holder: over.holder === undefined ? 'pr-merge' : over.holder, ...a
  })
  return { gh, w, deps, claim, args }
}

const merges = (w: World) => w.calls.filter((c) => c[0] === 'pr' && c[1] === 'merge')

test('prints the decision and the settings it used, and writes nothing without --apply', async () => {
  const { w, deps, args } = setup()
  const result = await mergeStep(args(), deps)
  assert.equal(result.decision.decision, 'merge')
  assert.equal(result.settingsSource, 'test-store')
  assert.equal(result.project?.mergeMethod, 'squash')
  assert.equal(result.project?.devBot, 'widgets-dev')
  assert.equal(result.headSha, SHA)
  assert.equal(result.applied, undefined)
  assert.deepEqual(merges(w), [])
})

test('--apply as the claim holder: merges the evaluated SHA with the method, deletes the branch, releases the claim', async () => {
  const { gh, w, deps, claim, args } = setup({ project: { mergeMethod: 'rebase' } })
  claim('pr-merge')
  const result = await mergeStep(args({ apply: true }), deps)
  assert.deepEqual(result.applied, { merged: true, mergeSha: MERGED, claimReleased: true })
  assert.deepEqual(merges(w), [['pr', 'merge', '7', '-R', REPO, '--rebase', '--match-head-commit', SHA, '--delete-branch']])
  assert.deepEqual(gh.comments(REPO, 7), [])
})

test('--apply without the branch deletion the project turned off', async () => {
  const { w, deps, claim, args } = setup({ project: { deleteBranch: false, mergeMethod: 'merge' } })
  claim('pr-merge')
  await mergeStep(args({ apply: true }), deps)
  assert.deepEqual(merges(w)[0].slice(5), ['--merge', '--match-head-commit', SHA])
})

test("--apply refuses a holder that is not pr-merge or one of the project's mergers, even holding the claim", async () => {
  const dev = setup({ holder: 'widgets-dev' })
  dev.claim('widgets-dev')
  const a = await mergeStep(dev.args({ apply: true }), dev.deps)
  assert.equal(a.applied?.merged === false && a.applied.refused, 'not-merger')
  assert.match(a.applied?.merged === false ? a.applied.reason : '', /merges are for pr-merge/)
  assert.deepEqual(merges(dev.w), [])

  const listed = setup({ holder: 'loomwright@ci', project: { mergers: ['loomwright@ci'] } })
  listed.claim('loomwright@ci')
  const b = await mergeStep(listed.args({ apply: true }), listed.deps)
  assert.equal(b.applied?.merged, true)
})

test("--apply on a Loomwright project: Loomwright's holder merges, a dev bot does not", async () => {
  const lw = setup({ holder: 'loomwright@my-mac/run-7', project: { loomwright: true } })
  lw.claim('loomwright@my-mac/run-7')
  assert.equal((await mergeStep(lw.args({ apply: true }), lw.deps)).applied?.merged, true)
  const off = setup({ holder: 'loomwright@my-mac/run-7', project: { loomwright: false } })
  off.claim('loomwright@my-mac/run-7')
  const refused = await mergeStep(off.args({ apply: true }), off.deps)
  assert.equal(refused.applied?.merged === false && refused.applied.refused, 'not-merger')
  const dev = setup({ holder: 'widgets-dev', project: { loomwright: true } })
  dev.claim('widgets-dev')
  const devResult = await mergeStep(dev.args({ apply: true }), dev.deps)
  assert.equal(devResult.applied?.merged === false && devResult.applied.refused, 'not-merger')
})

test('--apply refuses when someone else holds the claim, nobody does, or no holder is given', async () => {
  const held = setup()
  held.claim('widgets-dev')
  const a = await mergeStep(held.args({ apply: true }), held.deps)
  assert.equal(a.applied?.merged === false && a.applied.refused, 'not-holder')
  assert.match(a.applied?.merged === false ? a.applied.reason : '', /widgets-dev holds it/)
  assert.deepEqual(merges(held.w), [])

  const free = setup()
  const b = await mergeStep(free.args({ apply: true }), free.deps)
  assert.equal(b.applied?.merged === false && b.applied.refused, 'not-holder')

  const anon = setup({ holder: null })
  anon.claim('pr-merge')
  const c = await mergeStep(anon.args({ apply: true }), anon.deps)
  assert.equal(c.applied?.merged === false && c.applied.refused, 'no-holder')
  assert.deepEqual(merges(anon.w), [])
})

test('stale SHA: a head that moved after evaluation is never merged', async () => {
  const { w, deps, claim, args } = setup()
  claim('pr-merge')
  w.headAtMerge = NEW_SHA
  const result = await mergeStep(args({ apply: true }), deps)
  assert.equal(result.applied?.merged === false && result.applied.refused, 'stale-sha')
  assert.deepEqual(merges(w), [])
})

test('stale SHA: the handoff SHA is not the head → ask-owner, nothing merged', async () => {
  const { w, deps, claim, args } = setup()
  claim('pr-merge')
  const result = await mergeStep(args({ apply: true, expectSha: NEW_SHA }), deps)
  assert.equal(result.decision.decision, 'ask-owner')
  assert.match(result.decision.reason, /head moved since the handoff/)
  assert.equal(result.applied?.merged === false && result.applied.refused, 'stale-sha')
  assert.deepEqual(merges(w), [])
  // The matching SHA merges.
  const ok = await mergeStep(args({ apply: true, expectSha: SHA }), deps)
  assert.equal(ok.applied?.merged, true)
})

test('stale SHA: GitHub refusing --match-head-commit in the last instant is reported as stale-sha', async () => {
  const { w, deps, claim, args } = setup()
  claim('pr-merge')
  w.mergeError = 'gh pr merge 7 failed: GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)'
  const result = await mergeStep(args({ apply: true }), deps)
  assert.equal(result.applied?.merged === false && result.applied.refused, 'stale-sha')
})

test('a decision other than merge is never applied', async () => {
  const { w, deps, claim, args } = setup({ view: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } })
  claim('pr-merge')
  const result = await mergeStep(args({ apply: true }), deps)
  assert.equal(result.decision.decision, 'fix')
  assert.equal(result.applied?.merged === false && result.applied.refused, 'not-merge')
  assert.deepEqual(merges(w), [])
})

test('an unset-up project → ask-owner without reading the PR', async () => {
  const { w, deps, args } = setup({ project: null })
  const result = await mergeStep(args({ apply: true }), deps)
  assert.equal(result.decision.decision, 'ask-owner')
  assert.match(result.decision.reason, /not set up/)
  assert.deepEqual(w.calls, [])
  const unreadable = await mergeStep(args(), { ...deps, readStore: () => ({ source: 'x', error: 'ENOENT' }) })
  assert.match(unreadable.decision.reason, /store unreadable: ENOENT/)
})

test('parseArgs: flags, = forms, the holder from the environment, and bad input', () => {
  const a = parseArgs(['--repo', REPO, '--pr=#7', '--apply', `--expect-sha=${SHA.toUpperCase()}`, '--fix-rounds', '1'], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' })
  assert.deepEqual(a, { repo: REPO, pr: 7, apply: true, expectSha: SHA, fixRounds: 1, holder: 'pr-merge', store: null })
  assert.equal(parseArgs(['--repo', REPO, '--pr', '7', '--holder', 'x'], { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }).holder, 'x')
  assert.throws(() => parseArgs(['--pr', '7'], {}), /--repo/)
  assert.throws(() => parseArgs(['--repo', REPO], {}), /--pr/)
  assert.throws(() => parseArgs(['--repo', REPO, '--pr', '7', '--expect-sha', 'abc'], {}), /40-char/)
  assert.throws(() => parseArgs(['--repo', REPO, '--pr', '7', '--nope'], {}), /unknown argument/)
  assert.throws(() => parseArgs(['--repo', REPO, '--pr'], {}), /needs a value/)
})

test('the release after a merge leaves other holders alone (the marker check reads the real comments)', async () => {
  const { gh, deps, claim, args } = setup()
  claim('pr-merge')
  await mergeStep(args({ apply: true }), deps)
  assert.equal(gh.comments(REPO, 7).filter((c) => parseMarker(c.body)).length, 0)
})

function logged() {
  const entries: DecisionLogEntry[] = []
  const log = (e: LogEntry) => {
    entries.push(e as DecisionLogEntry)
    return { written: true as const, file: '/store/handoff-log.jsonl' }
  }
  return { entries, log }
}

test('the handoff log gets each decision made with --apply: merged, and not merged with the refusal', async () => {
  const { entries, log } = logged()
  const ok = setup()
  ok.claim('pr-merge')
  const merged = await mergeStep(ok.args({ apply: true, fixRounds: 1 }), { ...ok.deps, log })
  assert.deepEqual(merged.log, { written: true, file: '/store/handoff-log.jsonl' })
  assert.deepEqual(entries[0], {
    v: 1, at: '2026-11-28T12:00:00.000Z', event: 'decision', repo: REPO, pr: 7, head: SHA, decision: 'merge',
    reason: merged.decision.reason, round: 2, holder: 'pr-merge', applied: true, mergeSha: MERGED
  })
  assert.equal(parseLog(`${formatLogEntry(entries[0])}\n`).entries.length, 1)

  const fix = setup({ view: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } })
  fix.claim('pr-merge')
  await mergeStep(fix.args({ apply: true }), { ...fix.deps, log })
  assert.deepEqual([entries[1].decision, entries[1].applied, entries[1].refused, entries[1].mergeSha], ['fix', false, 'not-merge', null])

  // --apply by someone who does not hold the claim is still logged (with its refusal); no holder too.
  const other = setup({ holder: 'widgets-dev' })
  other.claim('pr-merge')
  await mergeStep(other.args({ apply: true }), { ...other.deps, log })
  assert.deepEqual([entries[2].holder, entries[2].refused], ['widgets-dev', 'not-merger'])
  const nobody = setup({ holder: null })
  await mergeStep(nobody.args({ apply: true }), { ...nobody.deps, log })
  assert.deepEqual([entries[3].holder, entries[3].refused], [null, 'no-holder'])
  // An unset-up project: no PR read, so no head.
  const unset = setup({ project: null })
  await mergeStep(unset.args({ apply: true }), { ...unset.deps, log })
  assert.deepEqual([entries[4].decision, entries[4].head], ['ask-owner', null])
  assert.equal(parseLog(entries.map((e) => formatLogEntry(e)).join('\n')).entries.length, 5)
})

test('without --apply only the live claim holder is logged; a read-only evaluation by anyone else is not', async () => {
  const { entries, log } = logged()
  const held = setup({ view: { statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: '' }] } })
  held.claim('pr-merge')
  const waiting = await mergeStep(held.args(), { ...held.deps, log })
  assert.equal(waiting.decision.decision, 'wait')
  assert.equal(waiting.log?.written, true)
  assert.deepEqual([entries[0].decision, entries[0].holder, entries[0].applied, entries[0].refused], ['wait', 'pr-merge', false, undefined])

  const notHolder = setup({ holder: 'widgets-dev' })
  notHolder.claim('pr-merge')
  const r1 = await mergeStep(notHolder.args(), { ...notHolder.deps, log })
  assert.match(r1.log?.written === false ? r1.log.note : '', /read-only evaluation by widgets-dev, who does not hold the claim/)
  const free = setup()
  const r2 = await mergeStep(free.args(), { ...free.deps, log })
  assert.equal(r2.log?.written, false)
  const anon = setup({ holder: null })
  const r3 = await mergeStep(anon.args(), { ...anon.deps, log })
  assert.match(r3.log?.written === false ? r3.log.note : '', /no --apply, no holder/)
  assert.equal(entries.length, 1)
  // No writer: no log field at all (the decision output is unchanged).
  assert.equal((await mergeStep(free.args(), free.deps)).log, undefined)
})
