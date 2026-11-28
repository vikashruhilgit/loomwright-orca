// The project policy's decision table (docs/GUARD.md): who may merge, no push to the base branch,
// and ask-before-push with one-shot approvals. Claims on PRs are src/guard.test.ts's.
import { assert, test } from 'orca/testing'
import { findWrites } from './guard'
import {
  allowedMergers,
  approvalCovers,
  mayMerge,
  mergerMatches,
  approvalFileName,
  approvalsNeeded,
  commandHash,
  consumeApproval,
  newApproval,
  parseApproval,
  policiesFromStore,
  policyDenial,
  policyOf,
  REUSE_MS,
  type ApprovalStore,
  type PolicyInput,
  type ProjectPolicy
} from './policy'

const W: ProjectPolicy = { repo: 'acme/widgets', baseBranch: 'main', mergers: [], askBeforePush: false, loomwright: false }

function input(line: string, over: Partial<PolicyInput> = {}): PolicyInput {
  return {
    line,
    context: { repo: 'acme/widgets', branch: 'feat/x', path: '/w/x' },
    contextOfPath: (path) => (path.startsWith('/w/main') ? { repo: 'acme/widgets', branch: 'main', path: '/w/main' } : null),
    remoteRepo: (_path, remote) => (remote === 'upstream' ? 'acme/widgets' : remote === 'fork' ? 'me/widgets' : null),
    projects: [W],
    sessionHolder: null,
    ...over
  }
}

const deny = (line: string, over: Partial<PolicyInput> = {}) => policyDenial(input(line, over))

test('findWrites: push details per refspec', () => {
  const push = (line: string) => findWrites(line).map((t) => ({ branch: t.branch, remote: t.remote, ...t.push }))
  assert.deepEqual(push('git push origin feat/x'), [{ branch: 'feat/x', remote: 'origin', force: false, delete: false, all: false, defaultBranch: false }])
  assert.deepEqual(push('git push -f'), [{ branch: null, remote: null, force: true, delete: false, all: false, defaultBranch: false }])
  assert.deepEqual(push('git push -uf origin HEAD')[0].force, true)
  assert.deepEqual(push('git push --force-with-lease=main:abc origin main')[0].force, true)
  assert.deepEqual(push('git push origin a +b :c').map((p) => [p.branch, p.force, p.delete]), [
    ['a', false, false],
    ['b', true, false],
    ['c', false, true]
  ])
  assert.deepEqual(push('git push origin --delete main old').map((p) => [p.branch, p.delete]), [
    ['main', true],
    ['old', true]
  ])
  assert.deepEqual(push('git push origin HEAD:refs/heads/main')[0].branch, 'main')
  assert.deepEqual(push('git push --all origin')[0].all, true)
  assert.deepEqual(push('git push --mirror origin')[0], { branch: null, remote: 'origin', force: true, delete: false, all: true, defaultBranch: false })
  assert.deepEqual(push('git push --tags'), [])
  assert.deepEqual(push('git push origin refs/tags/v1'), [])
  assert.deepEqual(push('git push https://github.com/acme/widgets.git main')[0].remote, null)
})

test('findWrites: which commands merge', () => {
  const merges = (line: string) => findWrites(line).map((t) => [t.tool, t.merge])
  assert.deepEqual(merges('gh pr merge 5 --squash'), [['gh pr', true]])
  assert.deepEqual(merges('gh pr merge 5 --auto --squash'), [['gh pr', true]])
  assert.deepEqual(merges('gh pr merge 5 --disable-auto'), [['gh pr', false]])
  assert.deepEqual(merges('gh pr comment 5 -b hi'), [['gh pr', false]])
  assert.deepEqual(merges('gh api -X PUT repos/acme/widgets/pulls/5/merge -f merge_method=squash'), [['gh api', true]])
  assert.deepEqual(merges('gh api repos/acme/widgets/pulls/5/merge'), [])
  assert.deepEqual(merges("gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'"), [['gh graphql', true]])
  assert.deepEqual(merges("gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'"), [['gh graphql', true]])
  assert.deepEqual(merges("gh api graphql -f query='{ viewer { login } }'"), [])
  assert.deepEqual(merges('node /c/cli/lib/cli/src/merge-step.js --repo acme/widgets --pr 5 --apply'), [['merge-step', true]])
  assert.deepEqual(merges('node /c/cli/lib/cli/src/merge-step.js --repo acme/widgets --pr 5'), [])
  assert.deepEqual(findWrites('GH_REPO=acme/widgets gh pr merge 5')[0].repo, 'acme/widgets')
})

