// Which commands the guard reads as PR writes, and when it refuses them.
import { assert, test } from 'orca/testing'
import { isoSeconds } from './claim'
import { decide, findWrites, splitCommands, type GuardInput, type IndexedClaim } from './guard'

const NOW = Date.parse('2026-11-28T12:00:00Z')
const claim = (over: Partial<IndexedClaim['claim']> = {}, entry: Partial<IndexedClaim> = {}): IndexedClaim => ({
  repo: 'acme/widgets',
  pr: 42,
  branch: 'feat/x',
  title: 'X',
  ...entry,
  claim: {
    holder: 'loomwright@ci',
    kind: 'loomwright',
    leaseUntil: isoSeconds(NOW + 10 * 60_000),
    commentId: 1,
    createdAt: '',
    author: '',
    ...over
  }
})

function input(line: string, over: Partial<GuardInput> = {}): GuardInput {
  return {
    line,
    context: { repo: 'acme/widgets', branch: 'feat/x', path: '/w/x' },
    contextOfPath: (path) =>
      path.startsWith('/w/other') ? { repo: 'acme/other', branch: 'main', path: '/w/other' } : null,
    claims: [claim()],
    localHolder: 'orca-bot@mac',
    now: NOW,
    ...over
  }
}

test('splits command lines and honours quotes', () => {
  assert.deepEqual(splitCommands(`cd /a && gh pr comment 4 -b "a && b" ; git push`), [
    ['cd', '/a'],
    ['gh', 'pr', 'comment', '4', '-b', 'a && b'],
    ['git', 'push']
  ])
})

test('finds gh pr writes with their target', () => {
  const [merge] = findWrites('gh pr merge 42 --squash --delete-branch')
  assert.equal(merge.pr, 42)
  assert.equal(merge.repo, null)
  const [byUrl] = findWrites('gh pr review https://github.com/acme/widgets/pull/42 --approve')
  assert.equal(byUrl.repo, 'acme/widgets')
  assert.equal(byUrl.pr, 42)
  const [withRepo] = findWrites('gh pr comment -R acme/widgets -b "hi" 42')
  assert.equal(withRepo.repo, 'acme/widgets')
  assert.equal(withRepo.pr, 42)
  const [byBranch] = findWrites('gh pr edit feat/x --add-label bug')
  assert.equal(byBranch.branch, 'feat/x')
  const [current] = findWrites('gh pr ready')
  assert.equal(current.pr, null)
  assert.equal(current.branch, null)
  assert.deepEqual(findWrites('gh pr view 42 && gh pr list && gh pr checks 42 && gh pr diff 42'), [])
})

test('finds gh api writes to a PR, not reads', () => {
  const [post] = findWrites(`gh api repos/acme/widgets/issues/42/comments -f body='x'`)
  assert.equal(post.repo, 'acme/widgets')
  assert.equal(post.pr, 42)
  const [merge] = findWrites('gh api -X PUT repos/acme/widgets/pulls/42/merge')
  assert.equal(merge.pr, 42)
  const [placeholder] = findWrites('gh api --method PATCH repos/{owner}/{repo}/pulls/42 -f title=t')
  assert.equal(placeholder.repo, null)
  assert.deepEqual(findWrites('gh api repos/acme/widgets/pulls/42/comments'), [])
  assert.deepEqual(findWrites('gh api -X POST repos/acme/widgets/issues'), [])
})

test('finds git push and its destination branch', () => {
  assert.equal(findWrites('git push')[0].branch, null)
  assert.equal(findWrites('git push -u origin HEAD')[0].branch, null)
  assert.equal(findWrites('git push origin feat/x')[0].branch, 'feat/x')
  assert.equal(findWrites('git push --force-with-lease origin local:refs/heads/feat/x')[0].branch, 'feat/x')
  assert.equal(findWrites('git push origin +feat/x')[0].branch, 'feat/x')
  assert.equal(findWrites('git -C /w/other push')[0].cwd, '/w/other')
  assert.deepEqual(findWrites('git pull && git status'), [])
})

