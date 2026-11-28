// Project settings over plain data: validation, the forced "ask", reading GitHub's protection
// answers (shapes copied from vikashruhilgit/loomwright and studio-sandbox, read 2026-11-28), and
// which bots serve a repo (descriptions as `orca bot list --json` printed them that day).
import { assert, test } from 'orca/testing'
import {
  botsServing,
  draftProblems,
  effectiveRule,
  isRepo,
  nextStepGuide,
  nextSteps,
  parseBotList,
  parseProtection,
  reposNamed,
  settle,
  storageKey,
  type BotRow,
  type ProjectSettings,
  type RepoProbe
} from './project'

const NOW = Date.parse('2026-11-28T12:00:00Z')

const LOOMWRIGHT_PROTECTION = {
  required_status_checks: { strict: true, contexts: ['ci'], checks: [{ context: 'ci', app_id: null }] },
  required_pull_request_reviews: { dismiss_stale_reviews: false, required_approving_review_count: 1 },
  required_conversation_resolution: { enabled: false }
}
const LOOMWRIGHT_RULES = [
  { type: 'deletion', ruleset_source: 'vikashruhilgit/loomwright' },
  { type: 'non_fast_forward', ruleset_source: 'vikashruhilgit/loomwright' },
  {
    type: 'pull_request',
    ruleset_source: 'vikashruhilgit/loomwright',
    parameters: {
      required_approving_review_count: 1,
      required_review_thread_resolution: true,
      allowed_merge_methods: ['merge', 'squash', 'rebase']
    }
  }
]
const SANDBOX_PROTECTION = { required_status_checks: { contexts: ['ci'], checks: [{ context: 'ci' }] } }

function probe(over: Partial<RepoProbe> = {}): RepoProbe {
  return {
    repo: 'acme/widgets',
    status: 'ok',
    defaultBranch: 'main',
    baseBranch: 'main',
    allowedMergeMethods: ['squash', 'merge', 'rebase'],
    deleteBranchOnMerge: false,
    protection: parseProtection({ state: 'unprotected' }, []),
    inOrca: true,
    servingBots: [],
    ...over
  }
}

test('repo names and storage keys', () => {
  assert.ok(isRepo('vikashruhilgit/loomwright-studio'))
  assert.ok(isRepo('acme/.github'))
  for (const bad of ['../x', 'a/..', 'a', 'a/b/c', '-a/b', 'a b/c', '']) assert.equal(isRepo(bad), false, bad)
  assert.equal(storageKey('Acme/Widgets'), 'project:acme/widgets')
})

test('draftProblems names every malformed field, and a missing base branch', () => {
  assert.deepEqual(draftProblems({ repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'ask' }), [])
  assert.deepEqual(draftProblems({ repo: 'acme/widgets', baseBranch: ' ', mergeRule: 'ask' }), ['baseBranch is missing'])
  const problems = draftProblems({
    repo: 'x',
    baseBranch: 'a..b',
    mergeRule: 'yolo',
    mergeMethod: 'octopus',
    deleteBranch: 'yes',
    requiredChecks: [3],
    devBot: '$(rm)',
    askVia: 'email'
  })
  assert.equal(problems.length, 8, problems.join('\n'))
  assert.deepEqual(draftProblems(null), ['project must be an object'])
})

test('auto-when-green is forced to ask when an approving review is required', () => {
  const guarded = parseProtection({ state: 'protected', body: LOOMWRIGHT_PROTECTION }, LOOMWRIGHT_RULES)
  assert.equal(effectiveRule('auto-when-green', guarded).rule, 'ask')
  assert.match(effectiveRule('auto-when-green', guarded).forcedBy ?? '', /requires 1 approving review/)
  assert.deepEqual(effectiveRule('ask', guarded), { rule: 'ask', forcedBy: null })
  const sandbox = parseProtection({ state: 'protected', body: SANDBOX_PROTECTION }, [])
  assert.deepEqual(effectiveRule('auto-when-green', sandbox), { rule: 'auto-when-green', forcedBy: null })
  // A ruleset alone (classic protection unreadable without admin) still forces it.
  const rulesOnly = parseProtection({ state: 'unreadable', why: 'needs admin on the repo' }, LOOMWRIGHT_RULES)
  assert.equal(effectiveRule('auto-when-green', rulesOnly).rule, 'ask')
})

