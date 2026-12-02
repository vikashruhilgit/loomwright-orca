// The daily usage budget in the Claude Code hook (requirement S3, S7): the UserPromptSubmit gate and
// the PreToolUse work-start check, run as Claude Code runs them (the committed lib/, a temp store
// through LOOMWRIGHT_GUARD_STORE), and the install entries. No network, no `claude`.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'
import { DEFAULT_BUDGET_SETTINGS, formatSettingsMirror } from '../../../src/budget'
import { runPromptHook } from './budget-prompt-core'
import { addHook, addPromptHook, hasPromptHook, hookCommand, parseSettings, promptHookCommand, PROMPT_TAG, removePromptHook, TAG } from './settings'

declare const process: { cwd(): string; env: Record<string, string | undefined>; execPath: string }

const ROOT = process.cwd()
const LIB = `${ROOT}/hooks/claim-guard/lib/hooks/claim-guard/src`
const NOW = Date.now()

/** A temp store with a cache `overBy` the 15% cap (negative: under), and a session-notes folder. */
function store(opts: { u?: number; d?: number; fresh?: boolean; settings?: Partial<typeof DEFAULT_BUDGET_SETTINGS> } = {}) {
  const dir = mkdtempSync(`${tmpdir()}/budget-hook-`)
  const at = new Date(opts.fresh === false ? NOW - 3 * 3_600_000 : NOW - 60_000).toISOString()
  writeFileSync(`${dir}/storage.json`, '{}')
  writeFileSync(
    `${dir}/usage-budget.json`,
    JSON.stringify({
      v: 1, probedAt: at, ok: true, utilization: opts.u ?? 0.92, resetsAt: new Date(NOW + 3 * 86_400_000 + 3_600_000).toISOString(), window: 'seven_day',
      dayStart: { date: new Date(NOW).toISOString().slice(0, 10), timezone: 'UTC', utilization: opts.d ?? 0.76, at: new Date(NOW - 30 * 60_000).toISOString(), why: 'test' },
      lastGoodAt: at, error: null, credit: null
    })
  )
  writeFileSync(`${dir}/usage-budget-settings.json`, formatSettingsMirror({ ...DEFAULT_BUDGET_SETTINGS, timezone: 'UTC', ...opts.settings }, [], NOW))
  const env = {
    LOOMWRIGHT_GUARD_STORE: `${dir}/storage.json`,
    LOOMWRIGHT_BUDGET_SESSION_DIR: `${dir}/sessions`,
    // This test may itself run inside an Orca worker: clear what would mark the spawned hook.
    ORCA_STRUCTURED_SESSION: '',
    ORCA_TERMINAL_HANDLE: '',
    LOOMWRIGHT_UNATTENDED: '',
    LOOMWRIGHT_RUN_ID: '',
    LOOMWRIGHT_BUDGET: ''
  }
  return { dir, env, done: () => rmSync(dir, { recursive: true, force: true }) }
}

const prompt = (session = 's1', transcript?: string) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, transcript_path: transcript, prompt: 'go', cwd: '/' })

function runCompiled(script: string, input: string, env: Record<string, string>) {
  return spawnSync(process.execPath, [`${LIB}/${script}`], { input, encoding: 'utf8', timeout: 20_000, env: { ...process.env, ...env } })
}

test('S3: over the cap, a bot session\'s prompt is blocked with decision: block and the reason (the compiled hook)', () => {
  const s = store()
  try {
    const run = runCompiled('budget-prompt.js', prompt(), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' })
    assert.equal(run.status, 0)
    const out = JSON.parse(run.stdout) as { decision: string; reason: string }
    assert.equal(out.decision, 'block')
    assert.match(out.reason, /^Loomwright budget: daily budget reached: today 16% of weekly used, cap 15% \(weekly 92%\)/)
    // Every prompt to a bot is new work: the next one is blocked too.
    assert.equal(JSON.parse(runCompiled('budget-prompt.js', prompt(), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }).stdout).decision, 'block')
  } finally {
    s.done()
  }
})

