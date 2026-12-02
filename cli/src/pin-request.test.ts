// `pin-request` (docs/PHONE-APPROVAL.md "First device from the phone"): arguments, the result
// (text, code, the ask), the early refusals (path closed, device not frozen), and the compiled CLI
// against a temp store, which it must leave exactly as it was.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { assert, test } from 'orca/testing'
import { BOOTSTRAP_KEY, DECLINE_LABEL, FROZEN_KEY, parsePinRequest, PIN_CLOSED, PINNED_KEY, pinLabel } from '../../src/pin-request'
import { parseArgs, pinRequest } from './pin-request-core'

declare const process: { cwd(): string; execPath: string; env: Record<string, string | undefined> }

const NOW = Date.parse('2026-12-02T10:00:00.000Z')
const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
const MAC = 'b3d08790-1111-4222-8333-444444444444'
const FROZEN = { [FROZEN_KEY]: { devices: [MAC, PHONE].sort(), cutoff: '2026-12-01T03:46:09.000Z', frozenAt: '2026-12-02T09:00:00.000Z' } }

test('pin-request returns the text, the code, the one question and its two options', () => {
  const r = pinRequest({ device: null }, FROZEN, NOW, '0123456789abcdef')
  assert.equal(r.ok, true)
  if (!r.ok) return
  const parsed = parsePinRequest(r.text)
  assert.equal(parsed.ok && parsed.code, r.code)
  assert.deepEqual(r.ask, { prompt: 'Pin this device for Loomwright approvals?', options: [pinLabel(r.code), DECLINE_LABEL] })
  assert.match(r.command, /--status needs-you --comment-file .* --ask "Pin this device for Loomwright approvals\?" --option "Pin [0-9a-f]{12}" --option "Cancel"/)
  assert.equal(r.request.expiresAt, '2026-12-03T10:00:00.000Z')
  assert.deepEqual(r.frozen, [MAC, PHONE].sort())
  const forPhone = pinRequest({ device: PHONE }, FROZEN, NOW)
  assert.equal(forPhone.ok && forPhone.request.device, PHONE)
})

test('pin-request refuses early: a device pinned, the path closed, a device off the frozen list, an empty list', () => {
  const closed = (store: Record<string, unknown>) => {
    const r = pinRequest({ device: null }, store, NOW)
    return r.ok ? '' : r.problems.join()
  }
  assert.equal(closed({ ...FROZEN, [PINNED_KEY]: { devices: [{ device: PHONE, pinnedAt: 'x' }] } }), PIN_CLOSED)
  assert.equal(closed({ ...FROZEN, [BOOTSTRAP_KEY]: { closed: true, reason: 'x', at: 'y' } }), PIN_CLOSED)
  assert.match(closed({ [FROZEN_KEY]: { devices: [] } }), /no owner device is on the frozen list/)
  const off = pinRequest({ device: 'c0ffee00-2222-4333-8444-555555555555' }, FROZEN, NOW)
  assert.match(off.ok ? '' : off.problems.join(), /not on the frozen list/)
  // Not built yet: the request is made; the worker decides once the list exists.
  assert.equal(pinRequest({ device: null }, {}, NOW).ok, true)
  assert.throws(() => parseArgs(['--device']), /--device needs a value/)
  assert.throws(() => parseArgs(['--pin']), /unknown argument --pin/)
  assert.deepEqual(parseArgs(['--device', PHONE, '--json']), { device: PHONE, store: null, json: true })
})

const CLI = `${process.cwd()}/cli/lib/cli/src/pin-request.js`

test('the compiled CLI prints the text from a temp store and writes nothing there; refused exits 2', () => {
  const dir = mkdtempSync(`${tmpdir()}/pin-request-cli-`)
  try {
    writeFileSync(`${dir}/storage.json`, JSON.stringify(FROZEN))
    const before = readdirSync(dir).sort().map((f) => `${f}:${readFileSync(`${dir}/${f}`, 'utf8')}`)
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, LOOMWRIGHT_GUARD_STORE: `${dir}/storage.json` }, encoding: 'utf8' })
    const text = run()
    assert.equal(text.status, 0, text.stderr)
    assert.match(text.stdout, /^Pin a device for Loomwright phone approvals\n/)
    assert.ok(parsePinRequest(text.stdout).ok)
    const json = run('--json', '--device', PHONE, '--store', `${dir}/storage.json`)
    assert.equal(json.status, 0, json.stderr)
    assert.match(JSON.parse(json.stdout).code, /^[0-9a-f]{12}$/)
    const refused = run('--device', 'c0ffee00-2222-4333-8444-555555555555')
    assert.equal(refused.status, 2)
    assert.equal(refused.stdout, '')
    assert.match(refused.stderr, /not on the frozen list/)
    const after = readdirSync(dir).sort().map((f) => `${f}:${readFileSync(`${dir}/${f}`, 'utf8')}`)
    assert.deepEqual(after, before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
