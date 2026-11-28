// The merge decision table (src/merge.ts, docs/HANDOFF.md): one test per row, plus the gh readers.
import { assert, test } from 'orca/testing'
import {
  checkFromRollup,
  decideMerge,
  MAX_FIX_ROUNDS,
  parsePrView,
  projectFromStore,
  requiredCheckStates,
  unresolvedFrom,
  type MergeProject,
  type PrState
} from './merge'

const SHA = 'a'.repeat(40)

function pr(over: Partial<PrState> = {}): PrState {
  return {
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    checks: [{ name: 'ci', state: 'pass', detail: 'success' }],
    unresolvedThreads: 0,
    headSha: SHA,
    headRefName: 'feat',
    baseRefName: 'main',
    ...over
  }
}

function project(over: Partial<MergeProject> = {}): MergeProject {
  return {
    repo: 'acme/widgets',
    baseBranch: 'main',
    mergeRule: 'auto-when-green',
    effectiveRule: 'auto-when-green',
    requiredChecks: 'all',
    mergeMethod: 'squash',
    deleteBranch: true,
    protection: {
      classic: 'protected',
      approvingReviews: 0,
      requiredChecks: ['ci'],
      conversationResolution: false,
      rulesetMergeMethods: null,
      read: []
    },
    ...over
  }
}

const approvalProtection = { ...project().protection!, approvingReviews: 1 }

test('15. green + auto-when-green → merge with the project method, branch deletion and the evaluated SHA', () => {
  const d = decideMerge({ pr: pr(), project: project({ mergeMethod: 'rebase', deleteBranch: false }) })
  assert.deepEqual(d, {
    decision: 'merge',
    reason: 'green: checks pass, no conflicts, reviews resolved',
    method: 'rebase',
    deleteBranch: false,
    headSha: SHA
  })
})

test('1. merged or closed → stop', () => {
  assert.equal(decideMerge({ pr: pr({ state: 'MERGED' }), project: project() }).decision, 'stop')
  const closed = decideMerge({ pr: pr({ state: 'CLOSED' }), project: project() })
  assert.equal(closed.decision, 'stop')
  assert.match(closed.reason, /closed/)
})

test('2. a PR into another base branch → ask-owner', () => {
  const d = decideMerge({ pr: pr({ baseRefName: 'release' }), project: project() })
  assert.equal(d.decision, 'ask-owner')
  assert.match(d.reason, /targets release/)
})

test('3. draft → fix (draft)', () => {
  const d = decideMerge({ pr: pr({ isDraft: true }), project: project() })
  assert.equal(d.decision === 'fix' && d.fix, 'draft')
  assert.equal(decideMerge({ pr: pr({ mergeStateStatus: 'DRAFT' }), project: project() }).decision, 'fix')
})

test('4. merge conflict → fix (conflict), from mergeable or mergeStateStatus', () => {
  const a = decideMerge({ pr: pr({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }), project: project() })
  assert.equal(a.decision === 'fix' && a.fix, 'conflict')
  const b = decideMerge({ pr: pr({ mergeStateStatus: 'DIRTY' }), project: project() })
  assert.equal(b.decision === 'fix' && b.fix, 'conflict')
})

test('5. changes requested → fix (requested-change)', () => {
  const d = decideMerge({ pr: pr({ reviewDecision: 'CHANGES_REQUESTED' }), project: project() })
  assert.equal(d.decision === 'fix' && d.fix, 'requested-change')
})

test('6. a required check failed → fix (failed-check), naming it', () => {
  const d = decideMerge({
    pr: pr({ checks: [{ name: 'ci', state: 'fail', detail: 'failure' }, { name: 'lint', state: 'pass', detail: 'success' }] }),
    project: project()
  })
  assert.equal(d.decision === 'fix' && d.fix, 'failed-check')
  assert.match(d.reason, /ci \(failure\)/)
})

test('6/15. a failing check outside a named required list does not block', () => {
  const d = decideMerge({
    pr: pr({ checks: [{ name: 'ci', state: 'pass', detail: 'success' }, { name: 'flaky', state: 'fail', detail: 'failure' }], mergeStateStatus: 'UNSTABLE' }),
    project: project({ requiredChecks: ['ci'] })
  })
  assert.equal(d.decision, 'merge')
})

