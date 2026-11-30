// The budget in the plugin worker (requirement S2, S5, S7) over a temp store folder: the probe
// writes the cache atomically under a lock (two at once cannot interleave), a failed probe keeps
// the last reading, the settings mirror follows Orca's settings, and `budget.status` decides from
// the cache and the live settings without probing.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { BUDGET_SETTINGS_FILE, BUDGET_STATE_FILE, parseBudgetState, parseSettingsMirror } from './budget'
import { LOCK_FILE, LOCK_STALE_MS, nodeBudgetFs, PROBE_ARGS, probeEnv, probeOnce, registerBudget, type BudgetDeps } from './budget-worker'

declare const process: { cwd(): string }

const fixture = (name: string) => readFileSync(`${process.cwd()}/src/fixtures/budget/${name}`, 'utf8')
const NOW = Date.parse('2026-11-30T16:30:00Z')

function tempStore(): string {
  return mkdtempSync(`${tmpdir()}/budget-worker-`)
}

function deps(dir: string, over: Partial<BudgetDeps> = {}): BudgetDeps & { calls: number } {
  const d = {
    calls: 0,
    storeDir: () => dir,
    fs: nodeBudgetFs(),
    now: () => NOW,
    timers: false,
    runProbe: async () => {
      d.calls++
      return fixture('probe-unified.jsonl')
    },
    ...over
  }
  return d
}

function cache(dir: string) {
  return parseBudgetState(readFileSync(`${dir}/${BUDGET_STATE_FILE}`, 'utf8'))
}

