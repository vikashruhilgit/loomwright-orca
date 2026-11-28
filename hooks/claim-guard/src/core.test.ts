// The Claude Code hook's decisions, over a fake GitHub and fake git checkouts. Which commands are
// writes is src/guard.test.ts's job; this covers what the hook adds: reading claims itself,
// the session holder, failing closed, and the deny output Claude Code honours.
import { assert, test } from 'orca/testing'
import { claimCommentBody, isoSeconds, type IssueComment } from '../../../src/claim'
import type { CommandContext } from '../../../src/guard'
import { approvalFileName, newApproval, type ApprovalStore } from '../../../src/policy'
import { guardPaths } from '../../../src/settings-guard'
import { cached, DEFAULT_OWNERS, denyOutput, evaluate, ownedBy, parseOwners, type CacheStore, type HookDeps, type LabeledPr } from './core'

const NOW = Date.parse('2026-11-28T12:00:00Z')
const REPO = 'acme/widgets'

type World = {
  checkouts: Record<string, CommandContext>
  labeled: Record<string, LabeledPr[]>
  comments: Record<string, IssueComment[]>
  calls: string[]
  fail?: string
}

function marker(holder: string, minutes = 10, id = 1, association = 'OWNER'): IssueComment {
  return {
    id,
    body: claimCommentBody({ holder, kind: 'loomwright', leaseUntil: isoSeconds(NOW + minutes * 60_000) }),
    createdAt: new Date(NOW - 60_000).toISOString(),
    author: 'someone',
    authorAssociation: association
  }
}

function world(over: Partial<World> = {}): World {
  return {
    checkouts: {
      '/w/x': { repo: REPO, branch: 'feat/x', path: '/w/x' },
      '/w/other': { repo: 'acme/other', branch: 'main', path: '/w/other' },
      // Relative dirs reach gitContext joined, not normalised; git resolves the `..` itself.
      '/w/x/../other': { repo: 'acme/other', branch: 'main', path: '/w/x/../other' }
    },
    labeled: { [REPO]: [{ number: 42, title: 'X', headRefName: 'feat/x' }] },
    comments: { [`${REPO}#42`]: [marker('loomwright@ci')] },
    calls: [],
    ...over
  }
}

function deps(w: World, holder: string | null = null, owners: readonly string[] = ['acme']): HookDeps {
  return {
    async gitContext(path) {
      w.calls.push(`git ${path}`)
      return w.checkouts[path] ?? null
    },
    async labeledPrs(repo) {
      w.calls.push(`pulls ${repo}`)
      if (w.fail) throw new Error(w.fail)
      return w.labeled[repo] ?? []
    },
    async comments(repo, pr) {
      w.calls.push(`comments ${repo}#${pr}`)
      if (w.fail) throw new Error(w.fail)
      return w.comments[`${repo}#${pr}`] ?? []
    },
    holder,
    owners,
    now: () => NOW
  }
}

const bash = (command: string, cwd = '/w/x') => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd })

test('a command that writes no PR is allowed without touching GitHub or git', async () => {
  const w = world()
  for (const command of ['ls -la', 'gh pr view 42', 'gh api repos/acme/widgets/pulls/42', 'git status']) {
    const result = await evaluate(bash(command), deps(w))
    assert.equal(result.decision, 'allow', command)
  }
  assert.deepEqual(w.calls, [])
  assert.equal((await evaluate({ tool_name: 'Read', tool_input: { file_path: '/x' } }, deps(w))).decision, 'allow')
})

test("refuses a comment and a push to a PR someone else holds", async () => {
  for (const command of ['gh pr comment 42 -b hi', 'git push', 'git push origin feat/x', 'gh pr merge --squash']) {
    const result = await evaluate(bash(command), deps(world()))
    assert.equal(result.decision, 'deny', command)
    if (result.decision === 'deny') {
      assert.match(result.reason, /acme\/widgets#42 is claimed by loomwright@ci/)
      assert.match(result.reason, /LOOMWRIGHT_CLAIM_HOLDER=loomwright@ci/)
    }
  }
})

test('the session holder, or a declared holder prefix, may write to its own claim', async () => {
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), deps(world(), 'loomwright@ci'))).decision, 'allow')
  assert.equal(
    (await evaluate(bash('LOOMWRIGHT_CLAIM_HOLDER=loomwright@ci gh pr comment 42 -b hi'), deps(world()))).decision,
    'allow'
  )
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), deps(world(), 'orca-bot@mac'))).decision, 'deny')
})

