// The daily usage budget in the Claude Code hook (requirement S3, S7): the UserPromptSubmit gate and
// the PreToolUse work-start check, run as Claude Code runs them (the committed lib/, a temp store
// through LOOMWRIGHT_GUARD_STORE), and the install entries. No network, no `claude`.
import { spawnSync } from 'node:child_process'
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
