// Phone approval (docs/PHONE-APPROVAL.md): the format (canonical JSON, hash, item text), the
// proposal parser, and the S2 decision for every S4 outcome. Item events are shaped like the
// real ones read on 2026-12-01 (`orca bot item show 51 --json`: a bot `commented` event with
// `data.ask`, the owner's answer with `data.answers` and "<prompt> → <reply>").
import { assert, test } from 'orca/testing'
import {
  ANSWER_ARROW,
  approveLabel,
  ASK_PROMPT,
  beforeHash,
  beforeOf,
  canonicalJson,
  decide,
  newProposal,
  NO_PINNED,
  parseProposal,
  proposalHash,
  REJECT_LABEL,
  renderProposal,
  type Item,
  type ItemEvent,
  type Proposal
} from './proposal'
import { RECEIVERS_STORAGE_KEY } from './receivers'

const NOW = Date.parse('2026-12-01T10:00:00.000Z')
const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
const MAC = 'b3d08790-0000-4000-8000-000000000000'
const UNPINNED = '99999999-0000-4000-8000-000000000000'
const TONY = { kind: 'bot', botId: '9d76a689-642c-4328-b75b-2ba5414b6c9c', chatId: 'c1' }
const EXISTING = {
  'project:acme/widgets': {
    repo: 'acme/widgets',
    baseBranch: 'main',
    mergeRule: 'ask',
    effectiveRule: 'ask',
    forcedBy: null,
    mergeMethod: 'squash',
    deleteBranch: true,
    requiredChecks: 'all',
    loomwright: false,
    devBot: null,
    askVia: 'orca-item',
    mergers: [],
    askBeforePush: false,
    protection: null,
    savedAt: '2026-11-30T00:00:00.000Z'
  }
}

function made(after: Record<string, unknown>, store: Record<string, unknown> = {}, repo = 'acme/sandbox', now = NOW) {
  const r = newProposal({ repo, after: after as never, now }, store)
  if (!r.ok) throw new Error(r.problems.join('; '))
  return r
}

function question(id: string, context: string, hash: string, at = NOW + 1000): ItemEvent {
  return {
    id,
    kind: 'commented',
    actor: TONY,
    data: {
      text: `${context}\n\n${ASK_PROMPT}\n   - ${approveLabel(hash)}\n   - ${REJECT_LABEL}`,
      ask: { context, questions: [{ prompt: ASK_PROMPT, options: [{ label: approveLabel(hash) }, { label: REJECT_LABEL }] }] }
    },
    at
  }
}

function answer(id: string, reply: string, device: string | null, answers = 'e10', at = NOW + 60_000): ItemEvent {
  return {
    id,
    kind: 'commented',
    actor: device ? { kind: 'owner', device } : TONY,
    data: { text: `${ASK_PROMPT}${ANSWER_ARROW}${reply}`, ...(device ? { requestId: 'r1', answers } : {}) },
    at
  }
}

function item(number: number, events: ItemEvent[]): Item {
  return { number, bot: 'Tony', events: [{ id: 'e1', kind: 'made', actor: TONY, data: {}, at: NOW }, ...events] }
}

const SANDBOX = { baseBranch: 'main', mergeRule: 'auto-when-green', acceptingReceivers: { 'pr-merge': true } }

function run(items: Item[], opts: { store?: Record<string, unknown>; pinned?: string[]; closed?: string[]; now?: number } = {}) {
  return decide({ items, store: opts.store ?? {}, pinned: new Set(opts.pinned ?? [PHONE]), closed: new Set(opts.closed ?? []), now: opts.now ?? NOW + 120_000 })
}

test('canonical JSON sorts keys at every depth and drops undefined; the hash is sha256, first 12 hex', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: null }], c: undefined } }), '{"a":{"d":[1,{"y":null,"z":1}]},"b":1}')
  const p: Proposal = { repo: 'a/b', after: { mergeRule: 'ask' }, beforeHash: '000000000000', createdAt: '2026-12-01T10:00:00.000Z', expiresAt: '2026-12-02T10:00:00.000Z' }
  assert.match(proposalHash(p), /^[0-9a-f]{12}$/)
  assert.equal(proposalHash(p), proposalHash(JSON.parse(JSON.stringify({ ...p, after: { mergeRule: 'ask' } }))))
  assert.notEqual(proposalHash(p), proposalHash({ ...p, after: { mergeRule: 'auto-when-green' } }))
})

