// CLAIM.md v1 conformance: the shared lease_until vectors (docs/claim-vectors/, adopted from
// Loomwright) must all be accepted / rejected by parseLeaseUntil, and the file's accept_re must be
// our regex. A change to the vectors goes through both repos (docs/CLAIM.md "Conformance").
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { isLive, LEASE_UNTIL_RE, parseLeaseUntil, parseMarker } from './claim'

declare const process: { cwd(): string }

type Vectors = {
  accept_re: string
  now: string
  accept: { lease_until: string; note?: string }[]
  reject: { lease_until: string; why?: string }[]
}

const vectors = JSON.parse(
  readFileSync(`${process.cwd()}/docs/claim-vectors/lease-until-vectors.json`, 'utf8')
) as Vectors

test('conformance: accept_re is our lease_until regex', () => {
  assert.equal(vectors.accept_re, LEASE_UNTIL_RE.source)
  assert.equal(LEASE_UNTIL_RE.flags, '')
})

test('conformance: every accept vector parses, round-trips and is live at `now`', () => {
  assert.ok(vectors.accept.length > 0)
  const now = Date.parse(vectors.now)
  for (const { lease_until: value } of vectors.accept) {
    const ms = parseLeaseUntil(value)
    assert.ok(ms !== null, `accept ${value}`)
    assert.equal(new Date(ms as number).toISOString().replace('.000Z', 'Z'), value, value)
    assert.ok(parseMarker(`<!-- loomwright-claim v1 holder=a kind=orca-bot lease_until=${value} -->`) !== null, value)
    assert.equal(isLive({ leaseUntil: value }, now), true, value)
  }
})

test('conformance: every reject vector is refused and never live', () => {
  assert.ok(vectors.reject.length > 0)
  const now = Date.parse(vectors.now)
  for (const { lease_until: value, why } of vectors.reject) {
    assert.equal(parseLeaseUntil(value), null, `reject ${JSON.stringify(value)} (${why})`)
    assert.equal(isLive({ leaseUntil: value }, now), false, value)
  }
})