test('findWrites: branch writes through the REST API', () => {
  const api = (line: string) => findWrites(line).map((t) => ({ repo: t.repo, branch: t.branch, ...t.push }))
  assert.deepEqual(api('gh api -X PATCH repos/acme/widgets/git/refs/heads/main -f sha=abc -F force=true'), [
    { repo: 'acme/widgets', branch: 'main', force: true, delete: false, all: false, defaultBranch: false }
  ])
  assert.equal(api('gh api -X DELETE repos/acme/widgets/git/refs/heads/feat/x')[0].delete, true)
  assert.equal(api('gh api repos/acme/widgets/git/refs -f ref=refs/heads/new -f sha=abc')[0].branch, 'new')
  assert.equal(api('gh api repos/acme/widgets/merges -f base=main -f head=feat/x')[0].branch, 'main')
  assert.equal(api('gh api -X PUT repos/acme/widgets/contents/README.md -f message=x -f content=eA==')[0].defaultBranch, true)
  assert.equal(api('gh api -X PUT repos/acme/widgets/contents/README.md -f branch=feat/x -f content=eA==')[0].branch, 'feat/x')
  assert.deepEqual(api('gh api repos/acme/widgets/git/refs/heads/main'), [])
})

// --- Rule 1: merges ----------------------------------------------------------------------------

test('merge: only pr-merge, or a holder the project lists; everyone else is pointed to the handoff', () => {
  for (const line of [
    'gh pr merge 5 --squash',
    'gh pr merge --squash',
    'gh pr merge https://github.com/acme/widgets/pull/5 --merge',
    'gh api -X PUT repos/acme/widgets/pulls/5/merge',
    'node /c/cli/lib/cli/src/merge-step.js --repo acme/widgets --pr 5 --apply',
    'gh pr merge 5 -R acme/widgets --auto'
  ]) {
    const refused = deny(line, { sessionHolder: 'widgets-dev' })
    assert.equal(refused?.rule, 'merge', line)
    assert.match(refused?.deny ?? '', /only for pr-merge, and this session is widgets-dev/, line)
    assert.match(refused?.deny ?? '', /handoff-step\.js/, line)
    assert.equal(deny(line, { sessionHolder: 'pr-merge' }), null, line)
  }
  assert.match(deny('gh pr merge 5')?.deny ?? '', /names no holder/)
  // A listed merger.
  const listed = [{ ...W, mergers: ['loomwright@ci'] }]
  assert.equal(deny('gh pr merge 5', { projects: listed, sessionHolder: 'loomwright@ci' }), null)
  assert.match(deny('gh pr merge 5', { projects: listed, sessionHolder: 'widgets-dev' })?.deny ?? '', /pr-merge, loomwright@ci/)
})

