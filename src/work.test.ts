// The Work view from fixtures: bots, claims, the parked label, rounds and replies, and each warning.
import { assert, test } from 'orca/testing'
import { claimsFrom, type Claim } from './claim'
import type { LogEntry } from './handoff-log'
import { BOTS, COMMENTS, decisionEntry, LOG, NOW, PR_MERGE_LOG, PULLS, REPO } from './fixtures/work'
import { buildProjectWork, claimCandidates, handoffLine, LAST_ROUND, parsePulls, sortWarnings, type ProjectInput } from './work'

const pulls = parsePulls(JSON.stringify(PULLS))

function input(over: Partial<ProjectInput> = {}): ProjectInput {
  const claims = new Map<number, Claim[] | { error: string }>()
  for (const pr of claimCandidates(pulls, () => false)) claims.set(pr, claimsFrom(COMMENTS[pr] ?? []))
  return { repo: REPO, devBot: 'widgets-dev', bots: BOTS, pulls, claims, log: LOG, now: NOW, ...over }
}

test('parsePulls: the slurped REST pages, newest first, labels and draft kept', () => {
  assert.deepEqual(pulls.map((p) => p.number), [46, 45, 44, 43, 42, 41])
  assert.deepEqual(pulls.find((p) => p.number === 42)?.labels, ['loomwright:claimed', 'enhancement'])
  assert.equal(pulls.find((p) => p.number === 41)?.draft, true)
  assert.equal(pulls[0].url, 'https://github.com/acme/widgets/pull/46')
})

test('claimCandidates: labelled PRs, then PRs the log knows; unlabelled others are not read', () => {
  assert.deepEqual(claimCandidates(pulls, () => false), [45, 44, 43, 42, 41])
  assert.deepEqual(claimCandidates(pulls, (n) => n === 46), [45, 44, 43, 42, 41, 46])
})

test('each PR: holder, kind, lease left, handed to pr-merge, parked, round and last reply', () => {
  const w = buildProjectWork(input())
  assert.deepEqual(w.devBot, { name: 'widgets-dev', source: 'settings', exists: true })
  assert.deepEqual(w.prMerge, { exists: true })
  const by = new Map(w.prs.map((p) => [p.pr, p]))
  assert.deepEqual(
    [by.get(41)!.claim?.holder, by.get(41)!.claim?.minutesLeft, by.get(41)!.claim?.live, by.get(41)!.handedToPrMerge],
    ['widgets-dev', 25, true, false]
  )
  assert.equal(by.get(42)!.handedToPrMerge, true)
  assert.equal(by.get(42)!.claim?.kind, 'orca-bot')
  assert.deepEqual([by.get(43)!.claim?.live, by.get(43)!.claim?.minutesLeft], [false, -20])
  assert.deepEqual([by.get(44)!.parked, by.get(44)!.claim], [true, null])
  assert.equal(by.get(46)!.claimRead, 'not-read')
  assert.equal(
    handoffLine(by.get(42)!.handoffs, NOW),
    'round 2 of 3 handed off 12m ago · last reply fix-needed: required check failed: ci (failure) 45m ago · waiting for pr-merge'
  )
  assert.equal(
    handoffLine(by.get(45)!.handoffs, NOW),
    'round 3 of 3 handed off 30m ago · last reply waiting-owner: 2 fix rounds already sent to the dev bot 25m ago'
  )
  assert.equal(handoffLine(by.get(41)!.handoffs, NOW), null)
})

