// Bootstrap pin (src/pin-request.ts, docs/PHONE-APPROVAL.md "First device from the phone"): the
// format, the frozen list, and every refusal of the one decision.
import { assert, test } from 'orca/testing'
import { ANSWER_ARROW, type ItemEvent, type Item } from './proposal'
import {
  DECLINE_LABEL,
  decidePin,
  FREEZE_CUTOFF,
  frozenDevices,
  newPinRequest,
  parsePinRequest,
  PIN_CLOSED,
  PIN_PROMPT,
  pinLabel,
  renderPinRequest,
  type PinDecideInput
} from './pin-request'

const CUTOFF = Date.parse(FREEZE_CUTOFF)
const NOW = Date.parse('2026-12-02T10:00:00.000Z')
const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
const MAC = 'b3d08790-1111-4222-8333-444444444444'
const LATER = 'c0ffee00-2222-4333-8444-555555555555'
const TONY = { kind: 'bot', botId: '9d76a689-642c-4328-b75b-2ba5414b6c9c' }

function request(device?: string, now = NOW) {
  const r = newPinRequest({ now, ...(device ? { device } : {}), nonce: '0123456789abcdef' })
  if (!r.ok) throw new Error(r.problems.join())
  return r
}

function question(id: string, r: ReturnType<typeof request>, at = NOW + 1000, labels = [pinLabel(r.code), DECLINE_LABEL]): ItemEvent {
  return { id, kind: 'commented', actor: TONY, data: { text: r.text, ask: { context: r.text, questions: [{ prompt: PIN_PROMPT, options: labels.map((label) => ({ label })) }] } }, at }
}

function answer(id: string, q: string, reply: string, actor: ItemEvent['actor'], at = NOW + 60_000): ItemEvent {
  return { id, kind: 'commented', actor, data: { text: `${PIN_PROMPT}${ANSWER_ARROW}${reply}`, answers: q }, at }
}

const owner = (device: string) => ({ kind: 'owner', device })

function item(events: ItemEvent[], number = 60): Item {
  return { number, bot: 'Tony', events: [{ id: 'e1', kind: 'made', actor: TONY, data: {}, at: NOW }, ...events] }
}

function run(items: Item[], over: Partial<PinDecideInput> = {}) {
  return decidePin({ items, frozen: [MAC, PHONE], closedForGood: false, closed: new Set(), now: NOW + 120_000, ...over })
}

const why = (d: ReturnType<typeof run>) => d.log.filter((l) => l.outcome !== 'seen').map((l) => `${l.outcome}: ${l.why ?? ''}`)

test('format: the request renders, parses back to the same code, and refuses non-canonical or reshaped blocks', () => {
  const r = request(PHONE)
  assert.match(r.code, /^[0-9a-f]{12}$/)
  assert.equal(r.request.expiresAt, '2026-12-03T10:00:00.000Z')
  const parsed = parsePinRequest(r.text)
  assert.equal(parsed.ok && parsed.code, r.code)
  assert.match(r.text, new RegExp(`Answer "Pin ${r.code}" to pin`))
  assert.equal(parsePinRequest(r.text.replace('"nonce"', ' "nonce"')).ok, false)
  assert.equal(parsePinRequest(r.text.split(r.request.expiresAt).join('2026-12-05T10:00:00.000Z')).ok, false, 'over 24 h')
  assert.equal(parsePinRequest(r.text + '\n' + r.text).ok, false, 'two blocks')
  assert.equal(newPinRequest({ now: NOW, device: 'x; rm -rf' }).ok, false)
  const a = newPinRequest({ now: NOW })
  const b = newPinRequest({ now: NOW })
  assert.ok(a.ok && b.ok && a.code !== b.code, 'random nonce: a fresh code per request')
})

test('frozen list: owner devices Orca dated before the cutoff only; no time, a bot, or a later device do not count', () => {
  const items: Item[] = [
    item([{ id: 'e2', kind: 'commented', actor: owner(MAC), data: {}, at: CUTOFF - 86_400_000 }], 1),
    item([{ id: 'e2', kind: 'commented', actor: owner(PHONE), data: {}, at: CUTOFF - 1 }], 2),
    item([{ id: 'e2', kind: 'commented', actor: owner(LATER), data: {}, at: CUTOFF + 1 }], 3),
    item([{ id: 'e2', kind: 'commented', actor: owner('dddddddd-no-time'), data: {} }], 4),
    item([{ id: 'e2', kind: 'commented', actor: { kind: 'bot', device: 'eeeeeeee-bot-device' }, data: {}, at: 1 }], 5)
  ]
  assert.deepEqual(frozenDevices(items, {}), [PHONE, MAC].sort())
  // The seen record counts only when its last answer was before the cutoff (and is a real time).
  assert.deepEqual(frozenDevices([], { [MAC]: CUTOFF - 5, [LATER]: CUTOFF + 5, 'ffffffff-zero-time': 0 }), [MAC])
})

test('pins the answering device, only it, when every check holds', () => {
  const r = request()
  const d = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])])
  assert.equal(d.pin?.device, PHONE)
  assert.equal(d.pin?.found.code, r.code)
  assert.deepEqual(why(d), [])
})

