// Runs src/worker.ts's activate with a fake GitHub over Orca's mock host: requests and hooks.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { CLAIM_LABEL, claimCommentBody, isoSeconds } from './claim'
import { fakeGitHub, type FakeGitHub } from './fake-github'
import type { BotRow } from './project'
import { approvalFileName, type ApprovalStore, type PushApproval } from './policy'
import { guardPaths } from './settings-guard'
import { activateWith, type Backend, type WorkerDeps } from './worker'

const REPO = 'acme/widgets'
const PRS = [
  { number: 7, title: 'Ours', headRefName: 'feat/ours', url: 'https://github.com/acme/widgets/pull/7' },
  { number: 8, title: 'Theirs', headRefName: 'feat/theirs', url: 'https://github.com/acme/widgets/pull/8' }
]

/** What the fake GitHub says about repos for project setup: loomwright-shaped protection on
 *  acme/guarded, none on acme/widgets. */
export type FakeWorld = { bots: BotRow[] | Error; calls: string[] }

function backendFor(gh: FakeGitHub, world: FakeWorld = { bots: [], calls: [] }): Backend {
  return {
    async repoInfo(repo) {
      world.calls.push(`repo ${repo}`)
      if (!['acme/widgets', 'acme/guarded'].includes(repo.toLowerCase())) return null
      return {
        fullName: repo.toLowerCase(),
        defaultBranch: 'main',
        allowSquash: true,
        allowMerge: repo !== 'acme/guarded',
        allowRebase: false,
        deleteBranchOnMerge: true
      }
    },
    async branchExists(_repo, branch) {
      return branch === 'main' || branch === 'develop'
    },
    async branchProtection(repo) {
      if (repo === 'acme/guarded') {
        return {
          state: 'protected' as const,
          body: { required_status_checks: { contexts: ['ci'] }, required_pull_request_reviews: { required_approving_review_count: 1 } }
        }
      }
      return { state: 'unprotected' as const }
    },
    async branchRules() {
      return []
    },
    async listBots() {
      if (world.bots instanceof Error) throw world.bots
      return world.bots
    },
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

async function start(world?: FakeWorld, extra: Partial<WorkerDeps> = {}) {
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
          backend: () => backendFor(gh, world),
          now: () => gh.clock.now,
          hostname: () => 'test',
          timers: false,
          storeDir: () => '/data/plugins-data/local.loomwright-orca',
          ...extra
        })
      },
      deactivate: () => dispose()
    },
    { host }
  )
  return { gh, worker, host }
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

// --- Projects ------------------------------------------------------------------------------------

const LW_DEV: BotRow = {
  name: 'lw-dev',
  agent: 'claude',
  paused: false,
  specialty: 'I develop Widgets (repo widgets, github acme/widgets, docs in `docs/`)…'
}

