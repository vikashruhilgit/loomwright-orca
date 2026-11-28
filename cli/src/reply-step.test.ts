// reply-step: pr-merge's replies parsed, checked against GitHub, and turned into the dev bot's
// close-out checklist.
import { assert, test } from 'orca/testing'
import { claimCommentBody, isoSeconds } from '../../src/claim'
import { fakeGitHub } from '../../src/fake-github'
import type { GhRunner } from '../../src/gh'
import type { LogEntry } from '../../src/handoff-log'
import { parseReplyArgs, replyStep, sh, type ReplyArgs } from './reply-step-core'

const REPO = 'acme/widgets'
const MERGED = 'c'.repeat(40)
const CLI = '/opt/lwo/cli/lib/cli/src'

function setup(prView: Record<string, unknown> = { state: 'MERGED', mergeCommit: { oid: MERGED }, baseRefName: 'main', headRefName: 'feat' }) {
  const gh = fakeGitHub()
  const calls: string[][] = []
  const run: GhRunner = async (args) => {
    calls.push(args)
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(prView)
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  const deps = { run, github: gh, now: () => gh.clock.now, cliDir: CLI }
  const claim = (holder: string) => gh.seed(REPO, 7, claimCommentBody({ holder, kind: 'orca-bot', leaseUntil: isoSeconds(gh.clock.now + 30 * 60_000) }))
  const args = (body: string, a: Partial<ReplyArgs> = {}): ReplyArgs => ({
    body, repo: REPO, pr: 7, devBot: 'widgets-dev', project: 'widgets', round: 1, item: '12', worktree: null, checkout: null, ...a
  })
  return { gh, calls, deps, claim, args }
}

const commands = (steps: { command?: string }[]) => steps.map((s) => s.command).filter(Boolean)

test('parseReplyArgs: body from flag or file, dev bot from env, project from the repo name', () => {
  const a = parseReplyArgs(['--body-file', 'r.txt', '--repo', REPO, '--pr', '#7'], { LOOMWRIGHT_CLAIM_HOLDER: 'widgets-dev' }, () => `merged ${MERGED}\n`)
  assert.equal(a.body, `merged ${MERGED}\n`)
  assert.equal(a.devBot, 'widgets-dev')
  assert.equal(a.project, 'widgets')
  assert.equal(a.pr, 7)
  assert.throws(() => parseReplyArgs(['--repo', REPO, '--pr', '7', '--dev-bot', 'd'], {}, () => ''), /--body/)
  assert.throws(() => parseReplyArgs(['--body', 'x', '--repo', REPO, '--pr', '7'], {}, () => ''), /--dev-bot/)
  assert.throws(() => parseReplyArgs(['--body', 'x', '--repo', REPO, '--pr', '7', '--dev-bot', 'd', '--item', 'twelve'], {}, () => ''), /item number/)
})

test('merged, confirmed by GitHub: pull the base, remove the worktree, close the item', async () => {
  const { deps, args } = setup()
  const result = await replyStep(args(`merged ${MERGED}\n\nsquash-merged by pr-merge`, { worktree: 'branch:feat', checkout: '/src/widgets' }), deps)
  assert.equal(result.verified, true)
  assert.deepEqual(result.reply, { kind: 'merged', sha: MERGED })
  assert.deepEqual(commands(result.steps), [
    'git -C /src/widgets pull --ff-only origin main',
    'orca worktree rm --worktree branch:feat',
    `orca bot item done 12 --note 'merged ${REPO}#7 at ${MERGED}'`
  ])
})

test('merged without a worktree selector: ask the owner before removing it', async () => {
  const { deps, args } = setup()
  const result = await replyStep(args(`merged ${MERGED}`), deps)
  assert.ok(result.steps.some((s) => /Ask the owner before removing the worktree/.test(s.do) && !s.command))
})

test('merged, but GitHub disagrees: do not close out', async () => {
  const open = setup({ state: 'OPEN', mergeCommit: null, baseRefName: 'main' })
  const a = await replyStep(open.args(`merged ${MERGED}`), open.deps)
  assert.equal(a.verified, false)
  assert.match(a.finding, /GitHub says open/)
  assert.ok(!commands(a.steps).some((c) => /item done|worktree rm/.test(c!)))

  const other = setup({ state: 'MERGED', mergeCommit: { oid: 'd'.repeat(40) }, baseRefName: 'main' })
  const b = await replyStep(other.args(`merged ${MERGED}`), other.deps)
  assert.equal(b.verified, false)
  assert.match(b.finding, /merged at dddddddddddd/)
})

test('fix-needed with the claim back: fix, push as the dev bot, hand off round + 1', async () => {
  const { deps, claim, args } = setup()
  claim('widgets-dev')
  const result = await replyStep(args('fix-needed required check failed: ci (failure)', { round: 1 }), deps)
  assert.equal(result.verified, true)
  assert.deepEqual(result.reply, { kind: 'fix-needed', reason: 'required check failed: ci (failure)' })
  assert.equal(result.steps[0].do, 'Fix: required check failed: ci (failure)')
  assert.deepEqual(commands(result.steps), [
    'LOOMWRIGHT_CLAIM_HOLDER=widgets-dev git push',
    `LOOMWRIGHT_CLAIM_HOLDER=widgets-dev node ${CLI}/handoff-step.js --repo ${REPO} --pr 7 --project widgets --dev-bot widgets-dev --round 2`
  ])
})

test('fix-needed after the last round: the owner decides, no handoff command', async () => {
  const { deps, claim, args } = setup()
  claim('widgets-dev')
  const result = await replyStep(args('fix-needed conflict', { round: 3 }), deps)
  assert.ok(!commands(result.steps).some((c) => /handoff-step/.test(c!)))
  assert.ok(commands(result.steps).some((c) => /orca bot item set 12 --status needs-you/.test(c!)))
})

test('fix-needed but the claim is not yours: do not push', async () => {
  const held = setup()
  held.claim('pr-merge')
  const a = await replyStep(held.args('fix-needed draft'), held.deps)
  assert.equal(a.verified, false)
  assert.match(a.finding, /pr-merge holds/)
  assert.ok(!commands(a.steps).some((c) => /git push|handoff-step/.test(c!)))

  const free = setup()
  const b = await replyStep(free.args('fix-needed draft'), free.deps)
  assert.equal(b.verified, false)
  assert.ok(commands(b.steps).some((c) => c === `LOOMWRIGHT_CLAIM_HOLDER=widgets-dev node ${CLI}/claim-step.js take --repo ${REPO} --pr 7`))
})

test('waiting-owner: set the item to Waiting, nothing on the PR, no GitHub read', async () => {
  const { calls, deps, args } = setup()
  const result = await replyStep(args("waiting-owner an approving review is required and the PR has none"), deps)
  assert.equal(result.verified, true)
  assert.deepEqual(commands(result.steps), ["orca bot item set 12 --status waiting --note 'pr-merge: an approving review is required and the PR has none'"])
  assert.deepEqual(calls, [])
})

test('not a reply: throws (exit 2 in the CLI)', async () => {
  const { deps, args } = setup()
  await assert.rejects(() => replyStep(args('LGTM, merging soon'), deps), /not a pr-merge reply/)
  await assert.rejects(() => replyStep(args('merged abc'), deps), /full SHA/)
})

test('sh quotes for a POSIX shell', () => {
  assert.equal(sh('plain-1.2'), 'plain-1.2')
  assert.equal(sh("it's"), `'it'\\''s'`)
  assert.equal(sh('a b'), "'a b'")
})

test('every reply is logged with its round and whether GitHub agreed; nothing is written to GitHub', async () => {
  const entries: LogEntry[] = []
  const log = (e: LogEntry) => {
    entries.push(e)
    return { written: true as const, file: '/store/handoff-log.jsonl' }
  }
  const merged = setup()
  const ok = await replyStep(merged.args(`merged ${MERGED}`, { round: 2 }), { ...merged.deps, log })
  assert.equal(ok.log?.written, true)
  const wrong = setup({ state: 'OPEN', mergeCommit: null })
  await replyStep(wrong.args(`merged ${MERGED}`), { ...wrong.deps, log })
  const fix = setup()
  fix.claim('widgets-dev')
  await replyStep(fix.args('fix-needed required check failed: ci (failure)', { round: 3 }), { ...fix.deps, log })
  assert.deepEqual(
    entries.map((e) => e.event === 'reply' && [e.repo, e.pr, e.round, e.devBot, e.reply, e.detail, e.verified]),
    [
      [REPO, 7, 2, 'widgets-dev', 'merged', MERGED, true],
      [REPO, 7, 1, 'widgets-dev', 'merged', MERGED, false],
      [REPO, 7, 3, 'widgets-dev', 'fix-needed', 'required check failed: ci (failure)', true]
    ]
  )
  for (const s of [merged, wrong, fix]) assert.deepEqual(s.calls.filter((c) => c[0] !== 'pr' || c[1] !== 'view'), [])
  assert.ok(fix.gh.calls.every((c) => !/create|update|delete|label/i.test(c)))
})