test('allowed once the claim is released or expired, or when no one trusted holds it', async () => {
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), deps(world({ comments: {} })))).decision, 'allow')
  const expired = world({ comments: { [`${REPO}#42`]: [marker('loomwright@ci', -1)] } })
  assert.equal((await evaluate(bash('git push'), deps(expired))).decision, 'allow')
  const drive = world({ comments: { [`${REPO}#42`]: [marker('passer-by', 10, 1, 'NONE')] } })
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), deps(drive))).decision, 'allow')
})

test('reads an unlabeled PR the command names: the marker, not the label, is the claim', async () => {
  const w = world({ labeled: {}, comments: { [`${REPO}#7`]: [marker('loomwright@ci')] } })
  assert.equal((await evaluate(bash('gh pr comment 7 -b hi'), deps(w))).decision, 'deny')
  assert.ok(w.calls.includes(`comments ${REPO}#7`))
})

test('follows -R, PR URLs, cd and git -C to the repo they name', async () => {
  const other = world({
    labeled: { 'acme/other': [{ number: 5, title: 'O', headRefName: 'main' }] },
    comments: { 'acme/other#5': [marker('loomwright@ci')] }
  })
  assert.equal((await evaluate(bash('gh pr comment 5 -R acme/other -b hi'), deps(other))).decision, 'deny')
  assert.equal(
    (await evaluate(bash('gh pr review https://github.com/acme/other/pull/5 --approve'), deps(other))).decision,
    'deny'
  )
  assert.equal((await evaluate(bash('cd /w/other && git push'), deps(other))).decision, 'deny')
  assert.equal((await evaluate(bash('git -C ../other push'), deps(other))).decision, 'deny')
  // #42 in acme/widgets is not touched by a write to acme/other.
  assert.equal((await evaluate(bash('gh pr comment 42 -R acme/other -b hi'), deps(world()))).decision, 'allow')
})

test('a write with no GitHub repo in sight is allowed: there is no claim to read', async () => {
  const w = world()
  assert.equal((await evaluate(bash('git push', '/not/a/checkout'), deps(w))).decision, 'allow')
  assert.ok(!w.calls.some((call) => call.startsWith('pulls')))
})

test('fails closed: a PR write whose claims cannot be read is refused', async () => {
  const result = await evaluate(bash('gh pr comment 42 -b hi'), deps(world({ fail: 'HTTP 502' })))
  assert.equal(result.decision, 'deny')
  if (result.decision === 'deny') {
    assert.match(result.reason, /could not read PR claims \(HTTP 502\)/)
    assert.match(result.reason, /fails closed/)
  }
  // ...but a non-write never reads GitHub, so an outage does not stop it.
  assert.equal((await evaluate(bash('git status'), deps(world({ fail: 'HTTP 502' })))).decision, 'allow')
})

test("the claim protocol's own marker writes are never refused", async () => {
  const body = claimCommentBody({ holder: 'orca-bot@mac', kind: 'orca-bot', leaseUntil: isoSeconds(NOW) })
  const command = `gh api -X POST repos/acme/widgets/issues/42/comments -f body='${body}'`
  assert.equal((await evaluate(bash(command), deps(world()))).decision, 'allow')
})

test('deny output is the PreToolUse shape Claude Code honours, not {"ok": false}', () => {
  const out = JSON.parse(denyOutput('no'))
  assert.deepEqual(out, {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' }
  })
  assert.equal('ok' in out, false)
})