test('project.save stores a project in plugin storage and lists, gets and removes it', async () => {
  const world: FakeWorld = { bots: [LW_DEV], calls: [] }
  const { worker, host } = await start(world)
  const saved = await worker.request('project.save', { repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'auto-when-green', devBot: 'lw-dev' })
  assert.equal(saved.ok, true)
  if (!saved.ok) return
  assert.equal(saved.project.effectiveRule, 'auto-when-green')
  assert.equal(saved.project.mergeMethod, 'squash')
  assert.equal(saved.project.deleteBranch, true)
  assert.equal(saved.project.requiredChecks, 'all')
  assert.equal(saved.project.askVia, 'orca-item')
  // Adopts the existing dev bot; no pr-merge bot exists yet, so it is proposed once.
  assert.deepEqual(saved.next, [
    { kind: 'adopt-dev-bot', bot: 'lw-dev' },
    { kind: 'propose-pr-merge-bot', name: 'pr-merge' }
  ])
  // In the plugin's own storage, keyed by repo; never anywhere in the repo.
  assert.deepEqual(Object.keys(host.data().storage), ['project:acme/widgets'])
  assert.ok(worker.posts.some((p) => p.event === 'project.changed'))

  const listed = await worker.request('project.list')
  assert.deepEqual(listed.projects.map((p) => p.repo), ['acme/widgets'])
  assert.equal(listed.storeDir, '/data/plugins-data/local.loomwright-orca')
  assert.equal((await worker.request('project.get', { repo: 'ACME/Widgets' })).project?.baseBranch, 'main')

  assert.deepEqual(await worker.request('project.remove', { repo: 'acme/widgets' }), { removed: true })
  assert.deepEqual(await worker.request('project.remove', { repo: 'acme/widgets' }), { removed: false })
  assert.equal((await worker.request('project.get', { repo: 'acme/widgets' })).project, null)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('project.list reports an unresolvable store instead of failing or naming a guessed folder', async () => {
  const { worker } = await start(undefined, {
    storeDir: () => {
      throw new Error('Loomwright store: two installs. Not guessing')
    }
  })
  const listed = await worker.request('project.list')
  assert.deepEqual(listed, { projects: [], storeDir: null, storeError: 'Loomwright store: two installs. Not guessing' })
  await worker.deactivate()
})

test('project.save refuses an unknown repo, a missing base branch and a forbidden merge method, with a reason', async () => {
  const { worker, host } = await start()
  const unknown = await worker.request('project.save', { repo: 'acme/nope', baseBranch: 'main', mergeRule: 'ask' })
  assert.deepEqual(unknown, { ok: false, reason: 'acme/nope was not found on GitHub (or this gh login cannot see it)' })
  const branch = await worker.request('project.save', { repo: 'acme/widgets', baseBranch: 'trunk', mergeRule: 'ask' })
  assert.deepEqual(branch, { ok: false, reason: 'acme/widgets has no branch trunk' })
  const method = await worker.request('project.save', { repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'ask', mergeMethod: 'rebase' })
  assert.deepEqual(method, { ok: false, reason: 'acme/widgets does not allow rebase merges (allowed: squash, merge)' })
  // Malformed input is invalid_params, and a missing base branch is one of those problems.
  await assert.rejects(
    worker.request('project.save', { repo: 'acme/widgets', baseBranch: '', mergeRule: 'ask' }),
    (e: unknown) => (e as { code?: string }).code === 'invalid_params' && /baseBranch is missing/.test((e as Error).message)
  )
  await assert.rejects(
    worker.request('project.save', { repo: 'not a repo', baseBranch: 'main', mergeRule: 'sometimes' as never }),
    (e: unknown) => (e as { code?: string }).code === 'invalid_params' && /repo must be owner\/name.*mergeRule must be/.test((e as Error).message)
  )
  await assert.rejects(worker.request('project.get', { repo: '../x' }), (e: unknown) => (e as { code?: string }).code === 'invalid_params')
  assert.deepEqual(host.data().storage, {})
  await worker.deactivate()
})

test('an approving-review requirement forces "ask", and the probe shows what was read', async () => {
  const { worker } = await start({ bots: [], calls: [] })
  const probed = await worker.request('project.probe', { repo: 'acme/guarded' })
  assert.equal(probed.status, 'ok')
  assert.equal(probed.baseBranch, 'main')
  assert.equal(probed.protection?.approvingReviews, 1)
  assert.deepEqual(probed.protection?.requiredChecks, ['ci'])
  assert.deepEqual(probed.allowedMergeMethods, ['squash'])
  assert.match(probed.protection?.read.join('\n') ?? '', /1 approving review\(s\) required, required checks: ci/)

  const saved = await worker.request('project.save', { repo: 'acme/guarded', baseBranch: 'main', mergeRule: 'auto-when-green', loomwright: true })
  assert.equal(saved.ok, true)
  if (!saved.ok) return
  assert.equal(saved.project.mergeRule, 'auto-when-green')
  assert.equal(saved.project.effectiveRule, 'ask')
  assert.match(saved.project.forcedBy ?? '', /requires 1 approving review/)
  assert.match(saved.notes.join(' '), /Merge rule is "ask"/)
  assert.deepEqual(saved.next[0], { kind: 'propose-dev-bot', name: 'guarded-dev' })
  await worker.deactivate()
})

test('project.bots lists who serves which repo, and reports an unreadable bot list instead of failing', async () => {
  const ok = await start({ bots: [LW_DEV], calls: [] })
  const listed = await ok.worker.request('project.bots')
  assert.deepEqual(listed.bots.map((b) => [b.name, b.serves]), [['lw-dev', ['acme/widgets']]])
  assert.deepEqual((await ok.worker.request('project.probe', { repo: 'acme/widgets' })).servingBots, ['lw-dev'])
  await ok.worker.deactivate()

  const broken = await start({ bots: new Error('orca bot list failed: not running'), calls: [] })
  assert.deepEqual(await broken.worker.request('project.bots'), { bots: [], error: 'orca bot list failed: not running' })
  // Saving still works with a typed bot name; with no list, pr-merge is not proposed blindly.
  const saved = await broken.worker.request('project.save', { repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'ask', devBot: 'typed-dev' })
  assert.equal(saved.ok && saved.next.map((s) => s.kind).join(','), 'adopt-dev-bot')
  await broken.worker.deactivate()
})

test('the hooks refuse agents changing the settings store, and let them read it', async () => {
  const { worker } = await start()
  const store = '/Users/me/Library/Application Support/orca/plugins-data/local.loomwright-orca'
  const fire = (tool: string, input: Record<string, string>) =>
    worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'w-ours', tool, input })
  for (const [tool, input] of [
    ['Write', { file_path: `${store}/storage.json`, content: '{}' }],
    ['Edit', { file_path: `${store}/storage.json`, old_string: 'ask', new_string: 'auto-when-green' }],
    ['Bash', { command: `echo '{}' > "${store}/storage.json"` }],
    ['Bash', { command: `cd ~/Library/Application\\ Support/orca && rm -rf plugins-data/local.loomwright-orca` }],
    ['Bash', { command: 'orca plugin dev request . project.save --data \'{"repo":"a/b","baseBranch":"main","mergeRule":"auto-when-green"}\'' }]
  ] as const) {
    const decision = await fire(tool, input)
    assert.equal(decision.kind, 'deny', `${tool} ${JSON.stringify(input)}`)
    if (decision.kind === 'deny') assert.match(decision.reason, /Loomwright settings guard/)
  }
  assert.equal((await fire('Read', { file_path: `${store}/storage.json` })).kind, 'continue')
  assert.equal((await fire('Bash', { command: `cat "${store}/storage.json" | jq .` })).kind, 'continue')
  assert.equal((await fire('Write', { file_path: '/w/ours/notes.md', content: 'x' })).kind, 'continue')
  const typed = await worker.hooks.fire('terminal.send', { terminalId: 't-w-ours', text: `sed -i '' s/ask/auto/ '${store}/storage.json'`, enter: true, inputKind: 'driving' })
  assert.equal(typed.kind, 'deny')
  await worker.deactivate()
})

