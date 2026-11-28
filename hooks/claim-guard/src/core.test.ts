// The Claude Code hook's decisions, over a fake GitHub and fake git checkouts. Which commands are
// writes is src/guard.test.ts's job; this covers what the hook adds: reading claims itself,
// the session holder, failing closed, and the deny output Claude Code honours.
import { assert, test } from 'orca/testing'
import { claimCommentBody, isoSeconds, type IssueComment } from '../../../src/claim'
import type { CommandContext } from '../../../src/guard'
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
