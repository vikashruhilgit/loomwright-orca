// The `budget` CLI (requirement S9-S11): fit / estimate / status against a fake store, every exit
// code, the pinned v1 JSON shapes, record's attribution from transcript fixtures, plan lines, a
// fake planner following S11's rule, and the compiled CLI reading a real temp store while
// writing nothing and spawning nothing.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { assert, test } from 'orca/testing'
import { decide, DEFAULT_BUDGET_SETTINGS, formatSettingsMirror, type BudgetState, type Reading } from '../../src/budget'
import { attribute, costWeight, estimate, maxOverlap, parseHistory, percentile, sizeBucket, transcriptTokens, usedBetween, type UnitLine } from '../../src/budget-history'
import { runBudget, type BudgetDeps } from './budget-core'

declare const process: { cwd(): string; execPath: string; env: Record<string, string | undefined> }

const TZ = 'Asia/Kolkata'
const NOW = Date.parse('2026-11-30T16:30:00Z')
const STORE = '/store'

function cache(u: number, d: number, over: Partial<BudgetState> = {}): BudgetState {
  return {
    v: 1,
    probedAt: '2026-11-30T16:24:00Z',
    ok: true,
    utilization: u,
    resetsAt: '2026-12-06T17:00:00Z',
    window: 'seven_day',
    dayStart: { date: '2026-11-30', timezone: TZ, utilization: d, at: '2026-11-29T18:30:12Z', why: 'new local day' },
    lastGoodAt: '2026-11-30T16:24:00Z',
    error: null,
    credit: null,
    ...over
  }
}

type Fake = BudgetDeps & { files: Map<string, string>; writes: string[]; transcripts: Map<string, string> }

function fake(opts: { state?: BudgetState | string | null; history?: string; transcripts?: Record<string, string>; now?: number; settings?: Partial<typeof DEFAULT_BUDGET_SETTINGS> } = {}): Fake {
  const files = new Map<string, string>()
  const settings = { ...DEFAULT_BUDGET_SETTINGS, timezone: TZ, ...opts.settings }
  files.set(`${STORE}/usage-budget-settings.json`, formatSettingsMirror(settings, [], NOW))
  if (opts.state !== undefined && opts.state !== null) files.set(`${STORE}/usage-budget.json`, typeof opts.state === 'string' ? opts.state : JSON.stringify(opts.state))
  if (opts.history) files.set(`${STORE}/usage-history.jsonl`, opts.history)
  const transcripts = new Map(Object.entries(opts.transcripts ?? {}))
  const writes: string[] = []
  return {
    files,
    writes,
    transcripts,
    now: () => opts.now ?? NOW,
    store: { dir: STORE },
    readText: (path) => files.get(path) ?? transcripts.get(path) ?? null,
    append: (path, data) => {
      writes.push(path)
      files.set(path, (files.get(path) ?? '') + data)
    },
    mkdir: (path) => void writes.push(`mkdir ${path}`),
    sessionFiles: (id) => [...transcripts.keys()].filter((p) => p.includes(`/${id}.jsonl`) || p.includes(`/${id}/subagents/`)),
    transcriptsSince: () => [...transcripts.keys()]
  }
}

function unit(pct: number, over: Partial<UnitLine> = {}): UnitLine {
  return {
    v: 1,
    at: '2026-11-29T10:00:00Z',
    kind: 'automate-item',
    repo: 'acme/widgets',
    runId: 'r1',
    size: { files: 7, phases: 3, bucket: 'M' },
    startedAt: '2026-11-29T09:00:00Z',
    endedAt: '2026-11-29T10:00:00Z',
    ok: true,
    tokens: null,
    costWeight: 1,
    pct,
    confidence: 'medium',
    overlap: 0,
    sessions: [],
    ...over
  }
}

