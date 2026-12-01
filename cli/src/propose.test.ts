// `propose` (docs/PHONE-APPROVAL.md, S1): arguments, the result (text, hash, the ask), refusals,
// and the compiled CLI against a temp store, which it must leave exactly as it was.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { assert, test } from 'orca/testing'
import { approveLabel, parseProposal, REJECT_LABEL } from '../../src/proposal'
import { parseArgs, propose } from './propose-core'

declare const process: { cwd(): string; execPath: string; env: Record<string, string | undefined> }

const NOW = Date.parse('2026-12-01T10:00:00.000Z')
const SANDBOX = JSON.stringify({ baseBranch: 'main', mergeRule: 'auto-when-green', acceptingReceivers: { 'pr-merge': true } })

test('S1: propose returns the item text, the hash, the one question and its two options', () => {
  const r = propose({ repo: 'vikashruhilgit/studio-sandbox', fieldsText: SANDBOX }, {}, NOW)
  assert.equal(r.ok, true)
  if (!r.ok) return
  const parsed = parseProposal(r.text)
  assert.equal(parsed.ok && parsed.hash, r.hash)
  assert.deepEqual(r.ask, { prompt: 'Apply this project setup?', options: [approveLabel(r.hash), REJECT_LABEL] })
  assert.match(r.command, /--status needs-you --comment-file .* --ask "Apply this project setup\?" --option "Approve [0-9a-f]{12}" --option "Reject"/)
  assert.equal(r.proposal.expiresAt, '2026-12-02T10:00:00.000Z')
})

test('S1: refusals name the problem; bad arguments throw', () => {
  const r = propose({ repo: 'a/b', fieldsText: '{"mergeRule":"ask","budgetDailyPercent":5}' }, {}, NOW)
  assert.equal(r.ok, false)
  assert.match(r.ok ? '' : r.problems.join(), /budgetDailyPercent is not a field/)
  assert.equal(propose({ repo: 'a/b', fieldsText: 'not json' }, {}, NOW).ok, false)
  assert.throws(() => parseArgs(['--repo', 'a/b']), /exactly one of --fields/)
  assert.throws(() => parseArgs(['--fields', '{}']), /--repo is required/)
  assert.throws(() => parseArgs(['--repo', 'a/b', '--fields', '{}', '--apply']), /unknown argument --apply/)
  assert.deepEqual(parseArgs(['--repo', 'a/b', '--fields-file', '-', '--json', '--expires-hours', '12']), {
    repo: 'a/b',
    fields: null,
    fieldsFile: '-',
    expiryHours: 12,
    store: null,
    json: true
  })
})

const CLI = `${process.cwd()}/cli/lib/cli/src/propose.js`

test('S1: the compiled CLI prints the text from a temp store and writes nothing there; refused exits 2', () => {
  const dir = mkdtempSync(`${tmpdir()}/propose-cli-`)
  try {
    writeFileSync(`${dir}/storage.json`, JSON.stringify({ 'handoff:acceptingReceivers': { receivers: [] } }))
    const before = readdirSync(dir).sort().map((f) => `${f}:${readFileSync(`${dir}/${f}`, 'utf8')}`)
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, LOOMWRIGHT_GUARD_STORE: `${dir}/storage.json` }, encoding: 'utf8' })
    const text = run('--repo', 'vikashruhilgit/studio-sandbox', '--fields', SANDBOX)
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /^Project setup proposal: vikashruhilgit\/studio-sandbox \(new project\)\n/)
    assert.ok(parseProposal(text.stdout).ok)
    const json = run('--repo', 'vikashruhilgit/studio-sandbox', '--fields', SANDBOX, '--json', '--store', `${dir}/storage.json`)
    assert.equal(json.status, 0, json.stderr)
    assert.match(JSON.parse(json.stdout).hash, /^[0-9a-f]{12}$/)
    const refused = run('--repo', 'vikashruhilgit/studio-sandbox', '--fields', '{"mergeRule":"ask","foo":1}')
    assert.equal(refused.status, 2)
    assert.equal(refused.stdout, '')
    assert.match(refused.stderr, /foo is not a field/)
    const after = readdirSync(dir).sort().map((f) => `${f}:${readFileSync(`${dir}/${f}`, 'utf8')}`)
    assert.deepEqual(after, before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