test('S1: a new project renders a header, the diff, 24 h expiry, the canonical block and the hash', () => {
  const r = made(SANDBOX)
  assert.equal(r.proposal.expiresAt, '2026-12-02T10:00:00.000Z')
  assert.equal(
    r.text,
    [
      'Project setup proposal: acme/sandbox (new project)',
      '',
      'Changes:',
      '- baseBranch: (none) → main',
      '- mergeRule: (none) → auto-when-green',
      '- acceptingReceivers.pr-merge: off → on',
      '',
      `Expires 2026-12-02T10:00:00.000Z. Answer "Approve ${r.hash}" to write exactly this; any other answer writes nothing.`,
      '',
      '```loomwright-proposal v1',
      canonicalJson(r.proposal),
      '```',
      `Hash: ${r.hash}`
    ].join('\n')
  )
  assert.equal(r.hash, proposalHash(r.proposal))
  assert.equal(r.proposal.beforeHash, beforeHash({ project: null, receivers: { 'pr-merge': false } }))
})

test('S1: an existing project diffs only the changed fields, old → new', () => {
  const r = made({ mergeRule: 'auto-when-green', mergeMethod: 'squash', requiredChecks: ['ci'] }, EXISTING, 'acme/widgets')
  const lines = r.text.split('\n')
  assert.equal(lines[0], 'Project setup proposal: acme/widgets')
  assert.deepEqual(lines.filter((l) => l.startsWith('- ')), ['- mergeRule: ask → auto-when-green', '- requiredChecks: all → ["ci"]'])
})

test('S1: any other field, a bad value, a malformed receiver or a no-op is refused at propose', () => {
  const refused = (after: Record<string, unknown>, store: Record<string, unknown> = {}, repo = 'acme/sandbox') => {
    const r = newProposal({ repo, after: after as never, now: NOW }, store)
    assert.equal(r.ok, false, JSON.stringify(after))
    return r.ok ? [] : r.problems
  }
  assert.match(refused({ ...SANDBOX, budgetDailyPercent: 20 }).join(), /budgetDailyPercent is not a field/)
  assert.match(refused({ ...SANDBOX, repo: 'x/y' }).join(), /repo is the proposal/)
  assert.match(refused({ baseBranch: 'main', mergeRule: 'yolo' }).join(), /mergeRule must be one of/)
  assert.match(refused({ mergeRule: 'ask' }).join(), /baseBranch is missing/)
  assert.match(refused({ ...SANDBOX, acceptingReceivers: { 'pr-merge': 'yes' } }).join(), /must be true or false/)
  assert.match(refused({ ...SANDBOX, acceptingReceivers: { none: true } }).join(), /is not a bot name/)
  assert.match(refused({ mergeRule: 'ask' }, EXISTING, 'acme/widgets').join(), /changes nothing/)
  assert.match(refused(SANDBOX, {}, 'not a repo').join(), /owner\/name/)
  assert.equal(newProposal({ repo: 'acme/sandbox', after: SANDBOX as never, now: NOW, expiryHours: 100 }, {}).ok, false)
})

test('the parser takes exactly one canonical block of a well-formed proposal', () => {
  const r = made(SANDBOX)
  const ok = parseProposal(r.text)
  assert.equal(ok.ok && ok.hash, r.hash)
  const block = canonicalJson(r.proposal)
  const cases: [string, string][] = [
    [r.text.replace(block, JSON.stringify(r.proposal, null, 0).replace('"repo"', ' "repo"')), 'not canonical JSON'],
    [r.text.replace(block, canonicalJson({ ...r.proposal, extra: 1 })), 'has keys'],
    [`${r.text}\n${r.text}`, 'more than one'],
    ['no block here', 'no proposal block'],
    [r.text.replace(block, canonicalJson({ ...r.proposal, after: { ...r.proposal.after, devBot: 'x', foo: 1 } })), 'not a field'],
    [r.text.replace(block, canonicalJson({ ...r.proposal, expiresAt: '2026-12-09T10:00:00.000Z' })), 'within 72 h']
  ]
  for (const [text, why] of cases) {
    const p = parseProposal(text)
    assert.equal(p.ok, false, why)
    if (!p.ok) assert.ok(p.why.includes(why), `${why}: ${p.why}`)
  }
})