test('parseProtection says what it read', () => {
  const lw = parseProtection({ state: 'protected', body: LOOMWRIGHT_PROTECTION }, LOOMWRIGHT_RULES)
  assert.equal(lw.classic, 'protected')
  assert.equal(lw.approvingReviews, 1)
  assert.deepEqual(lw.requiredChecks, ['ci'])
  assert.equal(lw.conversationResolution, true)
  assert.equal(lw.rulesetMergeMethods, null)
  assert.deepEqual(lw.read, [
    'Branch protection: 1 approving review(s) required, required checks: ci',
    'Ruleset (vikashruhilgit/loomwright): pull request rule, 1 approving review(s), threads must be resolved, merge methods merge/squash/rebase'
  ])
  const sandbox = parseProtection({ state: 'protected', body: SANDBOX_PROTECTION }, [])
  assert.deepEqual(sandbox.read, ['Branch protection: no review required, required checks: ci', 'Rulesets: none apply to this branch'])
  const none = parseProtection({ state: 'unprotected' }, [])
  assert.equal(none.approvingReviews, 0)
  assert.deepEqual(none.read, ['Branch protection: none on this branch', 'Rulesets: none apply to this branch'])
  const squashOnly = parseProtection({ state: 'unprotected' }, [
    { type: 'pull_request', parameters: { required_approving_review_count: 0, allowed_merge_methods: ['squash'] } },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build' }] } }
  ])
  assert.deepEqual(squashOnly.rulesetMergeMethods, ['squash'])
  assert.deepEqual(squashOnly.requiredChecks, ['build'])
})

test('settle refuses with a reason, and fills the defaults', () => {
  const draft = { repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'auto-when-green' as const }
  assert.deepEqual(settle(draft, probe({ status: 'unknown-repo', reason: 'acme/widgets was not found' }), NOW), {
    ok: false,
    reason: 'acme/widgets was not found'
  })
  assert.deepEqual(settle(draft, probe({ status: 'unknown-branch', reason: 'acme/widgets has no branch main' }), NOW), {
    ok: false,
    reason: 'acme/widgets has no branch main'
  })
  const squashOnly = probe({ protection: parseProtection({ state: 'unprotected' }, [{ type: 'pull_request', parameters: { allowed_merge_methods: ['squash'] } }]) })
  assert.deepEqual(settle({ ...draft, mergeMethod: 'merge' }, squashOnly, NOW), {
    ok: false,
    reason: 'a ruleset on main allows only squash merges, not merge'
  })
  const ok = settle(draft, probe({ inOrca: false }), NOW)
  assert.ok(ok.ok)
  if (!ok.ok) return
  assert.deepEqual(ok.project, {
    repo: 'acme/widgets',
    baseBranch: 'main',
    mergeRule: 'auto-when-green',
    effectiveRule: 'auto-when-green',
    forcedBy: null,
    mergeMethod: 'squash',
    deleteBranch: true,
    requiredChecks: 'all',
    loomwright: false,
    devBot: null,
    askVia: 'orca-item',
    mergers: [],
    askBeforePush: false,
    protection: probe().protection,
    savedAt: '2026-11-28T12:00:00.000Z'
  })
  assert.deepEqual(ok.notes, ['acme/widgets is not a project in Orca yet; add it before a dev bot can work it.'])
})

test('guard fields: mergers (pr-merge is implied, so dropped) and askBeforePush, with defaults', () => {
  const draft = { repo: 'acme/widgets', baseBranch: 'main', mergeRule: 'ask' as const }
  const saved = settle({ ...draft, mergers: [' loomwright@ci ', 'pr-merge', 'loomwright@ci'], askBeforePush: true }, probe(), NOW)
  assert.ok(saved.ok)
  if (!saved.ok) return
  assert.deepEqual(saved.project.mergers, ['loomwright@ci'])
  assert.equal(saved.project.askBeforePush, true)
  assert.deepEqual(draftProblems({ ...draft, mergers: ['has space'] }), [
    'mergers must be a list of at most 20 holder ids or prefix patterns ending in * (letters, digits and . _ : @ / + -)'
  ])
  assert.deepEqual(draftProblems({ ...draft, mergers: 'pr-merge' }), [
    'mergers must be a list of at most 20 holder ids or prefix patterns ending in * (letters, digits and . _ : @ / + -)'
  ])
  assert.deepEqual(draftProblems({ ...draft, askBeforePush: 'yes' }), ['askBeforePush must be true or false'])
  assert.deepEqual(draftProblems({ ...draft, mergers: [], askBeforePush: false }), [])
  assert.deepEqual(draftProblems({ ...draft, mergers: ['loomwright@*', 'ci-bot@host/*'] }), [])
  assert.equal(draftProblems({ ...draft, mergers: ['a*b'] }).length, 1)
})

