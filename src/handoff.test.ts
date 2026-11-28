// The handoff and reply bodies (src/handoff.ts, docs/HANDOFF.md).
import { assert, test } from 'orca/testing'
import { formatHandoff, formatReply, HANDOFF_HEADER, parseHandoff, parseReply, replyRecipient, type Handoff } from './handoff'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const H: Handoff = { repo: 'vikashruhilgit/studio-sandbox', pr: 42, project: 'studio-sandbox', devBot: 'studio-sandbox-dev', head: SHA, round: 1 }

test('formats the fixed body and parses it back', () => {
  const body = formatHandoff(H)
  assert.equal(
    body,
    `${HANDOFF_HEADER}\nrepo: vikashruhilgit/studio-sandbox\npr: 42\nproject: studio-sandbox\ndev-bot: studio-sandbox-dev\nhead: ${SHA}\nround: 1`
  )
  assert.deepEqual(parseHandoff(body), H)
})

test('parses with text around it, CRLF, any field order, #42, upper-case SHA, and round left out', () => {
  const body = [
    'Handing this PR to you.',
    '',
    HANDOFF_HEADER,
    `head: ${SHA.toUpperCase()}`,
    'dev-bot: studio-sandbox-dev',
    'pr: #42',
    'project: studio-sandbox',
    'repo: vikashruhilgit/studio-sandbox',
    '',
    'Thanks!'
  ].join('\r\n')
  assert.deepEqual(parseHandoff(body), H)
})

test('refuses bodies without the header, with missing, repeated or malformed fields', () => {
  assert.throws(() => parseHandoff('repo: a/b'), /not a handoff/)
  assert.throws(() => parseHandoff(`${HANDOFF_HEADER}\nrepo: a/b\npr: 1`), /project is missing.*dev-bot is missing.*head is missing/)
  assert.throws(() => parseHandoff(`${formatHandoff(H)}\npr: 43`), /pr given twice/)
  assert.throws(() => parseHandoff(formatHandoff(H).replace(SHA, 'abc123')), /40-char/)
  assert.throws(() => parseHandoff(formatHandoff(H).replace('pr: 42', 'pr: forty-two')), /positive number/)
  assert.throws(() => parseHandoff(formatHandoff(H).replace('round: 1', 'round: 0')), /round/)
  assert.throws(() => parseHandoff(formatHandoff(H).replace('studio-sandbox-dev', 'has space')), /dev-bot/)
  assert.throws(() => parseHandoff(formatHandoff(H).replace('vikashruhilgit/studio-sandbox', 'not-a-repo')), /owner\/name/)
  assert.throws(() => formatHandoff({ ...H, pr: 0 }), /invalid handoff/)
})

test('replies: merged <sha>, fix-needed <reason>, waiting-owner <why>', () => {
  assert.equal(formatReply({ kind: 'merged', sha: SHA }), `merged ${SHA}`)
  assert.equal(formatReply({ kind: 'fix-needed', reason: 'merge conflict\nwith main' }), 'fix-needed merge conflict with main')
  assert.equal(formatReply({ kind: 'waiting-owner', reason: 'merge rule is ask' }), 'waiting-owner merge rule is ask')
  assert.deepEqual(parseReply(`\nmerged ${SHA}\nsquashed into main`), { kind: 'merged', sha: SHA })
  assert.deepEqual(parseReply('fix-needed required check failed: ci (failure)'), { kind: 'fix-needed', reason: 'required check failed: ci (failure)' })
  assert.deepEqual(parseReply('waiting-owner an approving review is required'), { kind: 'waiting-owner', reason: 'an approving review is required' })
  assert.throws(() => parseReply('merged abc'), /full SHA/)
  assert.throws(() => parseReply('fix-needed'), /without a reason/)
  assert.throws(() => parseReply('done!'), /not a pr-merge reply/)
  assert.throws(() => formatReply({ kind: 'merged', sha: 'abc' }))
  assert.throws(() => formatReply({ kind: 'waiting-owner', reason: '  ' }))
})

test('dev-bot: none (a Loomwright park): parsed as no dev bot, its holder and reason lines skipped', () => {
  const body = [
    HANDOFF_HEADER,
    'repo: vikashruhilgit/loomwright',
    'pr: 412',
    'project: loomwright',
    'dev-bot: none',
    `head: ${SHA}`,
    'round: 1',
    'holder: loomwright@my-mac',
    'reason: trusted auto-merge parked: approval required'
  ].join('\n')
  const parsed = parseHandoff(body)
  assert.deepEqual(parsed, { repo: 'vikashruhilgit/loomwright', pr: 412, project: 'loomwright', devBot: null, head: SHA, round: 1 })
  assert.equal(parseHandoff(body.replace('dev-bot: none', 'dev-bot: NONE')).devBot, null)
  // A repeated holder/reason line is not a field: still parsed.
  assert.equal(parseHandoff(`${body}\nholder: loomwright@other`).pr, 412)
  // dev-bot stays required: none must be said, not left out.
  assert.throws(() => parseHandoff(body.replace('dev-bot: none\n', '')), /dev-bot is missing/)
  // Formatting round-trips the null, and no dev bot may be called "none".
  assert.match(formatHandoff({ ...H, devBot: null }), /\ndev-bot: none\n/)
  assert.deepEqual(parseHandoff(formatHandoff({ ...H, devBot: null })), { ...H, devBot: null })
})

test("replyRecipient: the handoff's dev bot, else the project's, else the owner", () => {
  assert.deepEqual(replyRecipient('studio-dev', 'other-dev'), { kind: 'bot', bot: 'studio-dev' })
  assert.deepEqual(replyRecipient(null, 'lw-dev'), { kind: 'bot', bot: 'lw-dev' })
  assert.equal(replyRecipient(null, null).kind, 'owner')
  assert.equal(replyRecipient(null, undefined).kind, 'owner')
  assert.equal(replyRecipient(null, 'none').kind, 'owner')
  assert.equal(replyRecipient(null, 'has space').kind, 'owner')
})