test('7. a pending required check, or one not reported yet → wait', () => {
  const pending = decideMerge({ pr: pr({ checks: [{ name: 'ci', state: 'pending', detail: 'in_progress' }] }), project: project() })
  assert.equal(pending.decision, 'wait')
  assert.match(pending.reason, /ci \(in_progress\)/)
  // Protection requires `ci`; the PR has reported only `lint` so far.
  const missing = decideMerge({ pr: pr({ checks: [{ name: 'lint', state: 'pass', detail: 'success' }] }), project: project() })
  assert.equal(missing.decision, 'wait')
  assert.match(missing.reason, /not reported yet/)
  const named = decideMerge({ pr: pr(), project: project({ requiredChecks: ['ci', 'e2e'] }) })
  assert.equal(named.decision, 'wait')
  assert.match(named.reason, /e2e/)
})

test('6 before 7: a failure is reported even while another check runs', () => {
  const d = decideMerge({
    pr: pr({ checks: [{ name: 'ci', state: 'fail', detail: 'failure' }, { name: 'e2e', state: 'pending', detail: 'queued' }] }),
    project: project()
  })
  assert.equal(d.decision, 'fix')
})

test('8. no checks at all under `all`, none required by protection → ask-owner', () => {
  const d = decideMerge({ pr: pr({ checks: [] }), project: project({ protection: null }) })
  assert.equal(d.decision, 'ask-owner')
  assert.match(d.reason, /no checks/)
})

test('9. unresolved review threads → fix (unresolved-threads)', () => {
  const d = decideMerge({ pr: pr({ unresolvedThreads: 2 }), project: project() })
  assert.equal(d.decision === 'fix' && d.fix, 'unresolved-threads')
  assert.match(d.reason, /2 unresolved/)
})

test('10. mergeability not computed yet → wait', () => {
  assert.equal(decideMerge({ pr: pr({ mergeable: 'UNKNOWN' }), project: project() }).decision, 'wait')
  assert.equal(decideMerge({ pr: pr({ mergeStateStatus: 'UNKNOWN' }), project: project() }).decision, 'wait')
})

test('11. behind a strict base → fix (behind)', () => {
  const d = decideMerge({ pr: pr({ mergeStateStatus: 'BEHIND' }), project: project() })
  assert.equal(d.decision === 'fix' && d.fix, 'behind')
})

