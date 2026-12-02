// Trusted owner devices (docs/PHONE-APPROVAL.md "Which devices are trusted"): a phone answer is
// applied only when it comes from a trusted device. A device is trusted when
//  - the owner pinned it at the desk (the Projects panel), or
//  - it is on the FROZEN list (owner-kind item events Orca dated before FREEZE_CUTOFF, PR #29's
//    merge) and the owner has not untrusted it. Untrusting stores an explicit revocation that this
//    automatic rule never overrides; only a desk Pin trusts that device again.
//
// The frozen list is built once by the worker and never grows: a device paired after the cutoff has
// a new device id, so it can never be on it and needs a desk Pin. Before the cutoff nothing had a
// reason to forge a device id (phone approval did not exist), so a device Orca dated then as the
// owner's is trusted exactly as far as an approval trusts Orca's own stamp, no less.
//
// Replaces the one-time bootstrap pin request (PR #30): its CLI, item format and decision are gone;
// a stored `phone:bootstrapPin` value is ignored. Pure.
import type { Item } from './proposal'

/** PR #29 (phone approval, cbe051c) merged at this time. Owner devices Orca saw before it are
 *  trusted automatically. Fixed in code: it never moves. */
export const FREEZE_CUTOFF = '2026-12-01T03:46:09.000Z'
/** How the panel names the automatic trust. */
export const FROZEN_LABEL = 'trusted (paired before 1 Dec)'
/** Plugin storage keys (src/proposals-worker.ts writes them). */
export const PINNED_KEY = 'phone:pinnedDevices'
export const FROZEN_KEY = 'phone:bootstrapDevices'
export const UNTRUSTED_KEY = 'phone:untrustedDevices'
const DEVICE_RE = /^[A-Za-z0-9-]{8,64}$/

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_RE.test(value)
}

/** The owner devices Orca dated before the cutoff, from item events (events with no time do not
 *  count) and from the seen-devices record (a last-seen time before the cutoff means it answered
 *  before then). The worker stores this once and never grows it. */
export function frozenDevices(items: readonly Item[], seen: Record<string, number>, cutoff: number = Date.parse(FREEZE_CUTOFF)): string[] {
  const out = new Set<string>()
  for (const item of items) {
    for (const e of item.events) {
      const device = e.actor?.kind === 'owner' ? e.actor.device : undefined
      if (isDeviceId(device) && typeof e.at === 'number' && e.at > 0 && e.at < cutoff) out.add(device)
    }
  }
  for (const [device, at] of Object.entries(seen)) if (isDeviceId(device) && typeof at === 'number' && at > 0 && at < cutoff) out.add(device)
  return [...out].sort()
}

/** The devices whose owner answers are applied: pinned, plus frozen ones not untrusted. A frozen
 *  list not built yet (null) trusts nothing automatically. */
export function trustedDevices(input: { pinned: readonly string[]; frozen: readonly string[] | null; untrusted: readonly string[] }): Set<string> {
  const untrusted = new Set(input.untrusted)
  return new Set([...input.pinned, ...(input.frozen ?? []).filter((d) => !untrusted.has(d))])
}