test('cache: reuses a fresh entry, refetches a stale one, never caches an error', async () => {
  const entries = new Map<string, { at: number; value: unknown }>()
  const store: CacheStore = { read: (k) => entries.get(k) ?? null, write: (k, e) => void entries.set(k, e) }
  let fetches = 0
  const fetch = async () => ++fetches
  assert.equal(await cached(store, 'k', 15_000, NOW, fetch), 1)
  assert.equal(await cached(store, 'k', 15_000, NOW + 14_000, fetch), 1)
  assert.equal(await cached(store, 'k', 15_000, NOW + 15_000, fetch), 2)
  assert.equal(await cached(store, 'k', 0, NOW + 15_000, fetch), 3)
  await cached(store, 'bad', 15_000, NOW, async () => {
    throw new Error('x')
  }).catch(() => undefined)
  assert.equal(entries.has('bad'), false)
})

test('owners: default vikashruhilgit, LOOMWRIGHT_CLAIM_OWNERS overrides, matched case-insensitively', () => {
  assert.deepEqual(DEFAULT_OWNERS, ['vikashruhilgit'])
  assert.deepEqual(parseOwners(undefined), ['vikashruhilgit'])
  assert.deepEqual(parseOwners('  '), ['vikashruhilgit'])
  assert.deepEqual(parseOwners('acme, VikashRuhilGit other'), ['acme', 'VikashRuhilGit', 'other'])
  assert.equal(ownedBy(['vikashruhilgit'], 'VikashRuhilGit/studio-sandbox'), true)
  assert.equal(ownedBy(['vikashruhilgit'], 'vendsy/hub'), false)
  assert.equal(ownedBy(['vikashruhilgit'], null), false)
})

test("scope: another owner's PR write or push is allowed without any GitHub call, even mid-outage", async () => {
  // acme/widgets#42 is claimed by someone else and GitHub is down; the guard only covers vikashruhilgit.
  const w = world({ fail: 'HTTP 502' })
  for (const command of [
    'gh pr comment 42 -b hi',
    'git push',
    'git push origin feat/x',
    'gh pr merge 42 -R acme/widgets --squash',
    'gh pr review https://github.com/acme/widgets/pull/42 --approve',
    'git push https://github.com/acme/widgets.git HEAD:feat/x',
    'gh api -X POST repos/acme/widgets/issues/42/comments -f body=hi'
  ]) {
    const result = await evaluate(bash(command), deps(w, null, DEFAULT_OWNERS))
    assert.equal(result.decision, 'allow', command)
  }
  assert.deepEqual(w.calls.filter((call) => !call.startsWith('git ')), [], 'never calls GitHub')
})

test('scope: a write whose repo cannot be resolved is allowed without a GitHub call', async () => {
  const w = world({ fail: 'HTTP 502' })
  for (const command of ['gh pr comment 42 -b hi', 'git push origin main']) {
    const result = await evaluate(bash(command, '/not/a/checkout'), deps(w, null, DEFAULT_OWNERS))
    assert.equal(result.decision, 'allow', command)
  }
  assert.deepEqual(w.calls.filter((call) => !call.startsWith('git ')), [])
})

test('scope: an owned repo is guarded and an out-of-scope write in the same command is skipped', async () => {
  const ours = 'vikashruhilgit/studio-sandbox'
  const w = world({
    checkouts: { '/w/x': { repo: ours, branch: 'feat/x', path: '/w/x' } },
    labeled: { [ours]: [{ number: 42, title: 'X', headRefName: 'feat/x' }] },
    comments: { [`${ours}#42`]: [marker('loomwright@ci')] }
  })
  const owned = deps(w, null, DEFAULT_OWNERS)
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), owned)).decision, 'deny')
  assert.equal((await evaluate(bash('git push'), owned)).decision, 'deny')
  // Same PR number in a foreign repo: not matched against our claim, and not read.
  w.calls.length = 0
  assert.equal((await evaluate(bash('gh pr comment 42 -R acme/widgets -b hi'), owned)).decision, 'allow')
  assert.ok(!w.calls.some((call) => call.includes('acme/widgets')))
  // Unresolvable repo next to an owned write: the owned write still decides.
  assert.equal((await evaluate(bash('cd /nowhere && gh pr comment 42 -b x; cd /w/x && git push'), owned)).decision, 'deny')
  assert.equal((await evaluate(bash('cd /nowhere && gh pr comment 42 -b x'), owned)).decision, 'allow')
  // Outage on an owned repo still fails closed.
  w.fail = 'HTTP 502'
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), owned)).decision, 'deny')
})

