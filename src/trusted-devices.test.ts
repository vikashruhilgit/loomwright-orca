// Trusted devices (src/trusted-devices.ts, docs/PHONE-APPROVAL.md "Which devices are trusted"): the
// frozen list and the trust rule. The worker's behaviour over storage is in proposals-worker.test.ts.
import { assert, test } from 'orca/testing'
import type { Item, ItemEvent } from './proposal'
import { FREEZE_CUTOFF, frozenDevices, trustedDevices } from './trusted-devices'

const CUTOFF = Date.parse(FREEZE_CUTOFF)
const NOW = Date.parse('2026-12-02T10:00:00.000Z')
const PHONE = '4766fc77-d82c-4723-bb05-55f8812e3f2e'
const MAC = 'b3d08790-1111-4222-8333-444444444444'
const LATER = 'c0ffee00-2222-4333-8444-555555555555'
const TONY = { kind: 'bot', botId: '9d76a689-642c-4328-b75b-2ba5414b6c9c' }
const owner = (device: string) => ({ kind: 'owner', device })

function item(events: ItemEvent[], number = 60): Item {
  return { number, bot: 'Tony', events: [{ id: 'e1', kind: 'made', actor: TONY, data: {}, at: NOW }, ...events] }
}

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

test('trust: frozen devices are trusted with nothing pinned; an untrusted one is not; a pin trusts any device', () => {
  const sorted = (s: Set<string>) => [...s].sort()
  assert.deepEqual(sorted(trustedDevices({ pinned: [], frozen: [PHONE, MAC], untrusted: [] })), [PHONE, MAC].sort())
  assert.deepEqual(sorted(trustedDevices({ pinned: [], frozen: [PHONE, MAC], untrusted: [PHONE] })), [MAC])
  assert.deepEqual(sorted(trustedDevices({ pinned: [LATER], frozen: [PHONE], untrusted: [PHONE] })), [LATER])
  // A pin wins over a revocation (the worker drops the revocation on a desk Pin anyway).
  assert.deepEqual(sorted(trustedDevices({ pinned: [PHONE], frozen: [PHONE], untrusted: [PHONE] })), [PHONE])
  // Not built yet: nothing is trusted automatically.
  assert.deepEqual(sorted(trustedDevices({ pinned: [], frozen: null, untrusted: [] })), [])
})