const jsonl = (lines: unknown[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n'

// --- fit -------------------------------------------------------------------------------------

test('S10: today 12% of a 15% cap, weekly 80%: 5 × 1% does not fit (3 do, exit 10); 3 × 1% fits (exit 0)', () => {
  const deps = fake({ state: cache(0.8, 0.68) })
  const five = runBudget(['fit', '--estimate', '1', '--count', '5'], deps)
  assert.equal(five.exit, 10)
  assert.equal(five.stdout?.verdict, 'does-not-fit')
  assert.equal(five.stdout?.fitCount, 3)
  assert.equal(five.stdout?.remainingTodayPct, 3)
  assert.equal(five.stdout?.remainingWeekPct, 15)
  assert.equal(five.stdout?.binding, 'daily')
  assert.equal(five.stdout?.resumeAt, '2026-11-30T17:00:00.000Z')
  const three = runBudget(['fit', '--estimate', '1', '--count', '3'], deps)
  assert.equal(three.exit, 0)
  assert.equal(three.stdout?.verdict, 'fits')
  assert.equal(three.stdout?.fitCount, 3)
  assert.deepEqual(deps.writes, [])
})

test('S10: the weekly floor binds when it is closer than the daily cap', () => {
  const r = runBudget(['fit', '--estimate', '1', '--count', '3'], fake({ state: cache(0.935, 0.9) }))
  assert.equal(r.exit, 10)
  assert.equal(r.stdout?.binding, 'weekly-floor')
  assert.equal(r.stdout?.fitCount, 1)
  assert.equal(r.stdout?.resumeAt, '2026-12-06T17:00:00.000Z')
})

test('S10: fit --estimate 0 is a cheap "may I start anything?": 0 unless paused (10) or stale (20)', () => {
  assert.equal(runBudget(['fit', '--estimate', '0'], fake({ state: cache(0.5, 0.45) })).exit, 0)
  assert.equal(runBudget(['fit', '--estimate', '0'], fake({ state: cache(0.91, 0.76) })).exit, 10)
  assert.equal(runBudget(['fit', '--estimate', '0'], fake({ state: null })).exit, 20)
})

test('S10: an already-paused budget does not fit, fitCount 0, with the pause reason', () => {
  const r = runBudget(['fit', '--estimate', '0.1'], fake({ state: cache(0.91, 0.76) }))
  assert.equal(r.exit, 10)
  assert.equal(r.stdout?.fitCount, 0)
  assert.match(String(r.stdout?.reason), /daily budget reached/)
})

test('S10 / S7: a stale reading answers unknown, exit 20, stale true, naming its age; never fits', () => {
  const r = runBudget(['fit', '--estimate', '0.1'], fake({ state: cache(0.1, 0.1, { lastGoodAt: '2026-11-30T15:43:00Z' }) }))
  assert.equal(r.exit, 20)
  assert.equal(r.stdout?.verdict, 'unknown')
  assert.equal(r.stdout?.stale, true)
  assert.match(String(r.stdout?.reason), /last 47 min ago/)
  for (const state of [null, '{broken']) {
    const none = runBudget(['fit', '--estimate', '0.1'], fake({ state }))
    assert.equal(none.exit, 20)
  }
})

test('S10: a disabled budget answers unknown with a reason saying so', () => {
  const r = runBudget(['fit', '--estimate', '1'], fake({ state: cache(0.1, 0.1), settings: { enabled: false } }))
  assert.equal(r.exit, 20)
  assert.match(String(r.stdout?.reason), /disabled/)
})

test('S7: no plugin store answers unknown, naming why', () => {
  const deps = { ...fake({}), store: { dir: null, note: 'no loomwright-orca store on this machine' } }
  const r = runBudget(['fit', '--estimate', '1'], deps)
  assert.equal(r.exit, 20)
  assert.match(String(r.stdout?.reason), /no loomwright-orca store/)
})

test('S10: the fit JSON shape is pinned (v1)', () => {
  const r = runBudget(['fit', '--estimate', '1', '--count', '5'], fake({ state: cache(0.8, 0.68) }))
  assert.deepEqual(Object.keys(r.stdout ?? {}), [
    'v', 'verdict', 'estimatePct', 'count', 'fitCount', 'remainingTodayPct', 'remainingWeekPct', 'binding', 'resumeAt', 'readingAgeMin', 'stale', 'confidence', 'reason'
  ])
  assert.equal(r.stdout?.v, 1)
  assert.equal(r.stdout?.readingAgeMin, 6)
  assert.equal(r.stdout?.confidence, null)
})

// --- estimate --------------------------------------------------------------------------------

const TWELVE = [0.2, 0.9, 0.4, 0.5, 1.6, 0.3, 0.7, 0.6, 1.1, 0.8, 1.4, 0.5]

test('S10: 12 automate-item / M samples: p50 and p90 by nearest rank, confidence medium, estimate = p50 rounded up', () => {
  const history = jsonl(TWELVE.map((pct, i) => unit(pct, { runId: `r${i}` })))
  const r = runBudget(['estimate', '--kind', 'automate-item', '--size', 'M'], fake({ history }))
  assert.equal(r.exit, 0)
  // sorted: .2 .3 .4 .5 .5 .6 .7 .8 .9 1.1 1.4 1.6 → 6th = .6, 11th = 1.4
  assert.deepEqual(r.stdout, {
    v: 1,
    kind: 'automate-item',
    size: 'M',
    repo: null,
    basis: 'last 30 days, all repos',
    estimatePct: 0.6,
    p50Pct: 0.6,
    p90Pct: 1.4,
    samples: 12,
    confidence: 'medium'
  })
})

test('S10: no history: confidence none, estimate null, exit 0; fit --estimate auto then answers unknown, exit 20', () => {
  const deps = fake({ state: cache(0.5, 0.45) })
  const e = runBudget(['estimate', '--kind', 'worker', '--size', 'S'], deps)
  assert.equal(e.exit, 0)
  assert.equal(e.stdout?.confidence, 'none')
  assert.equal(e.stdout?.estimatePct, null)
  const f = runBudget(['fit', '--estimate', 'auto', '--kind', 'worker', '--size', 'S'], deps)
  assert.equal(f.exit, 20)
  assert.equal(f.stdout?.verdict, 'unknown')
  assert.match(String(f.stdout?.reason), /no history for worker \/ S/)
})

test('S10: thin history (1-4 samples, or mostly low) is low and estimates at p90; 20+ good samples are high; this repo first at 5', () => {
  const now = NOW
  const three = [0.5, 0.9, 2].map((pct) => unit(pct, { at: '2026-11-29T00:00:00Z' }))
  const low = estimate(three, { kind: 'automate-item', size: 'M', repo: null, now })
  assert.equal(low.confidence, 'low')
  assert.equal(low.estimatePct, 2)
  const mostlyLow = Array.from({ length: 6 }, (_, i) => unit(1, { confidence: i < 4 ? 'low' : 'high' }))
  assert.equal(estimate(mostlyLow, { kind: 'automate-item', size: 'M', repo: null, now }).confidence, 'low')
  const many = Array.from({ length: 20 }, () => unit(1, { confidence: 'high' }))
  assert.equal(estimate(many, { kind: 'automate-item', size: 'M', repo: null, now }).confidence, 'high')
  const mixed = [...Array.from({ length: 5 }, () => unit(2, { repo: 'o/mine' })), ...Array.from({ length: 10 }, () => unit(0.1, { repo: 'o/other' }))]
  const mine = estimate(mixed, { kind: 'automate-item', size: 'M', repo: 'o/mine', now })
  assert.equal(mine.samples, 5)
  assert.equal(mine.p50Pct, 2)
  const old = [unit(1, { at: '2026-10-01T00:00:00Z' })]
  assert.equal(estimate(old, { kind: 'automate-item', size: 'M', repo: null, now }).confidence, 'none')
  assert.equal(percentile([], 0.5), null)
})

// --- status ----------------------------------------------------------------------------------

test('S10: status is the S1 decision (kind status) plus probedAt and error; exit 0 allow, 10 paused, 20 unknown', () => {
  assert.equal(runBudget(['status'], fake({ state: cache(0.5, 0.45) })).exit, 0)
  assert.equal(runBudget(['status'], fake({ state: null })).exit, 20)
  assert.equal(runBudget(['status'], fake({ state: cache(0.5, 0.45), settings: { enabled: false } })).exit, 20)
  assert.equal(runBudget(['status'], fake({ state: cache(0.96, 0.95) })).exit, 10)
  const r = runBudget(['status'], fake({ state: cache(0.91, 0.76) }))
  assert.equal(r.exit, 10)
  const expected = decide({ now: NOW, state: cache(0.91, 0.76), settings: { ...DEFAULT_BUDGET_SETTINGS, timezone: TZ }, kind: 'status', attended: false })
  assert.deepEqual(r.stdout, { v: 1, ...expected, probedAt: '2026-11-30T16:24:00Z', error: null })
  // D11 / D12: both caps, which enforces, today's budget day and the credit suggestion are in it.
  assert.deepEqual([r.stdout?.capMode, r.stdout?.capFlat, (r.stdout?.day as { daysLeft: number }).daysLeft], ['flat', 0.15, 7])
  assert.ok(Math.abs(Number(r.stdout?.capAdaptive) - 0.24 / 7) < 1e-12)
  assert.equal((r.stdout?.creditSuggestion as { usdPerDay: number }).usdPerDay, 5)
})

// --- bad input -------------------------------------------------------------------------------

test('S10: bad flags exit 2 with a usage line on stderr and nothing on stdout, writing nothing', () => {
  const deps = fake({ state: cache(0.5, 0.45) })
  for (const argv of [
    [],
    ['nope'],
    ['fit'],
    ['fit', '--estimate', 'lots'],
    ['fit', '--estimate', '1', '--count', '0'],
    ['fit', '--estimate', '1', '--bogus', 'x'],
    ['fit', '--estimate', 'auto'],
    ['estimate', '--kind', 'automate-item'],
    ['estimate', '--kind', 'nap', '--size', 'M'],
    ['estimate', '--kind', 'worker', '--size', 'XL'],
    ['record'],
    ['record', '--kind', 'worker', '--files', '-1'],
    ['record', '--kind', 'worker', '--repo', 'not a repo'],
    ['record', '--kind', 'worker', '--started', 'yesterday'],
    ['record', '--kind', 'worker', '--ok', 'maybe'],
    ['record', '--kind', 'worker'],
    ['plan', '--run', 'r1', '--reason', 'x'],
    ['plan', '--run', 'r1', '--queued', 'a'],
    ['plan', '--queued', 'a', '--reason', 'x'],
    ['plan', '--run', 'r 1', '--queued', 'a', '--reason', 'x']
  ]) {
    const r = runBudget(argv, deps)
    assert.equal(r.exit, 2, argv.join(' '))
    assert.equal(r.stdout, null, argv.join(' '))
    assert.match(r.stderr, /usage: budget/, argv.join(' '))
  }
  assert.deepEqual(deps.writes, [])
})

// --- record (S9) -----------------------------------------------------------------------------

function assistant(at: string, id: string, model: string, input: number, output = 0) {
  return { type: 'assistant', timestamp: at, requestId: `req_${id}`, message: { id, model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
}

test('S9: transcript usage is counted once per message id (Claude Code repeats it per content block), priced per model', () => {
  const line = assistant('2026-11-30T10:00:00Z', 'msg_1', 'claude-haiku-x', 1_000_000, 100_000)
  const text = jsonl([line, line, line, { type: 'user', message: { content: 'hi' } }, assistant('2026-11-30T10:01:00Z', 'msg_2', 'claude-opus-y', 0, 40_000)])
  const tokens = transcriptTokens(text)
  assert.equal(tokens.input, 1_000_000)
  assert.equal(tokens.output, 140_000)
  // haiku: 1 + 0.5; opus: 40k × 25/M = 1
  assert.equal(costWeight(tokens), 2.5)
  assert.equal(costWeight(transcriptTokens(text, { from: Date.parse('2026-11-30T10:00:30Z'), to: Date.parse('2026-11-30T11:00:00Z') })), 1)
})

test('S9: two overlapping units of weight 1 and 3 in a window of weight 8 that used 4% of weekly: 0.5% and 1.5%, medium, overlap 1', () => {
  const a = attribute({ costWeight: 1, windowWeight: 8, windowUsed: 0.04, overlap: 1, transcriptsFound: true, degraded: false })
  const b = attribute({ costWeight: 3, windowWeight: 8, windowUsed: 0.04, overlap: 1, transcriptsFound: true, degraded: false })
  assert.deepEqual(a, { pct: 0.5, confidence: 'medium', overlap: 1 })
  assert.deepEqual(b, { pct: 1.5, confidence: 'medium', overlap: 1 })
  assert.equal(attribute({ costWeight: 1, windowWeight: 8, windowUsed: 0.04, overlap: 0, transcriptsFound: true, degraded: false }).confidence, 'high')
  assert.equal(maxOverlap(0, 10, [{ from: 2, to: 5 }, { from: 4, to: 8 }, { from: 11, to: 12 }]), 2)
  assert.equal(usedBetween([{ at: '2026-11-30T10:00:00Z', u: 0.5 }, { at: '2026-11-30T10:30:00Z', u: 0.3 }], Date.parse('2026-11-30T10:00:00Z'), Date.parse('2026-11-30T11:00:00Z')), null)
})

test('S9: record attributes a unit from its transcripts, every session on the machine, the probe readings and the history', () => {
  const readings: Reading[] = [
    { at: '2026-11-30T09:55:00Z', u: 0.5 },
    { at: '2026-11-30T10:10:00Z', u: 0.51 },
    { at: '2026-11-30T10:40:00Z', u: 0.53 },
    { at: '2026-11-30T11:00:00Z', u: 0.54 }
  ]
  const transcripts = {
    '/projects/-repo/sess-a.jsonl': jsonl([assistant('2026-11-30T10:00:00Z', 'a1', 'claude-haiku', 500_000), assistant('2026-11-30T11:00:00Z', 'a2', 'claude-haiku', 500_000)]),
    '/projects/-bot/sess-b.jsonl': jsonl([assistant('2026-11-30T10:30:00Z', 'b1', 'claude-haiku', 3_000_000)]),
    '/projects/-owner/chat.jsonl': jsonl([assistant('2026-11-30T10:45:00Z', 'c1', 'claude-haiku', 4_000_000), assistant('2026-11-30T12:00:00Z', 'c2', 'claude-haiku', 9_000_000)])
  }
  const other = unit(1.5, { kind: 'worker', startedAt: '2026-11-30T10:20:00Z', endedAt: '2026-11-30T10:50:00Z', sessions: ['sess-b'] })
  const deps = fake({ state: cache(0.54, 0.5, { readings }), history: jsonl([other]), transcripts, now: Date.parse('2026-11-30T11:05:00Z') })
  const r = runBudget(['record', '--kind', 'automate-item', '--repo', 'o/r', '--run', 'run-1', '--session', 'sess-a', '--files', '7', '--phases', '3', '--ok', 'true'], deps)
  assert.equal(r.exit, 0, r.stderr)
  const { units } = parseHistory(deps.files.get(`${STORE}/usage-history.jsonl`) ?? '')
  assert.equal(units.length, 2)
  const line = units[1]
  assert.equal(line.kind, 'automate-item')
  assert.deepEqual(line.size, { files: 7, phases: 3, bucket: 'M' })
  assert.equal(line.startedAt, '2026-11-30T10:00:00.000Z')
  assert.equal(line.endedAt, '2026-11-30T11:00:00.000Z')
  assert.equal(line.costWeight, 1)
  assert.equal(line.tokens?.input, 1_000_000)
  assert.deepEqual(line.sessions, ['sess-a'])
  // W = 1 + 3 + 4 (the chat's 12:00 message is outside the window); Δu = 0.04.
  assert.equal(line.pct, 0.5)
  assert.equal(line.confidence, 'medium')
  assert.equal(line.overlap, 1)
  assert.deepEqual(deps.writes, [`${STORE}/usage-history.jsonl`])
})

test('S9: a unit whose transcript is missing is still recorded: tokens null, pct null, confidence low', () => {
  const deps = fake({ state: cache(0.5, 0.45) })
  const r = runBudget(['record', '--kind', 'worker', '--session', 'gone', '--started', '2026-11-30T10:00:00Z', '--ended', '2026-11-30T11:00:00Z', '--ok', 'false'], deps)
  assert.equal(r.exit, 0)
  const line = parseHistory(deps.files.get(`${STORE}/usage-history.jsonl`) ?? '').units[0]
  assert.equal(line.tokens, null)
  assert.equal(line.pct, null)
  assert.equal(line.confidence, 'low')
  assert.equal(line.size.bucket, null)
  assert.equal(line.ok, false)
})

test('S9: size buckets: S ≤ 3 files, M 4-10, L > 10', () => {
  assert.deepEqual([0, 3, 4, 10, 11, null].map((n) => sizeBucket(n)), ['S', 'S', 'M', 'M', 'L', null])
})

test('S9: with no store folder, record writes nothing and says why (exit 3, not a fit answer)', () => {
  const deps = { ...fake({}), store: { dir: null, note: 'no store' } }
  const r = runBudget(['record', '--kind', 'worker', '--ok', 'true'], deps)
  assert.equal(r.exit, 3)
  assert.match(r.stderr, /no store/)
})

// --- plan (S11) ------------------------------------------------------------------------------

test('S11: plan writes one plan line; it reads back from the history', () => {
  const deps = fake({})
  const r = runBudget(['plan', '--run', 'run-7', '--queued', 'item-3', 'item-4', '--queued', 'item-5', '--reason', 'budget: daily, resumes 2026-11-30T17:00:00.000Z'], deps)
  assert.equal(r.exit, 0)
  const { plans } = parseHistory(deps.files.get(`${STORE}/usage-history.jsonl`) ?? '')
  assert.equal(plans.length, 1)
  assert.deepEqual(plans[0].queued, ['item-3', 'item-4', 'item-5'])
  assert.equal(plans[0].runId, 'run-7')
})

test('S11: a planner following the rule starts the first fitCount items in priority order and queues the rest', () => {
  // Five 1% samples for automate-item / S → estimate 1%; today 12.5% of a 15% cap → 2 fit.
  const history = jsonl(Array.from({ length: 5 }, (_, i) => unit(1, { size: { files: 2, phases: 1, bucket: 'S' }, runId: `old${i}` })))
  const deps = fake({ state: cache(0.625, 0.5), history })
  const items = ['i1', 'i2', 'i3', 'i4', 'i5']
  // The fake planner (lw-dev builds the real one): ask once, start what fits, plan the rest.
  const answer = runBudget(['fit', '--estimate', 'auto', '--kind', 'automate-item', '--size', 'S', '--count', String(items.length)], deps)
  assert.equal(answer.exit, 10)
  const fitCount = Number(answer.stdout?.fitCount)
  const started = items.slice(0, fitCount)
  const queued = items.slice(fitCount)
  const reason = `budget: ${answer.stdout?.binding}, resumes ${answer.stdout?.resumeAt}`
  assert.equal(runBudget(['plan', '--run', 'run-9', '--queued', ...queued, '--reason', reason], deps).exit, 0)
  assert.deepEqual(started, ['i1', 'i2'])
  const plan = parseHistory(deps.files.get(`${STORE}/usage-history.jsonl`) ?? '').plans[0]
  assert.deepEqual(plan.queued, ['i3', 'i4', 'i5'])
  assert.equal(plan.reason, 'budget: daily, resumes 2026-11-30T17:00:00.000Z')
})

test('S11: a running item whose real use passes the cap finishes (its tool calls allowed); only the next start is refused', () => {
  const over = cache(0.7, 0.5)
  const settings = { ...DEFAULT_BUDGET_SETTINGS, timezone: TZ }
  assert.equal(decide({ now: NOW, state: over, settings, kind: 'tool', attended: false }).verdict, 'allow')
  assert.equal(decide({ now: NOW, state: over, settings, kind: 'new-work', attended: false }).verdict, 'pause')
})

// --- The compiled CLI ------------------------------------------------------------------------

/** Every module the compiled CLI loads, followed through relative require()s. */
function requireGraph(entry: string): Map<string, string[]> {
  const graph = new Map<string, string[]>()
  const visit = (file: string) => {
    if (graph.has(file)) return
    const text = readFileSync(file, 'utf8')
    const deps = [...text.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1])
    graph.set(file, deps)
    const dir = file.slice(0, file.lastIndexOf('/'))
    for (const d of deps) {
      if (!d.startsWith('.')) continue
      const parts = `${dir}/${d}.js`.split('/')
      const out: string[] = []
      for (const p of parts) {
        if (p === '..') out.pop()
        else if (p !== '.') out.push(p)
      }
      visit(out.join('/'))
    }
  }
  visit(entry)
  return graph
}

const CLI = `${process.cwd()}/cli/lib/cli/src/budget.js`

test('S10: the compiled CLI loads no child_process (it can spawn nothing) and no network module', () => {
  for (const [file, deps] of requireGraph(CLI)) {
    for (const d of deps) assert.ok(!/child_process|^node:(http|https|net|dgram|tls)$|^(http|https|net)$/.test(d), `${file} requires ${d}`)
  }
})

test('S10: the compiled CLI answers fit / estimate / status from a temp store and writes nothing there', () => {
  const dir = mkdtempSync(`${tmpdir()}/budget-cli-`)
  try {
    const now = Date.now()
    const fresh = new Date(now - 60_000).toISOString()
    const state = { ...cache(0.8, 0.68), probedAt: fresh, lastGoodAt: fresh, dayStart: null }
    writeFileSync(`${dir}/storage.json`, '{}')
    writeFileSync(`${dir}/usage-budget.json`, JSON.stringify(state))
    writeFileSync(`${dir}/usage-budget-settings.json`, formatSettingsMirror({ ...DEFAULT_BUDGET_SETTINGS }, [], now))
    const before = readdirSync(dir).sort().map((f) => `${f}:${readFileSync(`${dir}/${f}`, 'utf8')}`)
    const env = { ...process.env, LOOMWRIGHT_GUARD_STORE: `${dir}/storage.json`, LOOMWRIGHT_BUDGET_TRANSCRIPTS: `${dir}/none` }
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' })
    // dayStart null: the baseline is today's u, so today is 0 and the whole 15% is left.
    const fits = run('fit', '--estimate', '5', '--count', '3')
    assert.equal(fits.status, 0, fits.stderr)
    assert.equal(JSON.parse(fits.stdout).verdict, 'fits')
    const not = run('fit', '--estimate', '5', '--count', '4')
    assert.equal(not.status, 10)
    assert.equal(JSON.parse(not.stdout).fitCount, 3)
    const est = run('estimate', '--kind', 'worker', '--size', 'M')
    assert.equal(est.status, 0)
    assert.equal(JSON.parse(est.stdout).confidence, 'none')
    const st = run('status')
    assert.equal(st.status, 0, st.stderr)
    assert.equal(JSON.parse(st.stdout).verdict, 'allow')
    const bad = run('fit', '--count', 'x')
    assert.equal(bad.status, 2)
    assert.equal(bad.stdout, '')
    const after = readdirSync(dir).sort().map((f) => `${f}:${readFileSync(`${dir}/${f}`, 'utf8')}`)
    assert.deepEqual(after, before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
