// The Projects panel over a stand-in worker: read a repo, see what was read, the forced "ask",
// adopt the serving bot, save, the next steps as text to send, and the typed bot name when bots are unreadable.
import { assert, mockHost, mount, test } from 'orca/testing'
import { parseProtection, settle, type ProjectDraft, type ProjectSettings, type RepoProbe } from './project'
import type { BotList, ProjectSaveResult } from './protocol'
import * as panel from './projects-panel'

const LW = 'vikashruhilgit/loomwright'
const BOTS: BotList = {
  bots: [
    { name: 'lw-dev', agent: 'claude', paused: false, specialty: 'github vikashruhilgit/loomwright', serves: [LW] },
    { name: 'studio-dev', agent: 'claude', paused: false, specialty: 'github vikashruhilgit/loomwright-studio', serves: ['vikashruhilgit/loomwright-studio'] },
    { name: 'Tony', agent: 'claude', paused: false, specialty: 'I run the other bots', serves: [] }
  ]
}

function lwProbe(): RepoProbe {
  return {
    repo: LW,
    status: 'ok',
    defaultBranch: 'main',
    baseBranch: 'main',
    allowedMergeMethods: ['squash', 'merge', 'rebase'],
    deleteBranchOnMerge: true,
    protection: parseProtection(
      { state: 'protected', body: { required_status_checks: { contexts: ['ci'] }, required_pull_request_reviews: { required_approving_review_count: 1 } } },
      []
    ),
    inOrca: true,
    servingBots: ['lw-dev']
  }
}

function host(bots: BotList | (() => BotList)) {
  let stored: ProjectSettings[] = []
  const saves: ProjectDraft[] = []
  const h = mockHost({
    requests: {
      'claim.context': { repo: LW, branch: 'main', holder: 'orca-bot@test', guard: { repos: [], claims: 0, refreshedAt: null } },
      'project.list': () => ({ projects: stored, storeDir: '/data/plugins-data/local.loomwright-orca' }),
      'project.bots': typeof bots === 'function' ? bots : () => bots,
      'project.probe': ({ repo }: { repo: string }) =>
        repo === LW ? lwProbe() : { ...lwProbe(), repo, status: 'unknown-repo', reason: `${repo} was not found on GitHub` },
      'project.save': (draft: ProjectDraft): ProjectSaveResult => {
        saves.push(draft)
        const settled = settle(draft, lwProbe(), Date.parse('2026-11-28T12:00:00Z'))
        if (!settled.ok) return settled
        stored = [settled.project]
        return { ...settled, next: [{ kind: 'adopt-dev-bot', bot: 'lw-dev' }, { kind: 'propose-pr-merge-bot', name: 'pr-merge' }] }
      },
      'project.remove': () => {
        stored = []
        return { removed: true }
      }
    }
  })
  return { h, saves }
}

test('set up a protected repo: shows what was read, forces ask, adopts the serving bot, saves', async () => {
  const { h, saves } = host(BOTS)
  const view = await mount(panel, { host: h })
  assert.deepEqual(view.rowsOf({ type: 'Table' }), [])
  // Bots already serving a project are listed before any setup.
  assert.ok(view.find({ type: 'ListItem', text: /lw-dev.*serves vikashruhilgit\/loomwright$/ }))
  assert.ok(view.find({ type: 'ListItem', text: /studio-dev.*serves vikashruhilgit\/loomwright-studio/ }))
  assert.equal(view.valueOf({ label: 'GitHub repo' }), LW)

  await view.press({ text: 'Read repo from GitHub' })
  assert.ok(view.find({ text: 'Branch protection: 1 approving review(s) required, required checks: ci' }))
  assert.ok(view.find({ text: 'Bots serving it: lw-dev' }))
  assert.equal(view.valueOf({ label: 'Merge rule' }), 'ask')
  assert.equal(view.valueOf({ label: 'Dev bot' }), 'lw-dev')
  assert.equal(view.valueOf({ label: 'Base branch' }), 'main')

  await view.toggle({ label: "Loomwright project (merge bot sits on top of Loomwright's auto-merge)" })
  await view.press({ text: 'Save project' })
  assert.equal(saves.length, 1)
  assert.equal(saves[0].mergeRule, 'ask')
  assert.equal(saves[0].devBot, 'lw-dev')
  assert.equal(saves[0].loomwright, true)
  assert.equal(saves[0].mergeMethod, 'squash')
  assert.deepEqual(view.rowsOf({ type: 'Table' }), [LW])
  assert.match(view.summary().join('\n'), /Saved vikashruhilgit\/loomwright: ask before every merge/)
  // Next steps: the exact text to send, no button pretending to create a bot.
  assert.ok(view.find({ type: 'Heading', text: 'Give lw-dev the loomwright-handoff skill' }))
  assert.ok(view.find({ type: 'Code', text: /bash <checkout>\/skills\/loomwright-handoff\/install\.sh lw-dev/ }))
  assert.ok(view.find({ type: 'Heading', text: 'Create the shared pr-merge bot' }))
  assert.ok(view.find({ type: 'Code', text: /^orca bot create --offer --name pr-merge --purpose "/ }))
  assert.equal(view.find({ text: /Propose dev bot/ }), null)

  await view.selectRows({ type: 'Table' }, [LW])
  await view.press({ text: `Remove ${LW}` })
  assert.deepEqual(view.rowsOf({ type: 'Table' }), [])

  await view.type({ label: 'GitHub repo' }, 'acme/nope', { replace: true })
  await view.press({ text: 'Read repo from GitHub' })
  assert.ok(view.find({ type: 'Callout', text: /acme\/nope was not found on GitHub/ }))
  assert.equal(view.find({ text: 'Save project' }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('an unreadable bot list says so and takes a typed dev bot name', async () => {
  const { h, saves } = host({ bots: [], error: 'orca CLI not found' })
  const view = await mount(panel, { host: h })
  assert.match(view.summary().join('\n'), /Could not read the bot list: orca CLI not found/)
  await view.type({ label: 'GitHub repo' }, LW, { replace: true })
  await view.press({ text: 'Read repo from GitHub' })
  assert.equal(view.find({ label: 'Dev bot' }), null)
  await view.type({ label: 'Dev bot name' }, 'typed-dev', { replace: true })
  await view.press({ text: 'Save project' })
  assert.equal(saves.at(-1)?.devBot, 'typed-dev')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