test('S3 / D4: a running worker\'s later prompt (a coordinator reply) is allowed; its first prompt was the new work', () => {
  const s = store({ u: 0.8 })
  try {
    const env = { ...s.env, LOOMWRIGHT_UNATTENDED: 'worker' }
    assert.equal(runPromptHook(prompt('w1'), env, '/nohome', NOW), null) // under the cap: starts
    // The day goes over while it runs: its next prompt is a reply, not new work.
    const over = store()
    try {
      const transcript = `${over.dir}/t.jsonl`
      writeFileSync(transcript, '{"type":"assistant","message":{}}\n')
      assert.equal(runPromptHook(prompt('w2', transcript), { ...over.env, LOOMWRIGHT_UNATTENDED: 'worker' }, '/nohome', NOW), null)
      assert.equal(JSON.parse(runPromptHook(prompt('w3'), { ...over.env, LOOMWRIGHT_UNATTENDED: 'worker' }, '/nohome', NOW) ?? '{}').decision, 'block')
      assert.equal(runPromptHook(prompt('a1'), { ...over.env, LOOMWRIGHT_UNATTENDED: 'automate', LOOMWRIGHT_RUN_ID: 'run-7' }, '/nohome', NOW), null)
    } finally {
      over.done()
    }
  } finally {
    s.done()
  }
})

test('S3 / D3: the owner\'s typed prompt over the cap is never blocked: one warning per session naming the numbers', () => {
  const s = store()
  try {
    const first = runCompiled('budget-prompt.js', prompt('owner'), s.env)
    assert.equal(first.status, 0)
    const out = JSON.parse(first.stdout) as { systemMessage: string; decision?: string }
    assert.equal(out.decision, undefined)
    assert.match(out.systemMessage, /daily budget reached: today 16% of weekly used, cap 15% \(weekly 92%\).*Your own prompts still run/)
    assert.equal(runCompiled('budget-prompt.js', prompt('owner'), s.env).stdout, '')
    // A structured orchestration worker is unattended without the marker; the owner's chat is not.
    const worker = runCompiled('budget-prompt.js', prompt('sw'), { ...s.env, ORCA_STRUCTURED_SESSION: '1', ORCA_TERMINAL_HANDLE: 'structworker_abc' })
    assert.equal(JSON.parse(worker.stdout).decision, 'block')
    const chat = runCompiled('budget-prompt.js', prompt('chat'), { ...s.env, ORCA_STRUCTURED_SESSION: '1', ORCA_TERMINAL_HANDLE: 'structured_chat' })
    assert.equal(JSON.parse(chat.stdout).decision, undefined)
  } finally {
    s.done()
  }
})

test('S3 / D5: at the weekly floor with today under the cap, a bot is blocked with the floor\'s reason', () => {
  const s = store({ u: 0.96, d: 0.93 })
  try {
    const out = JSON.parse(runCompiled('budget-prompt.js', prompt(), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }).stdout) as { reason: string }
    assert.match(out.reason, /weekly usage at 96% \(floor 95%\)/)
  } finally {
    s.done()
  }
})

test('S3: under the cap nothing is printed; LOOMWRIGHT_BUDGET=off and a disabled budget print nothing either', () => {
  const under = store({ u: 0.8 })
  const over = store({ settings: { enabled: false } })
  try {
    assert.equal(runCompiled('budget-prompt.js', prompt(), { ...under.env, LOOMWRIGHT_UNATTENDED: 'bot' }).stdout, '')
    const off = store()
    try {
      assert.equal(runCompiled('budget-prompt.js', prompt(), { ...off.env, LOOMWRIGHT_UNATTENDED: 'bot', LOOMWRIGHT_BUDGET: 'off' }).stdout, '')
    } finally {
      off.done()
    }
    assert.equal(runCompiled('budget-prompt.js', prompt(), { ...over.env, LOOMWRIGHT_UNATTENDED: 'bot' }).stdout, '')
  } finally {
    under.done()
    over.done()
  }
})

