// Where the budget enforces (requirement S3, D3, D4, lw-dev Q1): who is unattended, which prompts
// and commands are new work, and what each gate answers over and under the cap.
import { assert, test } from 'orca/testing'
import { DEFAULT_BUDGET_SETTINGS, type BudgetState } from './budget'
import {
  findWorkStarts,
  isWorkerDispatch,
  newWorkStarts,
  promptGate,
  promptIsNewWork,
  terminalPromptIsNewWork,
  toolGate,
  unattendedKind,
  type GateInput
} from './budget-gate'

const TZ = 'Asia/Kolkata'
const NOW = Date.parse('2026-11-30T16:30:00Z')
const SETTINGS = { ...DEFAULT_BUDGET_SETTINGS, timezone: TZ }

function cache(u: number, d: number, over: Partial<BudgetState> = {}): BudgetState {
  return {
    v: 1,
    probedAt: '2026-11-30T16:25:00Z',
    ok: true,
    utilization: u,
    resetsAt: '2026-12-06T17:00:00Z',
    window: 'seven_day',
    dayStart: { date: '2026-11-30', timezone: TZ, utilization: d, at: '2026-11-29T18:00:00Z', why: '' },
    lastGoodAt: '2026-11-30T16:25:00Z',
    error: null,
    credit: null,
    ...over
  }
}
const OVER: GateInput = { now: NOW, state: cache(0.92, 0.76), settings: SETTINGS }
const UNDER: GateInput = { now: NOW, state: cache(0.8, 0.76), settings: SETTINGS }
const FLOOR: GateInput = { now: NOW, state: cache(0.96, 0.93), settings: SETTINGS }
const STALE: GateInput = { now: NOW, state: cache(0.99, 0.5, { lastGoodAt: '2026-11-30T15:00:00Z' }), settings: SETTINGS }

test('S3 / D3: the marker makes a session unattended; a structured orchestration worker counts too; the owner\'s chat does not', () => {
  assert.equal(unattendedKind({ LOOMWRIGHT_UNATTENDED: 'bot' }), 'bot')
  assert.equal(unattendedKind({ LOOMWRIGHT_UNATTENDED: 'automate' }), 'automate')
  assert.equal(unattendedKind({ LOOMWRIGHT_UNATTENDED: 'something-new' }), 'other')
  assert.equal(unattendedKind({ ORCA_STRUCTURED_SESSION: '1', ORCA_TERMINAL_HANDLE: 'structworker_2c7ba706' }), 'worker')
  assert.equal(unattendedKind({ ORCA_STRUCTURED_SESSION: '1', ORCA_TERMINAL_HANDLE: 'structured_chat_1' }), null)
  assert.equal(unattendedKind({ ORCA_TERMINAL_HANDLE: 'term_1' }), null)
  assert.equal(unattendedKind({}), null)
  assert.equal(unattendedKind({ LOOMWRIGHT_UNATTENDED: '  ' }), null)
})

test('D4: every prompt to a bot is new work; for workers and runs only the first, and not a phase of a running run', () => {
  assert.equal(promptIsNewWork('bot', {}, false), true)
  assert.equal(promptIsNewWork('worker', {}, true), true)
  assert.equal(promptIsNewWork('worker', {}, false), false)
  assert.equal(promptIsNewWork('automate', {}, false), false)
  assert.equal(promptIsNewWork('automate', { LOOMWRIGHT_RUN_ID: 'run-7' }, true), false)
  assert.equal(promptIsNewWork('launch-pad', {}, true), true)
})

