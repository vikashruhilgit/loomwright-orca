// The Projects panel over a stand-in worker: read a repo, see what was read, the forced "ask",
// adopt the serving bot, save, the next steps as text to send, and the typed bot name when bots are unreadable.
import { assert, mockHost, mount, test } from 'orca/testing'
import { parseProtection, settle, type ProjectDraft, type ProjectSettings, type RepoProbe } from './project'
import type { BotList, ProjectSaveResult, ProposalsView, ReceiverList } from './protocol'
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
  let receivers: ReceiverList = { receivers: [], mirror: '/data/plugins-data/local.loomwright-orca/handoff-receivers.json', problems: [] }
  const switched: { bot: string; accepting: boolean }[] = []
  const h = mockHost({
    requests: {
      'receivers.list': () => receivers,
      'receivers.set': (input: { bot: string; accepting: boolean }) => {
        switched.push(input)
        const rest = receivers.receivers.filter((r) => r.bot !== input.bot)
        receivers = { ...receivers, receivers: input.accepting ? [...rest, { bot: input.bot, since: '2026-12-01T10:00:00.000Z' }] : rest }
        return receivers
      },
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
  return { h, saves, switched }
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

test('Bots that accept PR handoffs: pr-merge shown off by default; the owner switches it on and off, and adds another bot', async () => {
  const { h, switched } = host(BOTS)
  const view = await mount(panel, { host: h })
  assert.ok(view.find({ type: 'Card', label: 'Bots that accept PR handoffs' }))
  assert.equal(view.valueOf({ label: 'pr-merge accepts PR handoffs' }), false)
  assert.ok(view.find({ text: 'Off: handovers to it are refused' }))
  await view.toggle({ label: 'pr-merge accepts PR handoffs' })
  assert.deepEqual(switched, [{ bot: 'pr-merge', accepting: true }])
  assert.equal(view.valueOf({ label: 'pr-merge accepts PR handoffs' }), true)
  assert.ok(view.find({ text: 'On since 2026-12-01T10:00:00.000Z' }))
  await view.toggle({ label: 'pr-merge accepts PR handoffs' })
  assert.deepEqual(switched[1], { bot: 'pr-merge', accepting: false })
  assert.equal(view.valueOf({ label: 'pr-merge accepts PR handoffs' }), false)
  await view.type({ label: 'Another bot that accepts PR handoffs' }, 'merge-two')
  await view.press({ text: 'Switch on' })
  assert.deepEqual(switched[2], { bot: 'merge-two', accepting: true })
  assert.equal(view.valueOf({ label: 'merge-two accepts PR handoffs' }), true)
})

test('Bots that accept PR handoffs: a list the bots cannot see is shown as a warning', async () => {
  const h = mockHost({
    requests: {
      'claim.context': { repo: LW, branch: 'main', holder: 'orca-bot@test', guard: { repos: [], claims: 0, refreshedAt: null } },
      'project.list': () => ({ projects: [], storeDir: null, storeError: 'no store' }),
      'project.bots': () => BOTS,
      'receivers.list': (): ReceiverList => ({ receivers: [], mirror: null, mirrorError: 'two installs', problems: [] })
    }
  })
  const view = await mount(panel, { host: h })
  assert.ok(view.find({ text: /The bots cannot see this list \(two installs\), so every handover is refused/ }))
})

test('Phone approval: no pinned device is a warning; a pending proposal shows its diff; Approve, Pin', async () => {
  const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
  const decided: { hash: string; approve: boolean }[] = []
  const pins: { device: string; pinned: boolean }[] = []
  let view: ProposalsView = {
    pending: [
      {
        repo: 'vikashruhilgit/studio-sandbox',
        hash: 'abcdef012345',
        item: 60,
        bot: 'Tony',
        expiresAt: '2026-12-02T10:00:00.000Z',
        newProject: true,
        stale: false,
        changes: [{ field: 'mergeRule', from: '(none)', to: 'auto-when-green' }, { field: 'acceptingReceivers.pr-merge', from: 'off', to: 'on' }]
      }
    ],
    devices: [{ device: PHONE, lastSeen: '2026-11-30T10:00:00.000Z', pinned: false, pinnedAt: null }],
    notice: 'no pinned devices: approve in the panel or pin a device',
    log: [{ at: '2026-12-01T10:00:00.000Z', outcome: 'seen', repo: 'vikashruhilgit/studio-sandbox', item: 60, hash: 'abcdef012345', actor: null }],
    logFile: '/data/plugins-data/local.loomwright-orca/proposals.log',
    readAt: '2026-12-01T10:01:00.000Z'
  }
  const h = mockHost({
    requests: {
      'claim.context': { repo: LW, branch: 'main', holder: 'orca-bot@test', guard: { repos: [], claims: 0, refreshedAt: null } },
      'project.list': () => ({ projects: [], storeDir: '/data/plugins-data/local.loomwright-orca' }),
      'project.bots': () => BOTS,
      'receivers.list': (): ReceiverList => ({ receivers: [], mirror: '/m', problems: [] }),
      'proposals.list': () => view,
      'proposals.decide': (input: { hash: string; approve: boolean }) => {
        decided.push(input)
        view = { ...view, pending: [] }
        return { ok: true, outcome: 'applied', view }
      },
      'proposals.pin': (input: { device: string; pinned: boolean }) => {
        pins.push(input)
        view = { ...view, notice: null, devices: [{ ...view.devices[0], pinned: true, pinnedAt: '2026-12-01T11:00:00.000Z' }] }
        return view
      }
    }
  })
  const v = await mount(panel, { host: h })
  assert.ok(v.find({ text: 'no pinned devices: approve in the panel or pin a device' }))
  assert.ok(v.find({ text: /seen as owner, not pinned/ }))
  assert.ok(v.find({ text: /mergeRule: \(none\) → auto-when-green\s+acceptingReceivers\.pr-merge: off → on/ }))
  assert.ok(v.find({ text: /Item #60 from Tony · expires 2026-12-02T10:00:00.000Z/ }))
  await v.press({ text: 'Approve abcdef012345' })
  assert.deepEqual(decided, [{ hash: 'abcdef012345', approve: true }])
  assert.ok(v.find({ text: 'Proposal abcdef012345 applied.' }))
  await v.press({ text: 'Pin' })
  assert.deepEqual(pins, [{ device: PHONE, pinned: true }])
  assert.ok(v.find({ text: /pinned 2026-12-01T11:00:00.000Z/ }))
  assert.equal(v.find({ text: 'no pinned devices: approve in the panel or pin a device' }), null)
})

test('Phone pin: open lists the frozen devices and the asked request; after it, "pinned by phone from <device> at <time>"', async () => {
  const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
  const MAC = 'b3d08790-1111-4222-8333-444444444444'
  let view: ProposalsView = {
    pending: [],
    devices: [
      { device: PHONE, lastSeen: '2026-12-01T03:21:25.032Z', pinned: false, pinnedAt: null, pinnedBy: null, frozen: true },
      { device: MAC, lastSeen: '2026-11-30T00:53:20.000Z', pinned: false, pinnedAt: null, pinnedBy: null, frozen: true }
    ],
    phonePin: { state: 'open', frozen: [PHONE, MAC], cutoff: '2026-12-01T03:46:09.000Z', byPhone: null, pending: [{ code: 'abcdef012345', item: 70, bot: 'Tony', expiresAt: '2026-12-03T10:00:00.000Z', device: null }] },
    notice: 'no pinned devices: approve in the panel or pin a device',
    log: [{ at: '2026-12-02T10:00:00.000Z', outcome: 'pinned', kind: 'pin', repo: '', item: 70, hash: 'abcdef012345', actor: { kind: 'owner', device: PHONE } }],
    logFile: '/data/plugins-data/local.loomwright-orca/proposals.log',
    readAt: '2026-12-02T10:01:00.000Z'
  }
  const h = mockHost({
    requests: {
      'claim.context': { repo: LW, branch: 'main', holder: 'orca-bot@test', guard: { repos: [], claims: 0, refreshedAt: null } },
      'project.list': () => ({ projects: [], storeDir: '/data/plugins-data/local.loomwright-orca' }),
      'project.bots': () => BOTS,
      'receivers.list': (): ReceiverList => ({ receivers: [], mirror: '/m', problems: [] }),
      'proposals.list': () => view
    }
  })
  const v = await mount(panel, { host: h })
  assert.ok(v.find({ text: /Phone pin open, once: a device on the frozen list \(4766fc77, b3d08790\) may pin itself.* Asked: #70 Pin abcdef012345\./ }))
  assert.ok(v.find({ text: /seen as owner, not pinned · on the frozen list/ }))
  assert.ok(v.find({ text: /pinned pin #70 abcdef012345 · owner 4766fc77/ }))

  view = {
    ...view,
    notice: null,
    devices: [{ ...view.devices[0], pinned: true, pinnedAt: '2026-12-02T10:00:00.000Z', pinnedBy: 'phone' }, view.devices[1]],
    phonePin: { ...view.phonePin!, state: 'closed', pending: [], byPhone: { device: PHONE, at: '2026-12-02T10:00:00.000Z', item: 70, code: 'abcdef012345' } }
  }
  await v.press({ text: 'Read items now' })
  assert.ok(v.find({ text: `Pinned by phone from ${PHONE} at 2026-12-02T10:00:00.000Z (item #70). Pins and unpins are desk-only from now on.` }))
  assert.ok(v.find({ text: /pinned by phone 2026-12-02T10:00:00.000Z/ }))
})