test('S2: one probe writes the cache with the reading, its baseline and the probe cost, and removes its lock', async () => {
  const dir = tempStore()
  try {
    const run = await probeOnce(deps(dir), 'Asia/Kolkata')
    assert.equal(run.ran, true)
    const state = cache(dir)
    assert.ok(state && typeof state === 'object')
    assert.equal(state.utilization, 0.81)
    assert.equal(state.resetsAt, '2026-11-30T17:00:00.000Z')
    assert.equal(state.lastGoodAt, '2026-11-30T16:30:00.000Z')
    assert.equal(state.dayStart?.why, 'first reading')
    assert.equal(state.probeCost?.probes, 1)
    assert.deepEqual(readdirSync(dir).sort(), [BUDGET_STATE_FILE]) // no lock or temp file left
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S2: a failed, timed-out or window-less probe keeps the last reading, sets ok false and error, and leaves lastGoodAt', async () => {
  const dir = tempStore()
  try {
    let now = NOW
    await probeOnce(deps(dir, { now: () => now }), 'Asia/Kolkata')
    const failures: BudgetDeps['runProbe'][] = [
      async () => {
        throw new Error('Command failed: claude (timed out after 90000 ms)')
      },
      async () => fixture('probe-no-window.jsonl')
    ]
    for (const runProbe of failures) {
      now += 15 * 60_000
      const run = await probeOnce(deps(dir, { now: () => now, runProbe }), 'Asia/Kolkata')
      assert.equal(run.ran, true)
      const state = cache(dir)
      assert.ok(state && typeof state === 'object')
      assert.equal(state.ok, false)
      assert.ok(state.error)
      assert.equal(state.utilization, 0.81)
      assert.equal(state.lastGoodAt, '2026-11-30T16:30:00.000Z')
    }
    assert.match(String((cache(dir) as { error: string }).error), /below warning threshold/)
    assert.equal(readdirSync(dir).includes(LOCK_FILE), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S2: two probes at once (two workers, one store) cannot interleave: one runs, the other skips, the file is whole', async () => {
  const dir = tempStore()
  try {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow = deps(dir, {
      runProbe: async () => {
        await gate
        return fixture('probe-unified.jsonl')
      }
    })
    const other = deps(dir)
    const first = probeOnce(slow, 'Asia/Kolkata')
    const second = await probeOnce(other, 'Asia/Kolkata')
    assert.deepEqual(second, { ran: false, why: 'another probe is running (lock held)' })
    assert.equal(other.calls, 0)
    release()
    assert.equal((await first).ran, true)
    assert.equal((cache(dir) as { utilization: number }).utilization, 0.81)
    // Many writers racing the atomic write: every read in between is whole JSON.
    const fs = nodeBudgetFs()
    const file = `${dir}/race.json`
    for (let i = 0; i < 50; i++) {
      fs.writeAtomic(file, JSON.stringify({ i, pad: 'x'.repeat(5000) }))
      assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { i: number }).i, i)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S2: a lock left by a probe that died is taken over once it is older than two timeouts', async () => {
  const dir = tempStore()
  try {
    writeFileSync(`${dir}/${LOCK_FILE}`, String(NOW - 60_000))
    assert.equal((await probeOnce(deps(dir), 'UTC')).ran, false)
    writeFileSync(`${dir}/${LOCK_FILE}`, String(NOW - LOCK_STALE_MS - 1))
    assert.equal((await probeOnce(deps(dir), 'UTC')).ran, true)
    assert.equal(readdirSync(dir).includes(LOCK_FILE), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S2: the probe is the minimal call, attended and exempt from the budget gate', () => {
  assert.deepEqual([...PROBE_ARGS], ['-p', 'Reply with the single word: ok', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--max-turns', '1', '--no-session-persistence'])
  const env = probeEnv({ HOME: '/h', LOOMWRIGHT_UNATTENDED: 'bot', PATH: '/x' }, ['/x', '/opt/homebrew/bin'])
  assert.equal(env.LOOMWRIGHT_UNATTENDED, undefined)
  assert.equal(env.LOOMWRIGHT_BUDGET, 'off')
  assert.equal(env.PATH, '/x:/opt/homebrew/bin')
  assert.equal(env.HOME, '/h')
})

test('S2: only the worker\'s timer runs the probe: nothing else in src/, cli/ or the hook calls it', () => {
  const callers: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = `${dir}/${name}`
      if (name === 'lib' || name === 'fixtures' || name.endsWith('.test.ts')) continue
      if (!name.includes('.')) walk(path)
      else if (name.endsWith('.ts') && /probeOnce\(|runProbe\(|PROBE_ARGS/.test(readFileSync(path, 'utf8'))) callers.push(path.slice(process.cwd().length + 1))
    }
  }
  for (const dir of ['src', 'cli/src', 'hooks/claim-guard/src']) walk(`${process.cwd()}/${dir}`)
  assert.deepEqual(callers.sort(), ['src/budget-worker.ts', 'src/worker.ts'])
})

// --- In the worker ---------------------------------------------------------------------------

async function mounted(dir: string, settings: Record<string, unknown>, over: Partial<BudgetDeps> = {}) {
  let api: OrcaWorkerApi | null = null
  const d = deps(dir, over)
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        api = orca
        registerBudget(orca, d)
      }
    },
    { host: mockHost({ settings: settings as never }) }
  )
  // Let activate's first settings read and mirror write land.
  await new Promise((resolve) => setTimeout(resolve, 20))
  return { worker, deps: d, orca: api! }
}

test('S5: the worker mirrors the effective budget settings on start and on every change; the decision uses a new cap at once, no probe', async () => {
  const dir = tempStore()
  try {
    writeFileSync(`${dir}/${BUDGET_STATE_FILE}`, JSON.stringify({
      v: 1, probedAt: '2026-11-30T16:25:00Z', ok: true, utilization: 0.9, resetsAt: '2026-12-06T17:00:00Z', window: 'seven_day',
      dayStart: { date: '2026-11-30', timezone: 'Asia/Kolkata', utilization: 0.76, at: '2026-11-29T18:00:00Z', why: 'new budget day' },
      lastGoodAt: '2026-11-30T16:25:00Z', error: null, credit: null
    }))
    const { worker, orca, deps: d } = await mounted(dir, { budgetDailyPercent: 15, budgetTimezone: 'Asia/Kolkata', budgetProbeMinutes: 20, budgetStaleMinutes: 30 })
    const mirror = parseSettingsMirror(readFileSync(`${dir}/${BUDGET_SETTINGS_FILE}`, 'utf8'))
    assert.equal(mirror.settings.dailyPercent, 15)
    assert.equal(mirror.settings.staleMinutes, 40) // raised to 2 × probe, and said so
    assert.equal((JSON.parse(readFileSync(`${dir}/${BUDGET_SETTINGS_FILE}`, 'utf8')) as { problems: string[] }).problems.length, 1)
    let status = await worker.request('budget.status')
    assert.equal(status.decision.verdict, 'allow') // today 14%
    assert.ok(status.warnings.some((w) => /budgetStaleMinutes/.test(w)))
    await orca.settings.set('budgetDailyPercent', 12)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(parseSettingsMirror(readFileSync(`${dir}/${BUDGET_SETTINGS_FILE}`, 'utf8')).settings.dailyPercent, 12)
    status = await worker.request('budget.status')
    assert.equal(status.decision.verdict, 'pause')
    assert.equal(status.decision.binding, 'daily')
    assert.equal(d.calls, 0) // budget.status never probes
    assert.ok(worker.posts.some((p) => p.event === 'budget.changed'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S7: no store, no cache or a stale cache: budget.status allows with the warning first; a store error is named', async () => {
  const dir = tempStore()
  try {
    const none = await mounted(dir, {})
    let status = await none.worker.request('budget.status')
    assert.equal(status.decision.verdict, 'allow-stale')
    assert.match(status.warnings[0], /no usage reading yet/)
    writeFileSync(`${dir}/${BUDGET_STATE_FILE}`, JSON.stringify({ v: 1, probedAt: '2026-11-30T15:43:00Z', ok: false, utilization: 0.99, resetsAt: null, window: 'seven_day', dayStart: null, lastGoodAt: '2026-11-30T15:43:00Z', error: 'claude probe exited non-zero', credit: null }))
    status = await none.worker.request('budget.status')
    assert.equal(status.decision.verdict, 'allow-stale')
    assert.equal(status.warnings[0], 'no fresh usage reading (last 47 min ago, probe error: claude probe exited non-zero): budget not enforced')
    assert.equal(status.error, 'claude probe exited non-zero')
    const lost = await mounted(dir, {}, {
      storeDir: () => {
        throw new Error('Loomwright store: two installs of loomwright-orca')
      }
    })
    status = await lost.worker.request('budget.status')
    assert.equal(status.decision.verdict, 'allow-stale')
    assert.match(status.storeError ?? '', /two installs/)
    assert.match(status.warnings[0], /two installs/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S5: a mirror that cannot be written is reported in budget.status', async () => {
  const dir = tempStore()
  try {
    const failing = { ...nodeBudgetFs(), writeAtomic: () => { throw new Error('EACCES: permission denied') } }
    const { worker } = await mounted(dir, {}, { fs: failing })
    const status = await worker.request('budget.status')
    assert.ok(status.warnings.some((w) => /mirror not written \(EACCES/.test(w)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- Terminal gates (S3) ---------------------------------------------------------------------

async function gated(dir: string, overCap: boolean, automations: string[] = []) {
  writeFileSync(`${dir}/${BUDGET_STATE_FILE}`, JSON.stringify({
    v: 1, probedAt: '2026-11-30T16:25:00Z', ok: true, utilization: overCap ? 0.92 : 0.8, resetsAt: '2026-12-06T17:00:00Z', window: 'seven_day',
    dayStart: { date: '2026-11-30', timezone: 'Asia/Kolkata', utilization: 0.76, at: '2026-11-29T18:00:00Z', why: '' },
    lastGoodAt: '2026-11-30T16:25:00Z', error: null, credit: null
  }))
  const recorded: string[] = []
  let gates: ReturnType<typeof registerBudget> | null = null
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) => {
        gates = registerBudget(orca, {
          ...deps(dir),
          recordWorker: (sessionId) => {
            recorded.push(sessionId)
            return { ok: true, note: 'written' }
          }
        })
      }
    },
    {
      host: mockHost({
        settings: { budgetTimezone: 'Asia/Kolkata' } as never,
        results: { 'automation.list': { automations: automations.map((prompt, i) => ({ id: `a${i}`, name: `auto ${i}`, agent: 'claude', prompt, promptTruncated: false, projectId: null, hostId: null, workspaceId: null, workspaceMode: 'existing', schedule: '0 * * * *', timezone: 'UTC', enabled: true, nextRunAt: null, lastRunAt: null, createdByThisPlugin: false })), truncated: false } }
      })
    }
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  return { worker, gates: gates!, recorded }
}

const DISPATCH = 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n=== TASK ===\nDo it'

test('S3: over the cap, agent.launch.before refuses a launch carrying the unattended marker; the owner\'s launch goes on', async () => {
  const dir = tempStore()
  try {
    const { worker } = await gated(dir, true)
    const launch = (env: Record<string, string>) => worker.hooks.fire('agent.launch.before', { agent: 'claude', workspaceId: null, workspaceKind: null, terminalId: 't1', command: 'claude', env })
    const denied = await launch({ LOOMWRIGHT_UNATTENDED: 'automation' })
    assert.equal(denied.kind, 'deny')
    assert.match((denied as { reason: string }).reason, /daily budget reached/)
    assert.equal((await launch({})).kind, 'continue')
    assert.equal((await launch({ LOOMWRIGHT_UNATTENDED: 'worker', LOOMWRIGHT_BUDGET: 'off' })).kind, 'continue')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S3: over the cap, agent.prompt.before refuses a worker dispatch and an automation\'s own prompt; a reply into a running worker and the owner\'s launch prompt go on', async () => {
  const dir = tempStore()
  try {
    const { worker } = await gated(dir, true, ['Run the hourly sweep'])
    const send = (terminalId: string, inputKind: 'launch' | 'orchestration' | 'driving', prompt: string) => worker.hooks.fire('agent.prompt.before', { agent: 'claude', terminalId, prompt, inputKind })
    assert.equal((await send('t1', 'orchestration', DISPATCH)).kind, 'deny')
    assert.equal((await send('t2', 'launch', 'Run the hourly sweep')).kind, 'deny')
    assert.equal((await send('t3', 'orchestration', 'Answer: yes, use main.')).kind, 'continue')
    assert.equal((await send('t4', 'launch', 'Fix issue #12 for me')).kind, 'continue')
    assert.equal((await send('t5', 'driving', 'continue')).kind, 'continue')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S3: in a worker terminal the budget knows, agent.tool.before refuses a work-starting command over the cap and lets git push and tests run', async () => {
  const dir = tempStore()
  try {
    const under = await gated(dir, false)
    assert.equal((await under.worker.hooks.fire('agent.prompt.before', { agent: 'claude', terminalId: 'w1', prompt: DISPATCH, inputKind: 'orchestration' })).kind, 'continue')
    assert.equal(under.gates.toolDenial('w1', 'orca orchestration worker-start --spec x'), null) // under the cap
    const over = await gated(dir, true)
    // The day went over after the worker started (gated() rewrote the cache): the terminal is known from its dispatch.
    assert.equal(under.gates.toolDenial('w1', 'orca orchestration worker-start --spec x')?.deny.includes('daily budget reached'), true)
    assert.equal(under.gates.toolDenial('w1', 'git push origin HEAD'), null)
    assert.equal(under.gates.toolDenial('w1', 'npm test'), null)
    assert.equal(under.gates.toolDenial('other', 'claude -p x'), null) // a terminal the budget does not know: the owner's
    assert.equal(over.gates.toolDenial('w1', 'claude -p x'), null) // this worker has not seen w1
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('S9: a dispatched worker\'s terminal reaching done records one worker line from its Claude session', async () => {
  const dir = tempStore()
  try {
    const { worker, recorded } = await gated(dir, false)
    await worker.hooks.fire('agent.prompt.before', { agent: 'claude', terminalId: 'w9', prompt: DISPATCH, inputKind: 'orchestration' })
    const status = (state: 'working' | 'done', terminalId = 'w9') => worker.emit('agent.status.changed', { workspaceId: null, paneKey: 'p', terminalId, state, receivedAt: NOW, sessionId: 'sess-9' })
    await status('working')
    await status('done')
    await status('done')
    await status('done', 'someone-else')
    assert.deepEqual(recorded, ['sess-9'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
