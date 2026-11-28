// The handoff log: the line format, a reader that skips what it cannot trust, the newest round and
// reply per PR, and the settings guard keeping agents from writing the file directly.
import { assert, test } from 'orca/testing'
import { LOG, LOG_TEXT, REPO, SHA } from './fixtures/work'
import { formatLogEntry, handoffsOf, HANDOFF_LOG_FILE, latestByPr, parseLog, type LogEntry } from './handoff-log'
import { settingsLineDenial, settingsWriteDenial } from './settings-guard'

const ENTRY: LogEntry = {
  v: 1,
  at: '2026-11-28T12:00:00.000Z',
  event: 'handoff',
  repo: REPO,
  pr: 7,
  round: 1,
  devBot: 'widgets-dev',
  to: 'pr-merge',
  head: SHA,
  ok: true,
  reason: 'handed\nover'
}

test('formatLogEntry: one JSON line, text flattened and clipped, bad fields refused', () => {
  const line = formatLogEntry(ENTRY)
  assert.ok(!line.includes('\n'))
  assert.equal((JSON.parse(line) as { reason: string }).reason, 'handed over')
  const long = JSON.parse(formatLogEntry({ ...ENTRY, reason: 'x'.repeat(1000) })) as { reason: string }
  assert.equal(long.reason.length, 300)
  assert.throws(() => formatLogEntry({ ...ENTRY, repo: 'not a repo' }), /invalid handoff log entry/)
  assert.throws(() => formatLogEntry({ ...ENTRY, round: 0 }), /invalid/)
  assert.throws(() => formatLogEntry({ ...ENTRY, devBot: 'has space' }), /invalid/)
})

test('parseLog: every valid line; torn, foreign and malformed lines are skipped and counted', () => {
  const parsed = parseLog(`{"v":1,"at":"2026-11-28T1` + '\n' + LOG_TEXT + 'not json\n{"v":2}\n\n' + JSON.stringify({ ...ENTRY, event: 'other' }) + '\n')
  assert.equal(parsed.entries.length, LOG.length)
  assert.equal(parsed.skipped, 4)
  assert.deepEqual(parsed.entries, LOG)
})

test('latestByPr: the newest handoff and reply, and whether pr-merge still owes a reply', () => {
  const map = latestByPr(LOG)
  const h42 = handoffsOf(map, REPO, 42)!
  assert.equal(h42.lastSent?.round, 2)
  assert.equal(h42.reply?.reply, 'fix-needed')
  assert.equal(h42.awaitingReply, true)
  const h45 = handoffsOf(map, 'ACME/Widgets', 45)!
  assert.equal(h45.lastSent?.round, 3)
  assert.equal(h45.reply?.reply, 'waiting-owner')
  assert.equal(h45.awaitingReply, false)
  assert.equal(handoffsOf(map, REPO, 46), null)
  // A refused attempt after a successful one: the round stays the sent one, the attempt is kept.
  const refused = latestByPr([...LOG, { ...ENTRY, pr: 42, round: 3, ok: false, refused: 'send-failed', reason: 'no bot' }])
  const after = handoffsOf(refused, REPO, 42)!
  assert.equal(after.lastSent?.round, 2)
  assert.equal(after.handoff?.ok, false)
  assert.equal(after.awaitingReply, true)
})

test('agents cannot write the log directly: the settings guard covers the whole store folder', () => {
  const file = `~/Library/Application Support/orca/plugins-data/local.loomwright-orca/${HANDOFF_LOG_FILE}`
  assert.ok(settingsLineDenial(`echo '{"v":1}' >> "${file}"`))
  assert.ok(settingsLineDenial(`sed -i '' 1d ${file.replace(/ /g, '\\ ')}`))
  assert.ok(settingsWriteDenial('Write', { file_path: file.replace('~', '/Users/me'), content: '' }))
  assert.ok(settingsWriteDenial('Edit', { file_path: file.replace('~', '/Users/me'), old_string: 'a', new_string: 'b' }))
  // Reading is allowed, and the CLIs that append to it do not name the folder.
  assert.equal(settingsLineDenial(`tail -n 5 "${file}"`), null)
  assert.equal(settingsLineDenial('LOOMWRIGHT_CLAIM_HOLDER=widgets-dev node /c/cli/lib/cli/src/handoff-step.js --repo acme/widgets --pr 7 --project widgets --dev-bot widgets-dev'), null)
})
