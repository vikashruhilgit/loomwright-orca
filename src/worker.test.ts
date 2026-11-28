// Runs src/worker.ts's activate with a fake GitHub over Orca's mock host: requests and hooks.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { CLAIM_LABEL, claimCommentBody, isoSeconds } from './claim'
import { fakeGitHub, type FakeGitHub } from './fake-github'
import { activateWith, type Backend } from './worker'

const REPO = 'acme/widgets'
const PRS = [
  { number: 7, title: 'Ours', headRefName: 'feat/ours', url: 'https://github.com/acme/widgets/pull/7' },
  { number: 8, title: 'Theirs', headRefName: 'feat/theirs', url: 'https://github.com/acme/widgets/pull/8' }
]

function backendFor(gh: FakeGitHub): Backend {
  return {
    github: gh,
    async listLabeledPrs(repo) {
      return PRS.filter((pr) => gh.labels(repo, pr.number).includes(CLAIM_LABEL))
    },
    async prInfo(_repo, pr) {
      return PRS.find((p) => p.number === pr)!
    },
    async repoOfPath(path) {
      return path.startsWith('/w/') ? REPO : null
    }
  }
}

async function start() {
  const gh = fakeGitHub()
  let dispose = () => {}
  const host = mockHost({
    settings: { holderId: 'orca-bot@test', leaseMinutes: 30 },
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'w-ours', kind: 'worktree', name: 'ours', path: '/w/ours', branch: 'feat/ours', hostId: 'local' },
          { id: 'w-theirs', kind: 'worktree', name: 'theirs', path: '/w/theirs', branch: 'refs/heads/feat/theirs', hostId: 'local' }
        ],
        truncated: false
      },
      'terminal.list': (params: { workspaceId: string }) => ({
        terminals: [{ id: `t-${params.workspaceId}` }],
        truncated: false
      }),
      'workspace.readContext': { workspaceId: 'w-ours', branch: 'feat/ours', displayName: 'ours', terminals: [] }
    }
  })
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        dispose = activateWith(orca, {
          backend: () => backendFor(gh),
          now: () => gh.clock.now,
          hostname: () => 'test',
          timers: false
        })
      },
      deactivate: () => dispose()
    },
    { host }
  )
  return { gh, worker }
}

test('take, check and release through the worker requests', async () => {
  const { gh, worker } = await start()
  const context = await worker.request('claim.context')
  assert.equal(context.repo, REPO)
  assert.equal(context.holder, 'orca-bot@test')

  const taken = await worker.request('claim.take', { repo: REPO, pr: 7 })
  assert.equal(taken.ok, true)
  const checked = await worker.request('claim.check', { repo: REPO, pr: 7 })
  assert.equal(checked.status === 'held' && checked.claim.holder, 'orca-bot@test')
  const listed = await worker.request('claim.list', { repo: REPO })
  assert.deepEqual(listed.rows.map((r) => [r.pr, r.holder, r.mine, r.live]), [[7, 'orca-bot@test', true, true]])

  const released = await worker.request('claim.release', { repo: REPO, pr: 7 })
  assert.equal(released.released, true)
  assert.equal((await worker.request('claim.check', { repo: REPO, pr: 7 })).status, 'free')
  assert.ok(worker.posts.some((p) => p.event === 'claim.changed'))
  assert.deepEqual(gh.comments(REPO, 7), [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('a second holder is refused with who holds it', async () => {
  const { worker } = await start()
  await worker.request('claim.take', { repo: REPO, pr: 7 })
  const refused = await worker.request('claim.take', { repo: REPO, pr: 7, holder: 'loomwright@ci', kind: 'loomwright' })
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.equal(refused.heldBy.holder, 'orca-bot@test')
  await worker.deactivate()
})

test('rejects bad input with invalid_params', async () => {
  const { worker } = await start()
  await assert.rejects(worker.request('claim.check', { repo: 'not a repo', pr: 1 }), (e: unknown) => (e as { code?: string }).code === 'invalid_params')
  await assert.rejects(worker.request('claim.take', { repo: REPO, pr: 0 }), (e: unknown) => (e as { code?: string }).code === 'invalid_params')
  await worker.deactivate()
})

test('the hooks refuse Orca agents writing to a PR someone else holds', async () => {
  const { gh, worker } = await start()
  // Loomwright holds PR 8; this Orca holds PR 7.
  gh.seed(REPO, 8, claimCommentBody({ holder: 'loomwright@ci', kind: 'loomwright', leaseUntil: isoSeconds(gh.clock.now + 20 * 60_000) }))
  await gh.addLabel(REPO, 8, CLAIM_LABEL)
  await worker.request('claim.take', { repo: REPO, pr: 7 })
  await worker.request('claim.list', { repo: REPO })

  const denied = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    // As the real Orca sends it: the worktree id `<repoId>::<path>`, not workspace.list's id.
    workspaceId: 'repo-1::/w/ours',
    tool: 'Bash',
    input: { command: 'gh pr merge 8 --squash' }
  })
  assert.equal(denied.kind, 'deny')
  if (denied.kind === 'deny') assert.match(denied.reason, /acme\/widgets#8 is claimed by loomwright@ci/)
  assert.ok(
    worker.logs.some((line) => /workspaceId=repo-1::\/w\/ours .*matched=workspaceId repo=acme\/widgets branch=feat\/ours/.test(line)),
    worker.logs.join('\n')
  )

  const ownPr = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'w-ours',
    tool: 'Bash',
    input: { command: 'git push && gh pr comment 7 -b done' }
  })
  assert.equal(ownPr.kind, 'continue')

  const pushTheirs = await worker.hooks.fire('terminal.send', {
    terminalId: 't-w-theirs',
    text: 'git push',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(pushTheirs.kind, 'deny')

  const notBash = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'w-theirs',
    tool: 'Read',
    input: { file_path: '/w/theirs/README.md' }
  })
  assert.equal(notBash.kind, 'continue')

  // Lease runs out: the same push goes through.
  gh.clock.now += 21 * 60_000
  const later = await worker.hooks.fire('terminal.send', {
    terminalId: 't-w-theirs',
    text: 'git push',
    enter: true,
    inputKind: 'driving'
  })
  assert.equal(later.kind, 'continue')
  await worker.deactivate()
})