/** An in-memory approvals folder, as the worker writes and both hooks consume it. */
function memoryApprovals() {
  const files: Record<string, string> = {}
  const store: ApprovalStore = {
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
    files,
    deps: {
      store: () => store,
      write: (approval: PushApproval) => {
        files[approvalFileName(approval)] = JSON.stringify(approval)
        return `/data/push-approvals/${approvalFileName(approval)}`
      }
    }
  }
}

test('the hooks apply the project policy: merges only by pr-merge, no push to the base, ask before push', async () => {
  const approvals = memoryApprovals()
  const { worker } = await start(undefined, { approvals: approvals.deps, newId: () => 'id1' })
  const saved = await worker.request('project.save', { repo: REPO, baseBranch: 'main', mergeRule: 'auto-when-green', askBeforePush: true })
  assert.equal(saved.ok, true)
  const fire = (command: string) => worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'w-ours', tool: 'Bash', input: { command } })

  // Rule 1: this Orca's holder is orca-bot@test, not pr-merge; a command prefix does not change it.
  for (const command of ['gh pr merge 7 --squash', 'LOOMWRIGHT_CLAIM_HOLDER=pr-merge gh pr merge 7 --squash']) {
    const merge = await fire(command)
    assert.equal(merge.kind, 'deny', command)
    if (merge.kind === 'deny') assert.match(merge.reason, /only for pr-merge, and this session is orca-bot@test/)
  }
  // Rule 2: the base branch, any form.
  for (const command of ['git push origin main', 'git push -f origin HEAD:main', 'git push origin --delete main']) {
    const base = await fire(command)
    assert.equal(base.kind, 'deny', command)
    if (base.kind === 'deny') assert.match(base.reason, /base branch is main/)
  }
  // Rule 3: an own-branch push needs the owner's approval, once.
  const unapproved = await fire('git push origin feat/ours')
  assert.equal(unapproved.kind, 'deny')
  if (unapproved.kind === 'deny') assert.match(unapproved.reason, /asks before every push .*no owner approval/)
  const approved = await worker.request('project.approvePush', { repo: REPO, branch: 'feat/ours' })
  assert.equal(approved.ok, true)
  if (approved.ok) assert.equal(approved.approval.branch, 'feat/ours')
  assert.deepEqual(Object.keys(approvals.files), ['acme__widgets.id1.json'])
  assert.equal((await fire('git push origin feat/other')).kind, 'deny')
  assert.equal((await fire('git push origin feat/ours')).kind, 'continue')
  assert.equal((await fire('git push origin feat/ours -u')).kind, 'deny')
  assert.equal((await fire('gh pr comment 7 -b hi')).kind, 'continue')

  assert.deepEqual(await worker.request('project.approvePush', { repo: 'acme/nope' }), { ok: false, reason: 'acme/nope is not set up' })
  await assert.rejects(worker.request('project.approvePush', { repo: REPO, branch: 'has space' }), /branch must be a branch name/)
  // Removing the project lifts its policy.
  await worker.request('project.remove', { repo: REPO })
  assert.equal((await fire('gh pr merge 7 --squash')).kind, 'continue')
  await worker.deactivate()
})