test('refuses a write to a PR someone else holds', () => {
  for (const line of [
    'gh pr merge 42 --squash',
    'gh pr comment https://github.com/acme/widgets/pull/42 -b hi',
    'gh pr review --approve',
    'git push',
    'git push origin feat/x',
    'gh api -X PUT repos/acme/widgets/pulls/42/merge'
  ]) {
    const decision = decide(input(line))
    assert.ok(decision, `expected a deny for: ${line}`)
    assert.match(decision.deny, /acme\/widgets#42 is claimed by loomwright@ci \(loomwright\)/)
  }
})

test('lets through reads, other PRs, other repos and expired claims', () => {
  assert.equal(decide(input('gh pr view 42')), null)
  assert.equal(decide(input('gh pr merge 43')), null)
  assert.equal(decide(input('gh pr merge 42 -R acme/other')), null)
  assert.equal(decide(input('git push origin main')), null)
  assert.equal(decide(input('cd /w/other && git push')), null)
  assert.equal(decide(input('gh pr merge 42', { now: NOW + 11 * 60_000 })), null)
})

test('lets the holder through: this Orca, or a command that declares the holder', () => {
  assert.equal(decide(input('gh pr merge 42', { localHolder: 'loomwright@ci' })), null)
  assert.equal(decide(input('LOOMWRIGHT_CLAIM_HOLDER=loomwright@ci gh pr merge 42')), null)
  assert.ok(decide(input('LOOMWRIGHT_CLAIM_HOLDER=someone-else gh pr merge 42')))
})

test('never blocks the claim protocol itself', () => {
  const line = `gh api repos/acme/widgets/issues/42/comments -f body='<!-- loomwright-claim v1 holder=a kind=orca-bot lease_until=2026-11-28T12:30:00Z -->'`
  assert.equal(decide(input(line)), null)
})

test('a cd or -C outside every workspace is unknown, not the agent\'s own workspace', () => {
  // The agent's workspace is acme/widgets on feat/x; the push happens in an unknown clone.
  const elsewhere = input('cd /tmp/clone && git push origin feat/x', {
    context: { repo: 'acme/other', branch: 'main', path: '/w/other' }
  })
  assert.ok(decide(elsewhere), 'branch matched across watched repos')
  assert.ok(decide(input('git -C /tmp/clone push origin feat/x', { context: { repo: 'acme/other', branch: 'main', path: '/w/other' } })))
  // A relative cd stays inside the agent's workspace.
  assert.equal(decide(input('cd sub && git push origin feat/x', { context: { repo: 'acme/other', branch: 'main', path: '/w/other' } })), null)
})

test('a GitHub URL remote names the repo for git push', () => {
  const [push] = findWrites('git push https://github.com/acme/widgets.git feat/x')
  assert.equal(push.repo, 'acme/widgets')
  assert.equal(findWrites('git push git@github.com:acme/widgets.git HEAD:feat/x')[0].repo, 'acme/widgets')
  assert.ok(decide(input('git push https://github.com/acme/widgets.git feat/x', { context: { repo: null, branch: null, path: null } })))
  assert.equal(decide(input('git push https://github.com/acme/other.git feat/x')), null)
})

test('a branch whose name contains loomwright-claim is still guarded', () => {
  const claims = [claim({}, { branch: 'loomwright-claim-hook-test-1' })]
  assert.ok(decide(input('git -C /tmp/clone push origin loomwright-claim-hook-test-1', { claims })))
})

test('an unknown repo matches the PR number in any watched repo', () => {
  const decision = decide(input('gh pr merge 42', { context: { repo: null, branch: null, path: null } }))
  assert.ok(decision)
  assert.equal(decide(input('git push', { context: { repo: null, branch: null, path: null } })), null)
})

test("merge-step --apply is a write to its PR: the holder's own merge goes, nobody else's", () => {
  const line = 'node /c/loomwright-orca/cli/lib/cli/src/merge-step.js --repo acme/widgets --pr 42 --apply'
  const [target] = findWrites(line)
  assert.equal(target.tool, 'merge-step')
  assert.equal(target.repo, 'acme/widgets')
  assert.equal(target.pr, 42)
  // Without --apply it only reads; another PR's number is another PR.
  assert.deepEqual(findWrites(line.replace(' --apply', '')), [])
  assert.equal(findWrites('node merge-step.js --repo=acme/widgets --pr=42 --apply')[0].pr, 42)
  const held = [claim({ holder: 'pr-merge', kind: 'orca-bot' })]
  assert.ok(decide(input(line, { claims: held })), 'a session that is not pr-merge is refused')
  assert.equal(decide(input(`LOOMWRIGHT_CLAIM_HOLDER=pr-merge ${line}`, { claims: held })), null)
  assert.equal(decide(input(line, { claims: held, localHolder: 'pr-merge' })), null)
  assert.ok(decide(input(`LOOMWRIGHT_CLAIM_HOLDER=pr-merge ${line}`)), 'pr-merge may not merge a PR the dev bot holds')
  assert.equal(decide(input(line.replace('--pr 42', '--pr 43'), { claims: held })), null)
  assert.equal(findWrites('/usr/local/bin/node ./merge-step.js --pr 1 --repo a/b --apply')[0].tool, 'merge-step')
})