test('settings store: agent writes are refused on Bash and the file tools, in any repo, without GitHub', async () => {
  const store = '/Users/me/Library/Application Support/orca/plugins-data/local.loomwright-orca/storage.json'
  const w = world({ fail: 'HTTP 502' })
  for (const payload of [
    { tool_name: 'Write', tool_input: { file_path: store, content: '{}' } },
    { tool_name: 'Edit', tool_input: { file_path: store, old_string: '"ask"', new_string: '"auto-when-green"' } },
    bash(`echo '{}' > '${store}'`)
  ]) {
    const result = await evaluate(payload, deps(w, 'loomwright@ci', DEFAULT_OWNERS))
    assert.equal(result.decision, 'deny', JSON.stringify(payload))
    if (result.decision === 'deny') assert.match(result.reason, /Loomwright settings guard/)
  }
  assert.equal((await evaluate(bash(`cat '${store}'`), deps(w))).decision, 'allow')
  assert.equal((await evaluate({ tool_name: 'Write', tool_input: { file_path: '/w/x/a.md', content: store } }, deps(w))).decision, 'allow')
  assert.deepEqual(w.calls, [])
})

// --- Project policy (docs/GUARD.md) -----------------------------------------------------------------

function policyDeps(w: World, over: Partial<HookDeps> = {}, files: Record<string, string> = {}): HookDeps {
  const approvals: ApprovalStore = {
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
  return {
    ...deps(w),
    projects: () => [{ repo: REPO, baseBranch: 'main', mergers: [], askBeforePush: false, loomwright: false }],
    remoteRepo: async (_path, remote) => (remote === 'upstream' ? REPO : null),
    approvals,
    ...over
  }
}

test('policy: merges only by pr-merge (session env), decided before any claim read', async () => {
  const w = world({ comments: {}, labeled: {} })
  const refused = await evaluate(bash('gh pr merge 42 --squash'), policyDeps(w, { holder: 'widgets-dev' }))
  assert.equal(refused.decision, 'deny')
  if (refused.decision === 'deny') assert.match(refused.reason, /only for pr-merge, and this session is widgets-dev/)
  assert.deepEqual(w.calls.filter((c) => !c.startsWith('git')), [])
  // A command prefix does not override the session's own holder.
  assert.equal((await evaluate(bash('LOOMWRIGHT_CLAIM_HOLDER=pr-merge gh pr merge 42'), policyDeps(w, { holder: 'widgets-dev' }))).decision, 'deny')
  // pr-merge goes on to the claim check (free here) and through.
  assert.equal((await evaluate(bash('gh pr merge 42 --squash'), policyDeps(w, { holder: 'pr-merge' }))).decision, 'allow')
  // With no session holder the prefix is the identity.
  assert.equal((await evaluate(bash('LOOMWRIGHT_CLAIM_HOLDER=pr-merge gh pr merge 42'), policyDeps(w))).decision, 'allow')
})

test('policy: no push to the base branch, even by pr-merge, through any remote; feature branches pass', async () => {
  const w = world({ comments: {}, labeled: {} })
  for (const command of ['git push origin main', 'git push -f origin HEAD:main', 'git push upstream main', 'git push --mirror origin']) {
    const result = await evaluate(bash(command), policyDeps(w, { holder: 'pr-merge' }))
    assert.equal(result.decision, 'deny', command)
    if (result.decision === 'deny') assert.match(result.reason, /base branch is main/, command)
  }
  assert.equal((await evaluate(bash('git push -f origin feat/x'), policyDeps(w))).decision, 'allow')
})

test('policy: a force push to a PR someone else holds is refused by the claim', async () => {
  const w = world()
  const result = await evaluate(bash('git push --force-with-lease origin feat/x'), policyDeps(w, { holder: 'widgets-dev' }))
  assert.equal(result.decision, 'deny')
  if (result.decision === 'deny') assert.match(result.reason, /claimed by loomwright@ci/)
})

test('policy: set-up projects outside LOOMWRIGHT_CLAIM_OWNERS get their claims read too', async () => {
  const w = world()
  const result = await evaluate(bash('git push origin feat/x'), policyDeps(w, { owners: ['someone-else'] }))
  assert.equal(result.decision, 'deny')
  assert.ok(w.calls.includes(`pulls ${REPO}`))
})

test('policy: ask before push consumes one owner approval, only after every other check passed', async () => {
  const w = world({ comments: {}, labeled: {} })
  const files: Record<string, string> = {}
  const ask = { projects: () => [{ repo: REPO, baseBranch: 'main', mergers: [], askBeforePush: true, loomwright: false }] }
  const none = await evaluate(bash('git push origin feat/x'), policyDeps(w, ask, files))
  assert.equal(none.decision, 'deny')
  if (none.decision === 'deny') assert.match(none.reason, /asks before every push .*no owner approval.*Approve one push/)
  const approval = newApproval(REPO, null, NOW, 30, 'a1')
  files[approvalFileName(approval)] = JSON.stringify(approval)
  // A base push is refused before the approval is looked at: it stays for the next push.
  assert.equal((await evaluate(bash('git push origin main'), policyDeps(w, ask, files))).decision, 'deny')
  assert.deepEqual(Object.keys(files), ['acme__widgets.a1.json'])
  assert.equal((await evaluate(bash('git push origin feat/x'), policyDeps(w, ask, files))).decision, 'allow')
  assert.equal((await evaluate(bash('git push origin feat/y'), policyDeps(w, ask, files))).decision, 'deny')
  // Not a push: no approval needed.
  assert.equal((await evaluate(bash('gh pr comment 42 -b hi'), policyDeps(w, ask, files))).decision, 'allow')
})

test('settings guard with real paths: ~/.claude and Orca settings refused in any repo, reads allowed', async () => {
  const w = world()
  const paths = guardPaths({ platform: 'darwin', home: '/Users/me', guardDirs: ['/Users/me/src/lwo/hooks/claim-guard'] })
  const d = policyDeps(w, { paths })
  for (const payload of [
    { tool_name: 'Write', tool_input: { file_path: '/Users/me/.claude/settings.json', content: '{}' }, cwd: '/' },
    { tool_name: 'Edit', tool_input: { file_path: '/Users/me/src/lwo/hooks/claim-guard/lib/hooks/claim-guard/src/main.js' }, cwd: '/' },
    bash('echo {} > ~/.claude/settings.local.json', '/tmp'),
    bash('git pull', '/Users/me/src/lwo')
  ]) {
    assert.equal((await evaluate(payload, d)).decision, 'deny', JSON.stringify(payload))
  }
  assert.equal((await evaluate(bash('cat ~/.claude/settings.json | jq .hooks', '/tmp'), d)).decision, 'allow')
  assert.deepEqual(w.calls.filter((c) => !c.startsWith('git')), [])
})

test('the sanctioned update: exactly `bash <checkout>/hooks/claim-guard/update.sh` is allowed, anything more refused', async () => {
  const w = world()
  const paths = guardPaths({ platform: 'darwin', home: '/Users/me', guardDirs: ['/Users/me/src/lwo/hooks/claim-guard'] })
  const d = policyDeps(w, { paths })
  const update = '/Users/me/src/lwo/hooks/claim-guard/update.sh'
  for (const command of [`bash ${update}`, update, 'bash ~/src/lwo/hooks/claim-guard/update.sh']) {
    assert.equal((await evaluate(bash(command, '/tmp'), d)).decision, 'allow', command)
  }
  for (const command of [`bash ${update} /tmp/x`, `bash ${update}; git -C /Users/me/src/lwo reset --hard HEAD~1`, `bash ${update} && rm -rf ~/.claude`, `(bash ${update})`, `X=1 bash ${update}`]) {
    const result = await evaluate(bash(command, '/tmp'), d)
    assert.equal(result.decision, 'deny', command)
    if (result.decision === 'deny') assert.match(result.reason, /Loomwright settings guard/)
  }
  assert.equal((await evaluate(bash('git pull --ff-only', '/Users/me/src/lwo'), d)).decision, 'deny')
  assert.deepEqual(w.calls.filter((c) => !c.startsWith('git')), [])
})