test('warnings: parked with nobody holding, round at max, expired lease still marked', () => {
  const w = buildProjectWork(input())
  assert.deepEqual(
    sortWarnings(w.warnings).map((x) => [x.kind, x.pr]),
    [
      ['parked-unheld', 44],
      ['round-max', 45],
      ['expired-claim', 43]
    ]
  )
  assert.match(w.warnings.find((x) => x.kind === 'expired-claim')!.text, /widgets-dev's lease ended 20m ago but the PR is still marked \(loomwright:claimed label and marker\)/)
  assert.match(w.warnings.find((x) => x.kind === 'round-max')!.text, new RegExp(`round 3 of ${LAST_ROUND}`))
})

test('warnings: handed off with no pr-merge bot comes first; an unknown bot list warns nothing', () => {
  const noMerge = buildProjectWork(input({ bots: [BOTS[0]] }))
  const sorted = sortWarnings(noMerge.warnings)
  assert.deepEqual(sorted.slice(0, 2).map((x) => [x.kind, x.pr]), [
    ['no-pr-merge', 42],
    ['no-pr-merge', 45]
  ])
  assert.match(sorted[0].text, /#42 is handed to pr-merge \(it holds the claim, 48m left\), but there is no pr-merge bot/)
  assert.equal(noMerge.prMerge.exists, false)
  // A PR the log says was handed off, though pr-merge's claim has gone: still warned.
  const logOnly = buildProjectWork(input({ bots: [BOTS[0]], claims: new Map([[42, []]]) }))
  assert.ok(logOnly.warnings.some((x) => x.kind === 'no-pr-merge' && x.pr === 42 && /per the handoff log/.test(x.text)))
  const unknown = buildProjectWork(input({ bots: null }))
  assert.equal(unknown.warnings.filter((x) => x.kind === 'no-pr-merge').length, 0)
  assert.deepEqual(unknown.devBot, { name: 'widgets-dev', source: 'settings', exists: null })
})

test('dev bot: from the settings, else a bot whose description names the repo; a missing one says so', () => {
  assert.deepEqual(buildProjectWork(input({ devBot: null })).devBot, { name: 'widgets-dev', source: 'bot-list', exists: true })
  assert.deepEqual(buildProjectWork(input({ devBot: 'gone-dev' })).devBot, { name: 'gone-dev', source: 'settings', exists: false })
  assert.deepEqual(buildProjectWork(input({ devBot: null, bots: [BOTS[1]] })).devBot, { name: null, source: null, exists: null })
})

test('a merged reply at the last round is not a warning; a GitHub error is kept per PR and per repo', () => {
  const merged = buildProjectWork(
    input({ log: [...LOG, { v: 1, at: new Date(NOW).toISOString(), event: 'reply', repo: REPO, pr: 45, round: 3, devBot: 'widgets-dev', reply: 'merged', detail: 'b'.repeat(40), verified: true }] })
  )
  assert.equal(merged.warnings.some((x) => x.kind === 'round-max'), false)
  const claims = new Map<number, Claim[] | { error: string }>([[44, { error: 'HTTP 502' }]])
  const err = buildProjectWork(input({ claims }))
  const p44 = err.prs.find((p) => p.pr === 44)!
  assert.deepEqual([p44.claimRead, p44.claimError], ['error', 'HTTP 502'])
  assert.equal(err.warnings.some((x) => x.kind === 'parked-unheld'), false)
  const down = buildProjectWork(input({ pulls: { error: 'GitHub could not be read: HTTP 401' } }))
  assert.deepEqual([down.prs.length, down.error], [0, 'GitHub could not be read: HTTP 401'])
})

test("pr-merge's decisions and Loomwright parks: the last decision, the pickup, and the round from the decision when no handoff", () => {
  const w = buildProjectWork(input({ log: [...LOG, ...PR_MERGE_LOG] }))
  const by = new Map(w.prs.map((p) => [p.pr, p]))
  assert.equal(
    handoffLine(by.get(44)!.handoffs, NOW),
    'round 1 of 3 (no dev-bot handoff logged) · parked PR picked up by pr-merge (take) 20m ago · last decision pr-merge: wait: required check ci is pending 15m ago'
  )
  assert.equal(
    handoffLine(by.get(42)!.handoffs, NOW),
    'round 2 of 3 handed off 12m ago · last decision pr-merge: fix: required check failed: ci (failure) 5m ago · last reply fix-needed: required check failed: ci (failure) 45m ago'
  )
  // Merge decisions: applied (with the merge SHA), refused, and evaluated but not applied yet.
  const merged = handoffLine(buildProjectWork(input({ log: [decisionEntry(44, 'merge', 'green', 1, 2, true)] })).prs.find((p) => p.pr === 44)!.handoffs, NOW)
  assert.equal(merged, 'round 1 of 3 (no dev-bot handoff logged) · last decision pr-merge: merged ddddddd 2m ago')
  const refused = { ...decisionEntry(44, 'merge', 'green', 1, 2), refused: 'stale-sha' } as LogEntry
  assert.match(handoffLine(buildProjectWork(input({ log: [refused] })).prs.find((p) => p.pr === 44)!.handoffs, NOW)!, /merge, not applied \(stale-sha\)/)
  const { refused: _r, ...evaluated } = decisionEntry(44, 'merge', 'green', 1, 2) as Extract<LogEntry, { event: 'decision' }>
  assert.match(handoffLine(buildProjectWork(input({ log: [evaluated] })).prs.find((p) => p.pr === 44)!.handoffs, NOW)!, /merge, not applied yet/)
  // A PR known only to merge-step's lines gets its comments read (claimCandidates' log rule).
  assert.deepEqual(claimCandidates(pulls, (n) => [...PR_MERGE_LOG, decisionEntry(46, 'wait', 'w', 1, 1)].some((e) => e.pr === n)), [45, 44, 43, 42, 41, 46])
})

test('round at max from a decision with no handoff warns, unless that decision merged', () => {
  const atMax = buildProjectWork(input({ log: [decisionEntry(44, 'ask-owner', '2 fix rounds already sent', 3, 2)] }))
  assert.ok(atMax.warnings.some((x) => x.kind === 'round-max' && x.pr === 44))
  const done = buildProjectWork(input({ log: [decisionEntry(44, 'merge', 'green', 3, 2, true)] }))
  assert.equal(done.warnings.some((x) => x.kind === 'round-max' && x.pr === 44), false)
})