test('S7: stale, missing or unreadable readings and an absent store allow, warning at most once per session; bad input prints nothing', () => {
  const stale = store({ fresh: false })
  try {
    const env = { ...stale.env, LOOMWRIGHT_UNATTENDED: 'bot' }
    const first = JSON.parse(runCompiled('budget-prompt.js', prompt('b'), env).stdout) as { systemMessage: string; decision?: string }
    assert.equal(first.decision, undefined)
    assert.match(first.systemMessage, /no fresh usage reading \(last 180 min ago\): budget not enforced/)
    assert.equal(runCompiled('budget-prompt.js', prompt('b'), env).stdout, '')
    writeFileSync(`${stale.dir}/usage-budget.json`, '{not json')
    assert.match(JSON.parse(runCompiled('budget-prompt.js', prompt('c'), env).stdout).systemMessage, /no usable usage reading/)
    const noStore = runCompiled('budget-prompt.js', prompt('d'), { ...env, LOOMWRIGHT_GUARD_STORE: `${stale.dir}/missing/storage.json` })
    assert.equal(noStore.status, 0)
    assert.match(JSON.parse(noStore.stdout).systemMessage, /budget not enforced/)
    const garbage = runCompiled('budget-prompt.js', 'not json', env)
    assert.equal(garbage.status, 0)
    assert.equal(garbage.stdout, '')
  } finally {
    stale.done()
  }
})

test('S3: PreToolUse: an unattended session\'s work-starting command over the cap is denied in the PreToolUse shape; other commands are not', () => {
  const s = store()
  try {
    const tool = (command: string, extra: Record<string, string> = {}) =>
      runCompiled('main.js', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/' }), {
        ...s.env,
        LOOMWRIGHT_CLAIM_OWNERS: '',
        LOOMWRIGHT_CLAIM_GH: '/nonexistent/gh',
        LOOMWRIGHT_UNATTENDED: 'worker',
        ...extra
      })
    const denied = tool('orca orchestration worker-start --spec "next item" --json')
    const out = JSON.parse(denied.stdout) as { hookSpecificOutput: Record<string, string> }
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /daily budget reached.*Refused: an orchestration worker/)
    assert.equal(JSON.parse(tool('claude -p "next"').stdout).hookSpecificOutput.permissionDecision, 'deny')
    assert.equal(tool('npm test && cat README.md').stdout, '')
    assert.equal(tool('claude -p "phase 2"', { LOOMWRIGHT_RUN_ID: 'r1' }).stdout, '') // Q1: the session's own run
    assert.equal(tool('claude -p x', { LOOMWRIGHT_UNATTENDED: '' }).stdout, '') // the owner's session
    assert.equal(tool('claude -p x', { LOOMWRIGHT_BUDGET: 'off' }).stdout, '')
    assert.equal(tool('claude -p x', { LOOMWRIGHT_CLAIM_GUARD: 'off' }).stdout.includes('deny'), true) // the claim guard's switch is not the budget's
  } finally {
    s.done()
  }
})

/** Every module a compiled entry loads, followed through relative require()s. */
function requireGraph(entry: string): Map<string, string[]> {
  const graph = new Map<string, string[]>()
  const visit = (file: string) => {
    if (graph.has(file)) return
    const deps = [...readFileSync(file, 'utf8').matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1])
    graph.set(file, deps)
    const dir = file.slice(0, file.lastIndexOf('/'))
    for (const d of deps) {
      if (!d.startsWith('.')) continue
      const out: string[] = []
      for (const p of `${dir}/${d}.js`.split('/')) {
        if (p === '..') out.pop()
        else if (p !== '.') out.push(p)
      }
      visit(out.join('/'))
    }
  }
  visit(entry)
  return graph
}

test('S3: the prompt hook and the budget gate cannot spawn or reach the network: no child_process, http or net in what they load', () => {
  for (const entry of [`${LIB}/budget-prompt.js`, `${ROOT}/hooks/claim-guard/lib/src/budget-gate.js`, `${LIB}/budget-io.js`]) {
    for (const [file, deps] of requireGraph(entry)) {
      for (const d of deps) assert.ok(!/child_process|^node:(http|https|net|dgram|tls)$/.test(d), `${file} requires ${d}`)
    }
  }
})

// --- Install --------------------------------------------------------------------------------

test('install: the UserPromptSubmit entry is added once, beside other prompt hooks, and removed alone', () => {
  const other = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo theirs' }] }] }, model: 'opus' }
  const cmd = promptHookCommand('/usr/bin/node', '/c/hooks/claim-guard/lib/hooks/claim-guard/src/budget-prompt.js')
  assert.ok(cmd.endsWith(PROMPT_TAG))
  const once = addPromptHook(other, cmd)
  assert.equal(hasPromptHook(once), true)
  assert.deepEqual(addPromptHook(once, cmd), once)
  const groups = (once.hooks as { UserPromptSubmit: unknown[] }).UserPromptSubmit
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[1], { hooks: [{ type: 'command', command: cmd, timeout: 10 }] })
  const moved = addPromptHook(once, promptHookCommand('/usr/bin/node', '/d/budget-prompt.js'))
  assert.equal((moved.hooks as { UserPromptSubmit: unknown[] }).UserPromptSubmit.length, 2)
  assert.deepEqual(removePromptHook(once), other)
  assert.deepEqual(removePromptHook(addPromptHook({}, cmd)), {})
})