test('12. approval required by protection, not approved → ask-owner (even under auto)', () => {
  const forced = project({ effectiveRule: 'ask', protection: approvalProtection })
  const d = decideMerge({ pr: pr({ reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED' }), project: forced })
  assert.equal(d.decision, 'ask-owner')
  assert.match(d.reason, /approving review/)
  // GitHub saying REVIEW_REQUIRED counts even when the stored protection could not be read.
  const unread = decideMerge({ pr: pr({ reviewDecision: 'REVIEW_REQUIRED' }), project: project({ protection: null }) })
  assert.equal(unread.decision, 'ask-owner')
})

test('12/15. approval required and already approved, owner chose auto → merge', () => {
  const forced = project({ effectiveRule: 'ask', protection: approvalProtection })
  const d = decideMerge({ pr: pr({ reviewDecision: 'APPROVED' }), project: forced })
  assert.equal(d.decision, 'merge')
  assert.match(d.reason, /approved/)
})

test('13. GitHub blocks it for a reason nothing else explains → ask-owner', () => {
  const d = decideMerge({ pr: pr({ mergeStateStatus: 'BLOCKED' }), project: project() })
  assert.equal(d.decision, 'ask-owner')
  assert.match(d.reason, /blocked/)
})

test('14. the owner chose ask → ask-owner, even when green and approved', () => {
  const ask = project({ mergeRule: 'ask', effectiveRule: 'ask' })
  assert.equal(decideMerge({ pr: pr(), project: ask }).decision, 'ask-owner')
  const approved = decideMerge({ pr: pr({ reviewDecision: 'APPROVED' }), project: { ...ask, protection: approvalProtection } })
  assert.equal(approved.decision, 'ask-owner')
  assert.match(approved.reason, /merge rule is ask/)
  // A stored effective `ask` with no approval requirement left (stale protection) still asks.
  assert.equal(decideMerge({ pr: pr(), project: project({ effectiveRule: 'ask' }) }).decision, 'ask-owner')
})

test(`a fix after ${MAX_FIX_ROUNDS} rounds goes to the owner`, () => {
  const conflict = pr({ mergeable: 'CONFLICTING' })
  assert.equal(decideMerge({ pr: conflict, project: project(), fixRounds: 1 }).decision, 'fix')
  const d = decideMerge({ pr: conflict, project: project(), fixRounds: MAX_FIX_ROUNDS })
  assert.equal(d.decision, 'ask-owner')
  assert.match(d.reason, /merge conflict.*2 fix rounds/)
})

test('requiredCheckStates: duplicate names (push + pull_request runs) take the worst state', () => {
  const checks = [
    { name: 'ci', state: 'pass' as const, detail: 'success' },
    { name: 'ci', state: 'fail' as const, detail: 'failure' }
  ]
  assert.equal(requiredCheckStates(pr({ checks }), project({ requiredChecks: ['ci'] }))[0].state, 'fail')
  const running = [...checks, { name: 'ci', state: 'pending' as const, detail: 'queued' }]
  assert.equal(requiredCheckStates(pr({ checks: running }), project({ requiredChecks: ['ci'] }))[0].state, 'pending')
})

// --- Readers ------------------------------------------------------------------------------------

test('checkFromRollup reads CheckRuns and StatusContexts', () => {
  assert.deepEqual(checkFromRollup({ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }), { name: 'ci', state: 'pass', detail: 'success' })
  assert.equal(checkFromRollup({ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SKIPPED' }).state, 'pass')
  assert.equal(checkFromRollup({ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'CANCELLED' }).state, 'fail')
  assert.equal(checkFromRollup({ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' }).state, 'fail')
  assert.equal(checkFromRollup({ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: '' }).state, 'pending')
  assert.equal(checkFromRollup({ __typename: 'CheckRun', name: 'ci', status: 'QUEUED' }).state, 'pending')
  assert.deepEqual(checkFromRollup({ __typename: 'StatusContext', context: 'deploy', state: 'SUCCESS' }), { name: 'deploy', state: 'pass', detail: 'success' })
  assert.equal(checkFromRollup({ __typename: 'StatusContext', context: 'deploy', state: 'PENDING' }).state, 'pending')
  assert.equal(checkFromRollup({ __typename: 'StatusContext', context: 'deploy', state: 'ERROR' }).state, 'fail')
})

test('parsePrView maps gh pr view --json and refuses an answer without a head SHA', () => {
  const view = {
    number: 12,
    url: 'u',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    headRefOid: SHA,
    headRefName: 'feat',
    baseRefName: 'main'
  }
  const parsed = parsePrView(view, 1)
  assert.equal(parsed.headSha, SHA)
  assert.equal(parsed.unresolvedThreads, 1)
  assert.equal(parsed.checks[0].state, 'pass')
  assert.throws(() => parsePrView({ ...view, headRefOid: 'abc' }, 0), /head SHA/)
  assert.throws(() => parsePrView({ ...view, state: 'weird' }, 0), /state/)
})

test('unresolvedFrom counts open threads, and threads beyond the first page as unresolved', () => {
  const answer = (nodes: { isResolved: boolean }[], totalCount = nodes.length) => ({
    data: { repository: { pullRequest: { reviewThreads: { totalCount, nodes } } } }
  })
  assert.equal(unresolvedFrom(answer([{ isResolved: true }, { isResolved: false }])), 1)
  assert.equal(unresolvedFrom(answer([{ isResolved: true }], 101)), 100)
  assert.throws(() => unresolvedFrom({ data: null }))
})

test('projectFromStore reads project:<repo> from the store, and refuses missing or malformed entries', () => {
  const stored = { ...project(), mergeRule: 'auto-when-green', savedAt: 'x' }
  const ok = projectFromStore({ 'project:acme/widgets': stored }, 'Acme/Widgets')
  assert.equal(ok.ok, true)
  const missing = projectFromStore({}, 'acme/widgets')
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.reason, /not set up/)
  assert.equal(projectFromStore({ 'project:acme/widgets': { ...stored, mergeRule: 'yolo' } }, 'acme/widgets').ok, false)
  assert.equal(projectFromStore({ 'project:acme/widgets': { ...stored, mergeMethod: 'octopus' } }, 'acme/widgets').ok, false)
  assert.equal(projectFromStore({ 'project:acme/widgets': { ...stored, requiredChecks: 3 } }, 'acme/widgets').ok, false)
  assert.equal(projectFromStore([], 'acme/widgets').ok, false)
})