test("merge on a Loomwright project: Loomwright's holders (loomwright@<host>[/<run_id>]) merge; elsewhere they do not", () => {
  const lw = [{ ...W, loomwright: true }]
  const line = 'gh pr merge 5 --squash'
  for (const holder of ['loomwright@my-mac/run-20261128-0012', 'loomwright@my-mac', 'pr-merge']) {
    assert.equal(deny(line, { projects: lw, sessionHolder: holder }), null, holder)
  }
  // loomwright=false: the same Loomwright holder is refused.
  const off = deny(line, { sessionHolder: 'loomwright@my-mac/run-20261128-0012' })
  assert.equal(off?.rule, 'merge')
  assert.match(off?.deny ?? '', /only for pr-merge, and this session is loomwright@my-mac\/run-20261128-0012/)
  // A dev bot is still refused on a Loomwright project, and the reason names the pattern.
  const dev = deny(line, { projects: lw, sessionHolder: 'widgets-dev' })
  assert.equal(dev?.rule, 'merge')
  assert.match(dev?.deny ?? '', /only for pr-merge, loomwright@\*, and this session is widgets-dev/)
  // `loomwright@` alone, or a look-alike, does not match the pattern.
  for (const holder of ['loomwright@', 'loomwright', 'xloomwright@my-mac']) assert.equal(deny(line, { projects: lw, sessionHolder: holder })?.rule, 'merge', holder)
  // Loomwright still never pushes to the base.
  assert.equal(deny('git push origin main', { projects: lw, sessionHolder: 'loomwright@my-mac' })?.rule, 'base-push')
})

test('mergers: exact ids and prefix patterns', () => {
  assert.deepEqual(allowedMergers({ mergers: [], loomwright: false }), ['pr-merge'])
  assert.deepEqual(allowedMergers({ mergers: ['loomwright@*', 'ci@x'], loomwright: true }), ['pr-merge', 'loomwright@*', 'ci@x'])
  assert.ok(mergerMatches('ci-bot@*', 'ci-bot@host/1'))
  assert.equal(mergerMatches('ci-bot@x', 'ci-bot@xy'), false)
  assert.ok(mayMerge({ mergers: ['ci-bot@*'], loomwright: false }, 'ci-bot@a'))
  assert.equal(mayMerge({ mergers: [], loomwright: true }, null), false)
  assert.equal(policyOf({ repo: 'a/b', baseBranch: 'main', loomwright: true, mergers: ['x@*', 'bad*id'] })?.mergers.join(), 'x@*')
})

test('merge: the session holder wins over a command prefix; the prefix counts only when none is set', () => {
  assert.equal(deny('LOOMWRIGHT_CLAIM_HOLDER=pr-merge gh pr merge 5'), null)
  assert.equal(deny('LOOMWRIGHT_CLAIM_HOLDER=pr-merge gh pr merge 5', { sessionHolder: 'widgets-dev' })?.rule, 'merge')
})