test('install.sh --dry-run on a copy shows both entries (PreToolUse claim guard, UserPromptSubmit budget gate); uninstall removes both', () => {
  const dir = mkdtempSync(`${tmpdir()}/budget-install-`)
  try {
    const settings = `${dir}/settings.json`
    writeFileSync(settings, JSON.stringify({ model: 'opus' }, null, 2))
    const env = { ...process.env, CLAUDECODE: '' }
    const dry = spawnSync('bash', [`${ROOT}/hooks/claim-guard/install.sh`, '--dry-run', '--settings', settings, '--node', process.execPath], { encoding: 'utf8', env })
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /"PreToolUse"/)
    assert.match(dry.stdout, /"UserPromptSubmit"/)
    assert.match(dry.stdout, /budget-prompt\.js' # loomwright-budget-prompt/)
    assert.equal(readFileSync(settings, 'utf8'), JSON.stringify({ model: 'opus' }, null, 2)) // dry run: unchanged
    const real = spawnSync('bash', [`${ROOT}/hooks/claim-guard/install.sh`, '--settings', settings, '--node', process.execPath], { encoding: 'utf8', env })
    assert.equal(real.status, 0, real.stderr)
    const installed = parseSettings(readFileSync(settings, 'utf8'))
    assert.equal(hasPromptHook(installed), true)
    assert.ok(JSON.stringify(installed).includes(TAG))
    assert.deepEqual(addHook(installed, hookCommand(process.execPath, `${LIB}/main.js`)), installed)
    const un = spawnSync('bash', [`${ROOT}/hooks/claim-guard/uninstall.sh`, '--settings', settings], { encoding: 'utf8', env })
    assert.equal(un.status, 0, un.stderr)
    assert.deepEqual(parseSettings(readFileSync(settings, 'utf8')), { model: 'opus' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- Credit bots (requirement S13, owner answers Q2-Q4, Q7) --------------------------------------

const HOME = '/Users/fixture-owner'
const AUTOMATION = 'Hourly sweep, acting for the owner (item 14). Check each bot.'
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')

/** A store under the subscription cap whose billing state has lw-dev on the key and tony on the
 *  subscription, credit bots at `total` dollars today, and one enabled automation's prompt. */
function creditStore(total: number, settings: Partial<typeof DEFAULT_BUDGET_SETTINGS> = {}) {
  const s = store({ u: 0.8, settings })
  const today = new Date(NOW).toISOString().slice(0, 10)
  writeFileSync(`${s.dir}/billing-state.json`, JSON.stringify({
    v: 1, writtenAt: new Date(NOW - 60_000).toISOString(), keyPresent: true, test: { at: new Date(NOW).toISOString(), result: 'passed', why: 'ok' },
    bots: [
      { name: 'lw-dev', source: 'api-key', label: 'api-key', helper: 'ours', warnings: [] },
      { name: 'tony', source: 'subscription', label: 'subscription (override)', helper: null, warnings: [] }
    ],
    warnings: [], reverts: [],
    credit: { date: today, at: new Date(NOW - 60_000).toISOString(), timezone: 'UTC', totalUsd: total, perBot: { 'lw-dev': { usd: total, since: `${today}T00:00:00.000Z`, files: 1 } }, source: 'token-estimate', errors: [] },
    automationHashes: [sha(AUTOMATION), sha(AUTOMATION.slice(0, 160))]
  }))
  return s
}
const botPrompt = (bot: string | null, text: string, session = 'c1') =>
  JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt: text, cwd: bot ? `${HOME}/.orca/bots/${bot}` : `${HOME}/orca/workspaces/repo/lane` })

test('S13 AC8: credit bots at $5.00 and no cap set: an automation\'s prompt to a credit bot is blocked with binding: credit (the compiled hook)', () => {
  const s = creditStore(5)
  try {
    const run = spawnSync(process.execPath, [`${LIB}/budget-prompt.js`], { input: botPrompt('lw-dev', `[Orca: your other chats active in the last 48 h.]\n<<<\nchat:x "t" 1m ago\n>>>\n\n${AUTOMATION}`), encoding: 'utf8', timeout: 20_000, env: { ...process.env, ...s.env, HOME, LOOMWRIGHT_UNATTENDED: 'bot' } })
    assert.equal(run.status, 0)
    const out = JSON.parse(run.stdout) as { decision: string; reason: string }
    assert.equal(out.decision, 'block')
    assert.match(out.reason, /binding: credit/)
    // Orca mail to it is blocked too.
    const mail = JSON.parse(runPromptHook(botPrompt('lw-dev', '──── From: STRUCTWORKER_1 (structworker_1) (status) ────\nSubject: done'), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }, HOME, NOW) ?? '{}')
    assert.equal(mail.decision, 'block')
  } finally {
    s.done()
  }
})

test('S13 AC8 + Q4: over the credit cap the owner\'s typed prompt to a credit bot is warned once, never blocked', () => {
  const s = creditStore(6)
  try {
    const env = { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }
    const first = JSON.parse(runPromptHook(botPrompt('lw-dev', 'What is pending?', 'o1'), env, HOME, NOW) ?? '{}') as { systemMessage?: string; decision?: string }
    assert.equal(first.decision, undefined)
    assert.match(first.systemMessage ?? '', /Your own prompts to this bot still run/)
    assert.equal(runPromptHook(botPrompt('lw-dev', 'And now?', 'o1'), env, HOME, NOW), null) // once per session
  } finally {
    s.done()
  }
})

test('S13 AC8: over the credit cap, a subscription bot, a worker and the owner\'s own sessions are not affected', () => {
  const s = creditStore(50)
  try {
    // tony is on the subscription (under its cap): allowed.
    assert.equal(runPromptHook(botPrompt('tony', AUTOMATION), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }, HOME, NOW), null)
    // A worker in a project workspace (Q7: work is the subscription).
    assert.equal(runPromptHook(botPrompt(null, 'You are a dispatched worker.', 'w1'), { ...s.env, LOOMWRIGHT_UNATTENDED: 'worker' }, HOME, NOW), null)
    // The owner's own session.
    assert.equal(runPromptHook(botPrompt(null, 'hi', 'me1'), s.env, HOME, NOW), null)
    // LOOMWRIGHT_BUDGET=off lets even the credit bot through.
    assert.equal(runPromptHook(botPrompt('lw-dev', AUTOMATION), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot', LOOMWRIGHT_BUDGET: 'off' }, HOME, NOW), null)
  } finally {
    s.done()
  }
})

test('S13: under the credit cap a credit bot runs even when the subscription day is over (a credit session does not use the weekly limit)', () => {
  const s = creditStore(1)
  try {
    writeFileSync(`${s.dir}/usage-budget.json`, readFileSync(`${s.dir}/usage-budget.json`, 'utf8').replace('"utilization":0.8', '"utilization":0.99'))
    assert.equal(runPromptHook(botPrompt('lw-dev', AUTOMATION), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }, HOME, NOW), null)
    // tony, on the subscription, is over the weekly floor: blocked as before (S3).
    assert.equal(JSON.parse(runPromptHook(botPrompt('tony', AUTOMATION), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }, HOME, NOW) ?? '{}').decision, 'block')
  } finally {
    s.done()
  }
})

test('S13: a set cap above the spend allows; the per-bot cap blocks one bot', () => {
  const s = creditStore(6, { creditDailyUsd: 10 })
  try {
    assert.equal(runPromptHook(botPrompt('lw-dev', AUTOMATION), { ...s.env, LOOMWRIGHT_UNATTENDED: 'bot' }, HOME, NOW), null)
  } finally {
    s.done()
  }
  const p = creditStore(3, { creditDailyUsd: 10, botCreditDailyUsd: 2 })
  try {
    assert.match(JSON.parse(runPromptHook(botPrompt('lw-dev', AUTOMATION), { ...p.env, LOOMWRIGHT_UNATTENDED: 'bot' }, HOME, NOW) ?? '{}').reason, /this bot's daily credit cap reached/)
  } finally {
    p.done()
  }
})