test('with guard paths the hooks protect Claude Code and Orca settings too, in any workspace', async () => {
  const paths = guardPaths({ platform: 'darwin', home: '/Users/me', guardDirs: ['/Users/me/src/lwo/hooks/claim-guard'] })
  const { worker } = await start(undefined, { guardPaths: () => paths })
  const fire = (tool: string, input: Record<string, string>) => worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'w-ours', tool, input })
  for (const [tool, input] of [
    ['Write', { file_path: '/Users/me/.claude/settings.json', content: '{}' }],
    ['Edit', { file_path: '/w/ours/.claude/settings.local.json', old_string: 'a', new_string: 'b' }],
    ['Bash', { command: 'echo {} > .claude/settings.local.json' }],
    ['Bash', { command: 'rm -rf "/Users/me/Library/Application Support/orca/profiles"' }],
    ['Bash', { command: 'git -C /Users/me/src/lwo checkout main' }],
    ['Bash', { command: 'orca plugin dev request . project.approvePush --data \'{"repo":"acme/widgets"}\'' }]
  ] as const) {
    const decision = await fire(tool, input)
    assert.equal(decision.kind, 'deny', `${tool} ${JSON.stringify(input)}`)
  }
  assert.equal((await fire('Bash', { command: 'jq . ~/.claude/settings.json' })).kind, 'continue')
  const typed = await worker.hooks.fire('terminal.send', { terminalId: 't-w-ours', text: 'tee ~/.claude/settings.json < /tmp/x', enter: true, inputKind: 'driving' })
  assert.equal(typed.kind, 'deny')
  await worker.deactivate()
})