test('S3: the commands that start new work, through prefixes, wrappers, bash -c and substitutions', () => {
  const starts = (line: string) => findWorkStarts(line, null).map((s) => s.what)
  assert.deepEqual(starts('orca orchestration worker-start --from x --spec "fix it" --json'), ['an orchestration worker'])
  assert.deepEqual(starts('/Applications/Orca.app/Contents/Resources/bin/orca automations run --id abc'), ['an automation run'])
  assert.deepEqual(starts('claude -p "do the thing"'), ['a new claude session'])
  assert.deepEqual(starts('cd /w && nohup claude --agent loomwright:worker --print x &'), ['a new claude session'])
  assert.deepEqual(starts('X=1 env FOO=bar timeout 60 claude -p hi'), ['a new claude session'])
  assert.deepEqual(starts('bash -c "claude -p hi"'), ['a new claude session'])
  assert.deepEqual(starts('out=$(claude -p "summarise")'), ['a new claude session'])
  assert.deepEqual(starts('bash ~/.claude/plugins/cache/atelier/loomwright/18.2.0/scripts/automate-lanes.sh --run r1'), ['Loomwright automate-lanes.sh'])
  assert.deepEqual(starts('"$LW/scripts/launch-pad-phase.sh" plan'), ['Loomwright launch-pad-phase.sh'])
  // Running steps: anything else.
  for (const line of ['git push origin HEAD', 'gh pr create --fill', 'npm test', 'claude --version', 'claude mcp list', 'orca orchestration send --type worker_done', 'orca automations list', 'echo "claude -p"']) {
    assert.deepEqual(starts(line), [], line)
  }
})

test('Q1: a spawn carrying the session\'s own LOOMWRIGHT_RUN_ID (inherited or as a prefix) is a running step; another or none is new work', () => {
  const own = { LOOMWRIGHT_RUN_ID: 'run-7', LOOMWRIGHT_UNATTENDED: 'automate' }
  assert.deepEqual(newWorkStarts('claude -p phase-2', own), [])
  assert.deepEqual(newWorkStarts('LOOMWRIGHT_RUN_ID=run-7 claude -p phase-2', own), [])
  assert.deepEqual(newWorkStarts('env LOOMWRIGHT_RUN_ID=run-7 bash scripts/automate-wave.sh', own), [])
  assert.equal(newWorkStarts('LOOMWRIGHT_RUN_ID=run-8 claude -p other-item', own).length, 1)
  assert.equal(newWorkStarts('env -u LOOMWRIGHT_RUN_ID claude -p x', own).length, 1)
  assert.equal(newWorkStarts('env -i PATH=/bin claude -p x', own).length, 1)
  assert.equal(newWorkStarts('claude -p x', { LOOMWRIGHT_UNATTENDED: 'automate' }).length, 1)
  assert.equal(newWorkStarts('LOOMWRIGHT_RUN_ID=run-7 claude -p x', { LOOMWRIGHT_UNATTENDED: 'automate' }).length, 1)
})

test('S3: over the cap, an unattended session\'s work-starting command is refused; git push, gh pr create and tests are not', () => {
  const env = { LOOMWRIGHT_UNATTENDED: 'worker' }
  const denied = toolGate({ env, command: 'orca orchestration worker-start --spec x', read: () => OVER })
  assert.ok(denied)
  assert.match(denied.deny, /daily budget reached/)
  assert.match(denied.deny, /Refused: an orchestration worker/)
  for (const command of ['git push origin HEAD', 'gh pr create --fill', 'npm test', 'cat README.md']) {
    assert.equal(toolGate({ env, command, read: () => OVER }), null, command)
  }
  assert.equal(toolGate({ env, command: 'claude -p x', read: () => UNDER }), null)
  assert.equal(toolGate({ env, command: 'claude -p x', read: () => STALE }), null) // fail open
  assert.ok(toolGate({ env, command: 'claude -p x', read: () => FLOOR })?.deny.match(/weekly usage at 96%/))
})

test('S3: the owner\'s sessions and LOOMWRIGHT_BUDGET=off are never refused, and the cache is only read for a work start', () => {
  let reads = 0
  const read = () => {
    reads++
    return OVER
  }
  assert.equal(toolGate({ env: {}, command: 'claude -p x', read }), null)
  assert.equal(toolGate({ env: { LOOMWRIGHT_UNATTENDED: 'bot', LOOMWRIGHT_BUDGET: 'off' }, command: 'claude -p x', read }), null)
  assert.equal(toolGate({ env: { LOOMWRIGHT_UNATTENDED: 'bot' }, command: 'git status', read }), null)
  assert.equal(reads, 0)
})