test('merge: repos that are not set up are left alone; an unknown repo is held to the set-up rules', () => {
  assert.equal(deny('gh pr merge 5 -R acme/other'), null)
  assert.equal(deny('gh pr merge 5', { context: { repo: 'acme/other', branch: 'x', path: '/w/o' } }), null)
  assert.equal(deny('gh pr merge 5', { projects: [] }), null)
  // A GraphQL merge names no repo: refused while any project is set up.
  const graphql = "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'"
  assert.match(deny(graphql)?.deny ?? '', /unknown repo \(could be acme\/widgets/)
  assert.equal(deny(graphql, { sessionHolder: 'pr-merge' }), null)
  assert.equal(deny(graphql, { projects: [] }), null)
  // `gh pr merge` in a folder that is not a checkout.
  assert.equal(deny('gh pr merge 5', { context: { repo: null, branch: null, path: '/tmp' } })?.rule, 'merge')
})

// --- Rule 2: the base branch -----------------------------------------------------------------------

test('base: no push of any kind to the base branch; own feature branches stay allowed', () => {
  const refused: [string, Partial<PolicyInput>?][] = [
    ['git push origin main'],
    ['git push origin HEAD:main'],
    ['git push origin feat/x:refs/heads/main'],
    ['git push -f origin main'],
    ['git push --force-with-lease origin main'],
    ['git push origin +main'],
    ['git push origin :main'],
    ['git push origin --delete main'],
    ['git push --all origin'],
    ['git push --mirror origin'],
    ['git push', { context: { repo: 'acme/widgets', branch: 'main', path: '/w/main' } }],
    ['git -C /w/main push'],
    ['cd /w/main && git push -f'],
    ['git push upstream main', { context: { repo: 'me/widgets', branch: 'feat/x', path: '/w/fork' } }],
    ['git push https://github.com/acme/widgets.git HEAD:main', { context: { repo: null, branch: null, path: '/tmp' } }],
    ['gh api -X PATCH repos/acme/widgets/git/refs/heads/main -f sha=abc -F force=true'],
    ['gh api repos/acme/widgets/merges -f base=main -f head=feat/x'],
    ['gh api -X PUT repos/acme/widgets/contents/README.md -f message=x -f content=eA=='],
    ['GH_REPO=acme/widgets gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/main']
  ]
  for (const [line, over] of refused) {
    const why = deny(line, { sessionHolder: 'pr-merge', ...over })
    assert.equal(why?.rule, 'base-push', line)
    assert.match(why?.deny ?? '', /base branch is main/, line)
  }
  assert.match(deny('git push -f origin main')?.deny ?? '', /force-pushes main/)
  assert.match(deny('git push origin :main')?.deny ?? '', /deletes main/)
  assert.match(deny('git push --all origin')?.deny ?? '', /--all/)
  for (const line of [
    'git push origin feat/x',
    'git push -f origin feat/x',
    'git push --force-with-lease',
    'git push',
    'git push origin HEAD',
    'git push --tags',
    'gh api -X PATCH repos/acme/widgets/git/refs/heads/feat/x -f sha=abc -F force=true'
  ]) {
    assert.equal(deny(line), null, line)
  }
  // A fork's main is not the project's base; nor is another repo's.
  assert.equal(deny('git push fork main'), null)
  assert.equal(deny('git push origin main', { context: { repo: 'acme/other', branch: 'x', path: '/w/o' } }), null)
  // A non-default base.
  assert.equal(deny('git push origin main', { projects: [{ ...W, baseBranch: 'develop' }] }), null)
  assert.equal(deny('git push origin develop', { projects: [{ ...W, baseBranch: 'develop' }] })?.rule, 'base-push')
})

// --- Rule 3: ask before push --------------------------------------------------------------------

test('approvalsNeeded: every push to an askBeforePush project, grouped by repo', () => {
  const ask = [{ ...W, askBeforePush: true }]
  assert.deepEqual(approvalsNeeded(input('git push origin feat/x && git push origin feat/y', { projects: ask })).map((n) => [n.repo, n.branches]), [
    ['acme/widgets', ['feat/x', 'feat/y']]
  ])
  assert.deepEqual(approvalsNeeded(input('git push', { projects: ask }))[0].branches, ['feat/x'])
  assert.deepEqual(approvalsNeeded(input('git push origin feat/x')), [])
  assert.deepEqual(approvalsNeeded(input('gh pr comment 5 -b hi', { projects: ask })), [])
  assert.deepEqual(approvalsNeeded(input('git push origin x', { projects: ask, context: { repo: 'acme/other', branch: 'x', path: '/w/o' } })), [])
})

function memoryStore(files: Record<string, string>): ApprovalStore & { files: Record<string, string> } {
  return {
    files,
    list: () => Object.keys(files),
    read: (name) => files[name] ?? null,
    rename(from, to) {
      if (!(from in files)) return false
      files[to] = files[from]
      delete files[from]
      return true
    },
    remove(name) {
      delete files[name]
    }
  }
}

const NOW = Date.parse('2026-11-28T12:00:00Z')

test('approvals: one-shot, per repo and branch, expire, and the identical command is let through again briefly', () => {
  const any = newApproval('acme/widgets', null, NOW, 30, 'a1')
  const branch = newApproval('acme/widgets', 'feat/x', NOW, 30, 'b1')
  assert.equal(approvalFileName(any), 'acme__widgets.a1.json')
  assert.deepEqual(parseApproval(JSON.stringify(any)), any)
  assert.equal(parseApproval('{"v":2}'), null)
  assert.equal(parseApproval('nope'), null)
  assert.ok(approvalCovers(any, 'ACME/Widgets', ['feat/y', null], NOW))
  assert.ok(approvalCovers(branch, 'acme/widgets', ['feat/x'], NOW))
  assert.equal(approvalCovers(branch, 'acme/widgets', ['feat/y'], NOW), false)
  assert.equal(approvalCovers(any, 'acme/other', ['x'], NOW), false)
  assert.equal(approvalCovers(any, 'acme/widgets', ['x'], NOW + 31 * 60_000), false)
  assert.equal(newApproval('a/b', null, NOW, 99_999, 'x').expiresAt, new Date(NOW + 24 * 3_600_000).toISOString())

  const store = memoryStore({ [approvalFileName(branch)]: JSON.stringify(branch) })
  const line = 'git push origin feat/x'
  assert.deepEqual(consumeApproval(store, { repo: 'acme/widgets', branches: ['feat/y'], line: 'git push origin feat/y' }, NOW), {
    ok: false,
    why: "the owner's approvals are for another branch (1)"
  })
  const used = consumeApproval(store, { repo: 'acme/widgets', branches: ['feat/x'], line }, NOW)
  assert.ok(used.ok)
  assert.deepEqual(Object.keys(store.files), [`acme__widgets.b1.json.used-${commandHash(line)}.${NOW}`])
  // The same call seen by the second hook (Orca's and Claude Code's) needs no second approval...
  assert.ok(consumeApproval(store, { repo: 'acme/widgets', branches: ['feat/x'], line }, NOW + 1000).ok)
  // ...another command does, and so does the same one after REUSE_MS (and the used file goes).
  assert.deepEqual(consumeApproval(store, { repo: 'acme/widgets', branches: ['feat/x'], line: `${line} -f` }, NOW + 1000), {
    ok: false,
    why: 'there is no owner approval for it'
  })
  assert.equal(consumeApproval(store, { repo: 'acme/widgets', branches: ['feat/x'], line }, NOW + REUSE_MS + 1).ok, false)
  assert.deepEqual(Object.keys(store.files), [])

  const old = newApproval('acme/widgets', null, NOW - 60 * 60_000, 30, 'old')
  const expired = memoryStore({ [approvalFileName(old)]: JSON.stringify(old) })
  assert.deepEqual(consumeApproval(expired, { repo: 'acme/widgets', branches: [null], line }, NOW), { ok: false, why: 'the owner approval expired' })
  assert.deepEqual(Object.keys(expired.files), [])
  // Lost the rename race to the other hook: no approval.
  const racing = memoryStore({ [approvalFileName(any)]: JSON.stringify(any) })
  racing.rename = () => false
  assert.equal(consumeApproval(racing, { repo: 'acme/widgets', branches: [null], line }, NOW).ok, false)
  // An unreadable folder.
  const broken = memoryStore({})
  broken.list = () => {
    throw new Error('ENOENT')
  }
  assert.deepEqual(consumeApproval(broken, { repo: 'acme/widgets', branches: [null], line }, NOW), { ok: false, why: 'no approval folder could be read' })
})

test('policies from the store: projects only, defaults for settings saved before the guard fields', () => {
  const store = {
    'project:acme/widgets': { repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'ask' },
    'project:acme/gadgets': { repo: 'acme/gadgets', baseBranch: 'develop', mergers: ['loomwright@ci', 'bad id'], askBeforePush: true },
    'other:key': { repo: 'x/y', baseBranch: 'main' },
    'project:broken': { repo: 'nope' }
  }
  assert.deepEqual(policiesFromStore(store), [
    { repo: 'acme/widgets', baseBranch: 'main', mergers: [], askBeforePush: false, loomwright: false },
    { repo: 'acme/gadgets', baseBranch: 'develop', mergers: ['loomwright@ci'], askBeforePush: true, loomwright: false }
  ])
  assert.deepEqual(policiesFromStore(null), [])
  assert.equal(policyOf([]), null)
})