const BOTS: BotRow[] = parseBotList(
  JSON.stringify({
    id: 'x',
    ok: true,
    result: {
      bots: [
        { name: 'Tony', agent: 'claude', paused: false, specialty: 'I run the other bots for my owner. I keep one board of everyone\'s tasks…' },
        {
          name: 'lw-dev',
          agent: 'claude',
          paused: false,
          specialty: 'I develop Loomwright and Selvedge (repo ai-agent-manager, github vikashruhilgit/loomwright, Selvedge in `selvedge/`)…'
        },
        {
          name: 'studio-dev',
          agent: 'claude',
          paused: false,
          specialty: 'I develop Loomwright Studio (repo loomwright-studio, github vikashruhilgit/loomwright-studio) in new child worktrees,…'
        },
        { name: 'orca-plugin-dev', agent: 'claude', paused: false, specialty: 'I build the Loomwright plugin for Orca: one owner per PR, a guard on push, merge and settings edits…' },
        { agent: 'claude' }
      ]
    }
  })
)

test('bots that serve a repo, from their descriptions', () => {
  assert.deepEqual(BOTS.map((b) => b.name), ['Tony', 'lw-dev', 'studio-dev', 'orca-plugin-dev'])
  assert.deepEqual(botsServing(BOTS, 'vikashruhilgit/loomwright'), ['lw-dev'])
  assert.deepEqual(botsServing(BOTS, 'VikashRuhilGit/Loomwright-Studio'), ['studio-dev'])
  assert.deepEqual(botsServing(BOTS, 'vikashruhilgit/studio-sandbox'), [])
  assert.deepEqual(reposNamed('see https://github.com/acme/widgets/pull/3 and acme/gears.'), ['acme/widgets', 'acme/gears'])
  assert.deepEqual(reposNamed('in `selvedge/` and src/a/b'), ['src/a'])
  assert.throws(() => parseBotList('{"ok":false,"error":{"message":"Orca is not running"}}'), /Orca is not running/)
})

test('next steps: adopt or propose a dev bot, and pr-merge once', () => {
  const project = { repo: 'vikashruhilgit/studio-sandbox', devBot: null } as ProjectSettings
  assert.deepEqual(nextSteps(project, ['lw-dev']), [
    { kind: 'propose-dev-bot', name: 'studio-sandbox-dev' },
    { kind: 'propose-pr-merge-bot', name: 'pr-merge' }
  ])
  assert.deepEqual(nextSteps({ ...project, devBot: 'studio-dev' }, ['studio-dev', 'pr-merge']), [{ kind: 'adopt-dev-bot', bot: 'studio-dev' }])
  assert.deepEqual(nextSteps(project, null), [{ kind: 'propose-dev-bot', name: 'studio-sandbox-dev' }])
})

test('next step guides: exact text to send, bot creation only as an orca bot create --offer card', () => {
  const repo = 'vikashruhilgit/studio-sandbox'
  const adopt = nextStepGuide({ kind: 'adopt-dev-bot', bot: 'studio-dev' }, repo)
  assert.equal(adopt.title, 'Give studio-dev the loomwright-handoff skill')
  assert.match(adopt.lines[0].text!, /^Install the loomwright-handoff skill: run `bash <checkout>\/skills\/loomwright-handoff\/install\.sh studio-dev`/)
  assert.match(adopt.lines[0].text!, /every PR you open on vikashruhilgit\/studio-sandbox/)

  const create = nextStepGuide({ kind: 'propose-dev-bot', name: 'studio-sandbox-dev' }, repo)
  assert.equal(create.lines[0].text, 'orca bot create --offer --name studio-sandbox-dev --purpose "I develop vikashruhilgit/studio-sandbox in child worktrees, take the PR claim on each PR I open, and hand ready PRs to pr-merge with the loomwright-handoff skill."')
  assert.match(create.lines[1].text!, /install\.sh studio-sandbox-dev/)
  assert.match(create.lines[0].where, /in its chat/)

  const merge = nextStepGuide({ kind: 'propose-pr-merge-bot', name: 'pr-merge' }, repo)
  assert.match(merge.lines[0].text!, /^orca bot create --offer --name pr-merge --purpose "[^"]+"$/)
  assert.match(merge.lines[1].where, /docs\/bots\/pr-merge\.md/)
})