test('S2 applied: an owner answer from a pinned device, to the latest question, naming the hash', () => {
  const r = made(SANDBOX)
  const d = run([item(51, [question('e10', r.text, r.hash), answer('e11', approveLabel(r.hash), PHONE)])])
  assert.equal(d.apply.length, 1)
  assert.equal(d.apply[0].found.hash, r.hash)
  assert.equal(d.apply[0].answer.id, 'e11')
  assert.deepEqual(d.settle, [])
  assert.deepEqual(d.log.map((l) => l.outcome), ['seen'])
  assert.deepEqual(d.log[0].fields, ['baseBranch', 'mergeRule', 'acceptingReceivers.pr-merge'])
})

test('S2 rejected: Reject from a pinned owner device closes it, writing nothing', () => {
  const r = made(SANDBOX)
  const d = run([item(51, [question('e10', r.text, r.hash), answer('e11', REJECT_LABEL, PHONE)])])
  assert.deepEqual(d.apply, [])
  assert.deepEqual(d.settle, [{ hash: r.hash, outcome: 'rejected' }])
  const line = d.log.find((l) => l.outcome === 'rejected')!
  assert.equal(line.answer, 'e11')
  assert.deepEqual(line.actor, { kind: 'owner', device: PHONE })
})

test('S2 ignored: a bot "Approve <hash>", an unpinned device, no pinned device, other text, an earlier question', () => {
  const r = made(SANDBOX)
  const q = question('e10', r.text, r.hash)
  const cases: [string, ItemEvent[], string[], RegExp][] = [
    ['bot', [q, answer('e11', approveLabel(r.hash), null)], [PHONE], /answered by bot .*not the owner/],
    ['unpinned', [q, answer('e11', approveLabel(r.hash), UNPINNED)], [PHONE], /is not trusted/],
    ['no pinned device', [q, answer('e11', approveLabel(r.hash), PHONE)], [], new RegExp(NO_PINNED)],
    ['other text', [q, answer('e11', 'Approve', PHONE)], [PHONE], /is not "Approve/],
    ['wrong hash', [q, answer('e11', approveLabel('000000000000'), PHONE)], [PHONE], /is not "Approve/],
    ['free text', [q, { ...answer('e11', '', PHONE), data: { text: 'yes do it', answers: 'e10' } }], [PHONE], /is not "Approve/],
    [
      'a later question',
      [q, answer('e11', approveLabel(r.hash), PHONE), { ...question('e12', 'Something else?', 'ffffffffffff'), data: { text: 'x', ask: { context: 'Other', questions: [] } } }],
      [PHONE],
      /latest question is e12/
    ]
  ]
  for (const [name, events, pinned, why] of cases) {
    const d = run([item(51, events)], { pinned })
    assert.deepEqual(d.apply, [], name)
    assert.deepEqual(d.settle, [], name)
    const ignored = d.log.filter((l) => l.outcome === 'ignored')
    assert.equal(ignored.length, 1, name)
    assert.match(ignored[0].why ?? '', why, name)
    assert.equal(d.pending.length, 1, `${name}: still pending`)
  }
})

test('S2 ignored: the item text differs from what propose renders (a diff that is not what is applied)', () => {
  const r = made(SANDBOX)
  const forged = r.text.replace('- mergeRule: (none) → auto-when-green', '- mergeRule: (none) → ask')
  const d = run([item(51, [question('e10', forged, r.hash), answer('e11', approveLabel(r.hash), PHONE)])])
  assert.deepEqual(d.apply, [])
  assert.match(d.log.find((l) => l.outcome === 'ignored')?.why ?? '', /differs from what propose renders/)
  // A trailing newline (the text saved to a file) is not a difference.
  const saved = run([item(51, [question('e10', `${r.text}\n`, r.hash), answer('e11', approveLabel(r.hash), PHONE)])])
  assert.equal(saved.apply.length, 1)
})

test('S2 stale: the stored settings changed since the proposal (beforeHash)', () => {
  const r = made(SANDBOX)
  const store = { [RECEIVERS_STORAGE_KEY]: { receivers: [{ bot: 'pr-merge', since: '2026-12-01T09:00:00.000Z' }] } }
  const d = run([item(51, [question('e10', r.text, r.hash), answer('e11', approveLabel(r.hash), PHONE)])], { store })
  assert.deepEqual(d.apply, [])
  assert.deepEqual(d.settle, [{ hash: r.hash, outcome: 'stale' }])
})

test('S1/S2 expired: 24 h after createdAt an approval does nothing; an unanswered one closes too', () => {
  const r = made(SANDBOX)
  const late = NOW + 25 * 3_600_000
  const d = run([item(51, [question('e10', r.text, r.hash), answer('e11', approveLabel(r.hash), PHONE, 'e10', late)])], { now: late })
  assert.deepEqual(d.apply, [])
  assert.deepEqual(d.settle, [{ hash: r.hash, outcome: 'expired' }])
  assert.equal(d.log.find((l) => l.outcome === 'expired')?.answer, 'e11')
  const quiet = run([item(51, [question('e10', r.text, r.hash)])], { now: late })
  assert.deepEqual(quiet.settle, [{ hash: r.hash, outcome: 'expired' }])
  assert.deepEqual(quiet.pending, [])
})

test('S1 one per project: a newer proposal supersedes the older, whose approval then does nothing', () => {
  const old = made(SANDBOX)
  const newer = made({ ...SANDBOX, mergeRule: 'ask' }, {}, 'acme/sandbox', NOW + 1000)
  const d = run([
    item(51, [question('e10', old.text, old.hash, NOW + 1000), answer('e11', approveLabel(old.hash), PHONE)]),
    item(52, [question('e20', newer.text, newer.hash, NOW + 5000)])
  ])
  assert.deepEqual(d.apply, [])
  assert.deepEqual(d.settle, [{ hash: old.hash, outcome: 'superseded' }])
  assert.deepEqual(d.pending.map((p) => p.found.hash), [newer.hash])
})

test('closed proposals are never decided again (applied at most once)', () => {
  const r = made(SANDBOX)
  const d = run([item(51, [question('e10', r.text, r.hash), answer('e11', approveLabel(r.hash), PHONE)])], { closed: [r.hash] })
  assert.deepEqual(d.apply, [])
  assert.deepEqual(d.settle, [])
  assert.deepEqual(d.pending, [])
})

test('a malformed proposal question is ignored, not decided', () => {
  const r = made(SANDBOX)
  const q = question('e10', r.text, r.hash)
  const wrongOptions = { ...q, data: { ...q.data, ask: { context: r.text, questions: [{ prompt: ASK_PROMPT, options: [{ label: 'Yes' }, { label: 'No' }] }] } } }
  const d = run([item(51, [wrongOptions, answer('e11', 'Yes', PHONE)])])
  assert.deepEqual(d.apply, [])
  assert.match(d.log[0].why ?? '', /with options "Approve/)
  // createdAt far ahead of when Orca says the question was asked: the proposer's clock is not trusted.
  const future = made(SANDBOX, {}, 'acme/sandbox', NOW + 3_600_000)
  const f = run([item(53, [question('e10', future.text, future.hash, NOW)])])
  assert.match(f.log[0].why ?? '', /after the question was asked/)
})

test('beforeOf reads the stored project fields and only the receivers the proposal names', () => {
  const store = { ...EXISTING, [RECEIVERS_STORAGE_KEY]: { receivers: [{ bot: 'pr-merge', since: '2026-12-01T09:00:00.000Z' }] } }
  const b = beforeOf(store, 'ACME/Widgets', ['pr-merge', 'other'])
  assert.equal(b.project?.mergeRule, 'ask')
  assert.equal(b.project?.savedAt, undefined)
  assert.deepEqual(b.receivers, { other: false, 'pr-merge': true })
  assert.equal(renderProposal(made({ mergeRule: 'auto-when-green' }, store, 'acme/widgets').proposal, b).split('\n')[0], 'Project setup proposal: acme/widgets')
})