test('S3 / D4: the prompt gate: a bot over the cap is blocked; a running worker\'s reply is not; the owner is warned, never blocked', () => {
  const bot = promptGate({ ...OVER, env: { LOOMWRIGHT_UNATTENDED: 'bot' }, firstPrompt: false })
  assert.equal(bot.action, 'block')
  assert.match((bot as { reason: string }).reason, /daily budget reached: today 16% of weekly used, cap 15%/)
  assert.deepEqual(promptGate({ ...OVER, env: { LOOMWRIGHT_UNATTENDED: 'worker' }, firstPrompt: false }), { action: 'allow', message: null })
  assert.equal(promptGate({ ...OVER, env: { LOOMWRIGHT_UNATTENDED: 'worker' }, firstPrompt: true }).action, 'block')
  assert.deepEqual(promptGate({ ...OVER, env: { LOOMWRIGHT_UNATTENDED: 'automate', LOOMWRIGHT_RUN_ID: 'r1' }, firstPrompt: true }), { action: 'allow', message: null })
  const owner = promptGate({ ...OVER, env: {}, firstPrompt: true })
  assert.equal(owner.action, 'warn')
  assert.match((owner as { message: string }).message, /today 16% of weekly used, cap 15% \(weekly 92%\).*Your own prompts still run/)
  assert.deepEqual(promptGate({ ...UNDER, env: { LOOMWRIGHT_UNATTENDED: 'bot' }, firstPrompt: false }), { action: 'allow', message: null })
  assert.equal(promptGate({ ...FLOOR, env: { LOOMWRIGHT_UNATTENDED: 'bot' }, firstPrompt: false }).action, 'block')
  assert.deepEqual(promptGate({ ...OVER, env: { LOOMWRIGHT_UNATTENDED: 'bot', LOOMWRIGHT_BUDGET: 'off' }, firstPrompt: false }), { action: 'allow', message: null })
})

test('S7: with no fresh reading the prompt gate allows, with a warning (never a block)', () => {
  for (const env of [{ LOOMWRIGHT_UNATTENDED: 'bot' }, {}]) {
    const g = promptGate({ ...STALE, env, firstPrompt: true })
    assert.equal(g.action, 'warn')
    assert.match((g as { message: string }).message, /budget not enforced/)
  }
})

test('S3: past the budget-day boundary, before the probe re-baselines, today counts as 0 (not over); the floor still applies', () => {
  const nextDay = Date.parse('2026-11-30T17:05:00Z') // the day ended at 17:00Z (22:30 IST)
  const yesterdayOver = { now: nextDay, state: cache(0.92, 0.76, { lastGoodAt: '2026-11-30T16:55:00Z' }), settings: SETTINGS }
  assert.equal(promptGate({ ...yesterdayOver, env: { LOOMWRIGHT_UNATTENDED: 'bot' }, firstPrompt: false }).action, 'allow')
  const floor = { now: nextDay, state: cache(0.96, 0.9, { lastGoodAt: '2026-11-30T16:55:00Z' }), settings: SETTINGS }
  assert.equal(promptGate({ ...floor, env: { LOOMWRIGHT_UNATTENDED: 'bot' }, firstPrompt: false }).action, 'block')
})

test('S3: Orca terminal prompts: a worker dispatch and an automation\'s prompt are new work; a reply, an owner\'s launch and terminal sends are not', () => {
  const dispatch = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n=== TASK ===\nBuild it'
  assert.equal(isWorkerDispatch(dispatch), true)
  const base = { automationPrompts: ['Run the hourly sweep'], launchedUnattended: false, promptsSeen: 0 }
  assert.deepEqual(terminalPromptIsNewWork({ ...base, inputKind: 'orchestration', prompt: dispatch }), { newWork: true, why: 'an orchestration worker dispatch' })
  assert.deepEqual(terminalPromptIsNewWork({ ...base, inputKind: 'orchestration', prompt: 'Answer: use main.' }), { newWork: false, why: 'a reply into a running worker' })
  assert.deepEqual(terminalPromptIsNewWork({ ...base, inputKind: 'launch', prompt: ' Run the hourly sweep ' }), { newWork: true, why: 'an automation run' })
  assert.equal(terminalPromptIsNewWork({ ...base, inputKind: 'launch', prompt: 'Fix issue #12' }).newWork, false)
  assert.equal(terminalPromptIsNewWork({ ...base, inputKind: 'launch', prompt: 'Fix issue #12', launchedUnattended: true }).newWork, true)
  assert.equal(terminalPromptIsNewWork({ ...base, inputKind: 'launch', prompt: 'again', launchedUnattended: true, promptsSeen: 1 }).newWork, false)
  assert.equal(terminalPromptIsNewWork({ ...base, inputKind: 'driving', prompt: 'Run the hourly sweep' }).newWork, false)
})