test('wrong device: a request for one device answered from the other pins nothing', () => {
  const r = request(MAC)
  const d = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])])
  assert.equal(d.pin, null)
  assert.match(why(d).join(), /request is for device b3d08790.*device 4766fc77.* answered \(a device pins only itself\)/)
  assert.equal(d.pending.length, 1, 'still open for the right device')
})

test('a device not on the frozen list, or first seen after the freeze, pins nothing', () => {
  const r = request()
  const notListed = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(LATER))])])
  assert.equal(notListed.pin, null)
  assert.match(why(notListed).join(), /device c0ffee00.* is not on the frozen list/)
  // First seen after the freeze: its own events built the list, and they are all after the cutoff.
  const history: Item[] = [item([{ id: 'e2', kind: 'commented', actor: owner(LATER), data: {}, at: CUTOFF + 60_000 }], 9)]
  const frozen = frozenDevices(history, { [LATER]: CUTOFF + 60_000 })
  assert.deepEqual(frozen, [])
  const later = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(LATER))])], { frozen })
  assert.equal(later.pin, null)
  // Not built yet: nothing can be pinned.
  const unbuilt = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])], { frozen: null })
  assert.equal(unbuilt.pin, null)
  assert.match(why(unbuilt).join(), /frozen list of owner devices is not built yet/)
})

test('a bot-kind answer, even one carrying a frozen device id, pins nothing', () => {
  const r = request()
  const d = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), { ...TONY, device: PHONE })])])
  assert.equal(d.pin, null)
  assert.match(why(d).join(), /answered by bot 9d76a689.*not the owner/)
})

test('expired: past expiresAt, or answered after it, closes the request', () => {
  const r = request()
  const late = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])], { now: Date.parse(r.request.expiresAt) + 1 })
  assert.equal(late.pin, null)
  assert.deepEqual(late.settle, [{ hash: r.code, outcome: 'expired' }])
  const answeredLate = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE), Date.parse(r.request.expiresAt) + 1)])])
  assert.equal(answeredLate.pin, null)
  assert.deepEqual(answeredLate.settle.map((s) => s.outcome), ['expired'])
  const unanswered = run([item([question('e10', r)])], { now: Date.parse(r.request.expiresAt) + 1 })
  assert.deepEqual(unanswered.settle.map((s) => s.outcome), ['expired'])
})

test('a stale question: the item asked something newer, so the answer pins nothing', () => {
  const r = request()
  const newer: ItemEvent = { id: 'e12', kind: 'commented', actor: TONY, data: { text: 'q', ask: { questions: [{ prompt: 'Something else?' }] } }, at: NOW + 2000 }
  const d = run([item([question('e10', r), newer, answer('e13', 'e10', pinLabel(r.code), owner(PHONE))])])
  assert.equal(d.pin, null)
  assert.match(why(d).join(), /answers e10, but the item's latest question is e12/)
})

test('a replay: a closed code, on the same item or copied to another, pins nothing', () => {
  const r = request()
  const events = [question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))]
  const d = run([item(events, 60), item(events, 61)], { closed: new Set([r.code]) })
  assert.equal(d.pin, null)
  assert.deepEqual(d.settle, [])
  // Two open copies of one request in one round: the first pins, the copy is refused.
  const both = run([item(events, 60), item(events, 61)])
  assert.equal(both.pin?.found.item, 60)
  assert.deepEqual(both.settle, [{ hash: r.code, outcome: 'refused' }])
})

test('closed for good: once any device is pinned, every request is refused', () => {
  const r = request()
  const d = run([item([question('e10', r), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])], { closedForGood: true })
  assert.equal(d.pin, null)
  assert.deepEqual(d.settle, [{ hash: r.code, outcome: 'refused' }])
  assert.equal(d.log.find((l) => l.outcome === 'refused')?.why, PIN_CLOSED)
  assert.equal(d.pending.length, 0)
})

test('Cancel closes; another reply, an edited text or a malformed question pins nothing', () => {
  const r = request()
  const cancel = run([item([question('e10', r), answer('e11', 'e10', DECLINE_LABEL, owner(PHONE))])])
  assert.deepEqual(cancel.settle, [{ hash: r.code, outcome: 'rejected' }])
  const other = run([item([question('e10', r), answer('e11', 'e10', 'Pin 000000000000', owner(PHONE))])])
  assert.equal(other.pin, null)
  const edited = question('e10', r)
  const ask = (edited.data as { ask: { context: string } }).ask
  ask.context = ask.context.replace('pins the device you answer from', 'pins every device')
  const e = run([item([edited, answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])])
  assert.equal(e.pin, null)
  assert.match(why(e).join(), /item text differs/)
  const wrongOptions = run([item([question('e10', r, NOW + 1000, [pinLabel(r.code), 'Pin both']), answer('e11', 'e10', pinLabel(r.code), owner(PHONE))])])
  assert.equal(wrongOptions.pin, null)
  assert.ok(wrongOptions.log.some((l) => l.outcome === 'ignored' && /the question is not/.test(l.why ?? '')))
  assert.equal(renderPinRequest(r.request), r.text)
})
