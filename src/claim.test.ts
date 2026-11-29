// The claim protocol against the in-memory GitHub: marker format, lease expiry, races.
import { assert, test } from 'orca/testing'
import {
  CLAIM_LABEL,
  handoverClaim,
  checkClaim,
  claimCommentBody,
  claimsFrom,
  isLive,
  isoSeconds,
  parseLeaseUntil,
  parseMarker,
  releaseClaim,
  renewClaim,
  serializeMarker,
  takeClaim,
  type Marker
} from './claim'
import { fakeGitHub } from './fake-github'

const REPO = 'acme/widgets'
const MIN = 60_000

function setup() {
  const gh = fakeGitHub()
  const options = { github: gh, now: () => gh.clock.now }
  return { gh, options }
}

const marker = (holder: string, leaseUntilMs: number, kind: Marker['kind'] = 'loomwright') =>
  claimCommentBody({ holder, kind, leaseUntil: isoSeconds(leaseUntilMs) })

test('serializes the exact v1 marker and parses it back', () => {
  const m: Marker = { holder: 'orca-bot@mac', kind: 'orca-bot', leaseUntil: '2026-11-28T12:30:00Z' }
  const line = serializeMarker(m)
  assert.equal(
    line,
    '<!-- loomwright-claim v1 holder=orca-bot@mac kind=orca-bot lease_until=2026-11-28T12:30:00Z -->'
  )
  assert.deepEqual(parseMarker(line), m)
  assert.deepEqual(parseMarker(`some text\n${claimCommentBody(m)}`), m)
})

test('rejects malformed markers and bad fields', () => {
  assert.equal(parseMarker('<!-- loomwright-claim v2 holder=a kind=orca-bot lease_until=2026-11-28T12:30:00Z -->'), null)
  assert.equal(parseMarker('<!-- loomwright-claim v1 holder=a kind=robot lease_until=2026-11-28T12:30:00Z -->'), null)
  assert.equal(parseMarker('<!-- loomwright-claim v1 holder=a kind=orca-bot lease_until=soon -->'), null)
  assert.equal(parseMarker('no marker here'), null)
  assert.throws(() => serializeMarker({ holder: 'has space', kind: 'orca-bot', leaseUntil: '2026-11-28T12:30:00Z' }))
  assert.throws(() => serializeMarker({ holder: 'x', kind: 'nope' as never, leaseUntil: '2026-11-28T12:30:00Z' }))
  assert.equal(isoSeconds(Date.parse('2026-11-28T12:30:00.987Z')), '2026-11-28T12:30:00Z')
})

test('lease_until: only YYYY-MM-DDTHH:MM:SSZ naming a real UTC instant is accepted', () => {
  const valid: Array<[string, number]> = [
    ['2026-11-28T12:30:00Z', Date.UTC(2026, 10, 28, 12, 30, 0)],
    ['2028-02-29T00:00:00Z', Date.UTC(2028, 1, 29)] // leap day
  ]
  for (const [value, ms] of valid) {
    assert.equal(parseLeaseUntil(value), ms, value)
    assert.equal(isoSeconds(ms), value, `serializes back to ${value}`)
  }
  const ignored = [
    '2026-11-28T12:30:00', // no Z: Date.parse would read it as LOCAL time
    '2026-11-28T12:30:00.000Z', // fractional seconds
    '2026-11-28T12:30:00.5Z',
    '2026-11-28T12:30:00+00:00', // offsets, even a zero one
    '2026-11-28T12:30:00-05:00',
    '2026-11-28T12:30:00+0530',
    '2026-11-28T12:30:00z', // lowercase z
    '2026-11-28', // date only
    '2026-11-28T12:30Z', // no seconds
    '2026-02-30T12:00:00Z', // impossible date
    '2027-02-29T12:00:00Z', // not a leap year
    '2026-11-28T24:00:00Z',
    '2026-11-28T12:30:60Z',
    ' 2026-11-28T12:30:00Z',
    'Sat, 28 Nov 2026 12:30:00 GMT'
  ]
  const far = Date.UTC(2000, 0, 1)
  for (const value of ignored) {
    assert.equal(parseLeaseUntil(value), null, value)
    // Ignored, exactly as docs/CLAIM.md says: the marker does not parse, and is never live.
    assert.equal(parseMarker(`<!-- loomwright-claim v1 holder=a kind=orca-bot lease_until=${value} -->`), null, value)
    assert.equal(isLive({ leaseUntil: value }, far), false, value)
    assert.throws(() => serializeMarker({ holder: 'a', kind: 'orca-bot', leaseUntil: value }))
  }
})

test('a comment whose lease_until is not strict does not hold the PR', async () => {
  const { gh, options } = setup()
  const future = isoSeconds(gh.clock.now + 30 * MIN)
  gh.seed(REPO, 4, `<!-- loomwright-claim v1 holder=a kind=orca-bot lease_until=${future.slice(0, -1)} -->`)
  gh.seed(REPO, 4, `<!-- loomwright-claim v1 holder=b kind=orca-bot lease_until=${future.replace('Z', '+00:00')} -->`)
  assert.equal(claimsFrom(gh.comments(REPO, 4)).length, 0)
  assert.equal((await checkClaim(options, REPO, 4)).status, 'free')
})

test('only owners, members and collaborators can claim', () => {
  const { gh } = setup()
  gh.seed(REPO, 1, marker('drive-by', gh.clock.now + 10 * MIN), { association: 'NONE' })
  gh.seed(REPO, 1, marker('contrib', gh.clock.now + 10 * MIN), { association: 'CONTRIBUTOR' })
  gh.seed(REPO, 1, marker('maint', gh.clock.now + 10 * MIN), { association: 'MEMBER' })
  assert.deepEqual(claimsFrom(gh.comments(REPO, 1)).map((c) => c.holder), ['maint'])
})

test('take on a free PR posts one marker and the label; check reports the holder', async () => {
  const { gh, options } = setup()
  const taken = await takeClaim(options, { repo: REPO, pr: 7, holder: 'orca-bot@a', kind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(taken.ok, true)
  assert.equal(gh.comments(REPO, 7).length, 1)
  assert.deepEqual(gh.labels(REPO, 7), [CLAIM_LABEL])
  const checked = await checkClaim(options, REPO, 7)
  assert.equal(checked.status, 'held')
  if (checked.status === 'held') {
    assert.equal(checked.claim.holder, 'orca-bot@a')
    assert.equal(checked.claim.leaseUntil, '2026-11-28T12:30:00Z')
  }
})

test('take refuses with who holds a live claim, and writes nothing', async () => {
  const { gh, options } = setup()
  gh.seed(REPO, 7, marker('loomwright@ci', gh.clock.now + 10 * MIN))
  const result = await takeClaim(options, { repo: REPO, pr: 7, holder: 'orca-bot@a', kind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.reason, 'held')
    assert.equal(result.heldBy.holder, 'loomwright@ci')
    assert.equal(result.heldBy.kind, 'loomwright')
  }
  assert.equal(gh.comments(REPO, 7).length, 1)
  assert.ok(!gh.calls.some((c) => c.startsWith('create') || c.startsWith('label')))
})

test('an expired lease counts as free, and taking over replaces the expired marker', async () => {
  const { gh, options } = setup()
  const old = gh.seed(REPO, 7, marker('loomwright@ci', gh.clock.now + 5 * MIN))
  gh.clock.now += 6 * MIN
  const checked = await checkClaim(options, REPO, 7)
  assert.equal(checked.status, 'free')
  if (checked.status === 'free') assert.equal(checked.expired.length, 1)

  const taken = await takeClaim(options, { repo: REPO, pr: 7, holder: 'orca-bot@a', kind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(taken.ok, true)
  if (taken.ok) assert.equal(taken.replacedExpired, 1)
  const left = gh.comments(REPO, 7)
  assert.equal(left.length, 1)
  assert.notEqual(left[0].id, old.id)
  assert.equal(parseMarker(left[0].body)?.holder, 'orca-bot@a')
})

test('the lease boundary: live strictly before lease_until, free at it', async () => {
  const { gh, options } = setup()
  gh.seed(REPO, 3, marker('x', gh.clock.now + MIN))
  gh.clock.now += MIN - 1000
  assert.equal((await checkClaim(options, REPO, 3)).status, 'held')
  gh.clock.now += 1000
  assert.equal((await checkClaim(options, REPO, 3)).status, 'free')
})

test('race: an earlier live marker landing before our re-read wins; we delete ours and refuse', async () => {
  const { gh, options } = setup()
  // The other taker's comment was created a second before ours but only becomes visible now.
  gh.afterNextCreate = () => {
    gh.seed(REPO, 9, marker('loomwright@ci', gh.clock.now + 30 * MIN), { at: gh.clock.now - 1000 })
  }
  const result = await takeClaim(options, { repo: REPO, pr: 9, holder: 'orca-bot@a', kind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.reason, 'lost-race')
    assert.equal(result.heldBy.holder, 'loomwright@ci')
  }
  const left = gh.comments(REPO, 9)
  assert.equal(left.length, 1)
  assert.equal(parseMarker(left[0].body)?.holder, 'loomwright@ci')
  assert.deepEqual(gh.labels(REPO, 9), [])
})

test('race: a later marker loses to ours; we keep the claim', async () => {
  const { gh, options } = setup()
  gh.afterNextCreate = () => {
    gh.clock.now += 1000
    gh.seed(REPO, 9, marker('loomwright@ci', gh.clock.now + 30 * MIN))
  }
  const result = await takeClaim(options, { repo: REPO, pr: 9, holder: 'orca-bot@a', kind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(result.ok, true)
  // The loser's marker stays until the loser deletes it; it never wins while ours is live.
  const checked = await checkClaim(options, REPO, 9)
  assert.equal(checked.status === 'held' && checked.claim.holder, 'orca-bot@a')
})

test('race: same-second markers are ordered by comment id', async () => {
  const { gh } = setup()
  const at = gh.clock.now
  gh.seed(REPO, 4, marker('second', at + 30 * MIN), { at })
  gh.seed(REPO, 4, marker('third', at + 30 * MIN), { at })
  const claims = claimsFrom(gh.comments(REPO, 4))
  assert.deepEqual(claims.map((c) => c.holder), ['second', 'third'])
})

test('renew edits the marker in place; an expired claim cannot be renewed', async () => {
  const { gh, options } = setup()
  await takeClaim(options, { repo: REPO, pr: 5, holder: 'me', kind: 'orca-bot', leaseMs: 10 * MIN })
  const id = gh.comments(REPO, 5)[0].id
  gh.clock.now += 5 * MIN
  const renewed = await renewClaim(options, { repo: REPO, pr: 5, holder: 'me', leaseMs: 30 * MIN })
  assert.equal(renewed.ok, true)
  assert.equal(gh.comments(REPO, 5).length, 1)
  assert.equal(gh.comments(REPO, 5)[0].id, id)
  assert.equal(parseMarker(gh.comments(REPO, 5)[0].body)?.leaseUntil, '2026-11-28T12:35:00Z')

  gh.clock.now += 31 * MIN
  const late = await renewClaim(options, { repo: REPO, pr: 5, holder: 'me', leaseMs: 30 * MIN })
  assert.deepEqual(late, { ok: false, reason: 'expired' })
  const stranger = await renewClaim(options, { repo: REPO, pr: 6, holder: 'me', leaseMs: 30 * MIN })
  assert.deepEqual(stranger, { ok: false, reason: 'not-held' })
})

test('renew refuses when someone else holds the PR', async () => {
  const { gh, options } = setup()
  gh.seed(REPO, 5, marker('other', gh.clock.now + 30 * MIN))
  const result = await renewClaim(options, { repo: REPO, pr: 5, holder: 'me', leaseMs: 30 * MIN })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.reason, 'held')
})

test('taking what you hold renews it instead of posting a second marker', async () => {
  const { gh, options } = setup()
  await takeClaim(options, { repo: REPO, pr: 5, holder: 'me', kind: 'orca-bot', leaseMs: 10 * MIN })
  const again = await takeClaim(options, { repo: REPO, pr: 5, holder: 'me', kind: 'orca-bot', leaseMs: 10 * MIN })
  assert.equal(again.ok && again.renewed, true)
  assert.equal(gh.comments(REPO, 5).length, 1)
})

test('release deletes only our markers and removes the label when nothing else is live', async () => {
  const { gh, options } = setup()
  await takeClaim(options, { repo: REPO, pr: 8, holder: 'me', kind: 'orca-bot', leaseMs: 10 * MIN })
  gh.seed(REPO, 8, 'an ordinary review comment')
  const released = await releaseClaim(options, { repo: REPO, pr: 8, holder: 'me' })
  assert.deepEqual(released, { released: true, removed: 1, labelRemoved: true })
  assert.deepEqual(gh.comments(REPO, 8).map((c) => c.body), ['an ordinary review comment'])
  assert.deepEqual(gh.labels(REPO, 8), [])
  assert.equal((await checkClaim(options, REPO, 8)).status, 'free')

  const nothing = await releaseClaim(options, { repo: REPO, pr: 8, holder: 'me' })
  assert.equal(nothing.released, false)
})

test('release keeps the label while another live claim is on the PR', async () => {
  const { gh, options } = setup()
  gh.seed(REPO, 8, marker('mine', gh.clock.now + 30 * MIN))
  gh.seed(REPO, 8, marker('theirs', gh.clock.now + 30 * MIN), { at: gh.clock.now + 1000 })
  await gh.addLabel(REPO, 8, CLAIM_LABEL)
  const released = await releaseClaim(options, { repo: REPO, pr: 8, holder: 'mine' })
  assert.equal(released.labelRemoved, false)
  assert.deepEqual(gh.labels(REPO, 8), [CLAIM_LABEL])
})

// --- Handover (dev bot → pr-merge and back; docs/HANDOFF.md) ------------------------------------

test('handover: the new marker lands before the old one goes, so there is never a gap or two holders', async () => {
  const { gh, options } = setup()
  await takeClaim(options, { repo: REPO, pr: 5, holder: 'sandbox-dev', kind: 'orca-bot', leaseMs: 30 * MIN })
  const holders: (string | null)[] = []
  // Snapshot the resolved holder after every write the handover makes.
  const observe = async () => {
    const checked = await checkClaim({ github: { ...gh, listComments: async (r, p) => gh.comments(r, p) }, now: options.now }, REPO, 5)
    holders.push(checked.status === 'held' ? checked.claim.holder : null)
  }
  const github = {
    ...gh,
    createComment: async (r: string, p: number, b: string) => {
      const c = await gh.createComment(r, p, b)
      await observe()
      return c
    },
    deleteComment: async (r: string, id: number) => {
      await gh.deleteComment(r, id)
      await observe()
    }
  }
  const result = await handoverClaim({ github, now: options.now }, {
    repo: REPO, pr: 5, from: 'sandbox-dev', to: 'pr-merge', toKind: 'orca-bot', leaseMs: 60 * MIN
  })
  assert.equal(result.ok, true)
  assert.deepEqual(holders, ['sandbox-dev', 'pr-merge'])
  const left = gh.comments(REPO, 5)
  assert.equal(left.length, 1)
  assert.equal(parseMarker(left[0].body)?.holder, 'pr-merge')
  assert.equal(parseMarker(left[0].body)?.leaseUntil, '2026-11-28T13:00:00Z')
  assert.deepEqual(gh.labels(REPO, 5), [CLAIM_LABEL])
})

test('handover refuses unless the caller holds the PR, and writes nothing', async () => {
  const { gh, options } = setup()
  const free = await handoverClaim(options, { repo: REPO, pr: 6, from: 'sandbox-dev', to: 'pr-merge', toKind: 'orca-bot', leaseMs: MIN })
  assert.deepEqual(free, { ok: false, reason: 'not-held' })
  gh.seed(REPO, 6, marker('loomwright@ci', gh.clock.now + 10 * MIN))
  const other = await handoverClaim(options, { repo: REPO, pr: 6, from: 'sandbox-dev', to: 'pr-merge', toKind: 'orca-bot', leaseMs: MIN })
  assert.equal(other.ok, false)
  if (!other.ok) {
    assert.equal(other.reason, 'held')
    assert.equal(other.heldBy?.holder, 'loomwright@ci')
  }
  assert.ok(!gh.calls.some((c) => c.startsWith('create') || c.startsWith('delete')))
  await assert.rejects(handoverClaim(options, { repo: REPO, pr: 6, from: 'a', to: 'a', toKind: 'orca-bot', leaseMs: MIN }))
})

test('handover: a rival marker that lands between ours and the re-read wins; ours is deleted and the caller keeps the PR', async () => {
  const { gh, options } = setup()
  await takeClaim(options, { repo: REPO, pr: 8, holder: 'sandbox-dev', kind: 'orca-bot', leaseMs: 30 * MIN })
  gh.clock.now += 1000
  gh.afterNextCreate = () => {
    gh.seed(REPO, 8, marker('rival', gh.clock.now + 30 * MIN), { at: gh.clock.now - 500 })
  }
  const result = await handoverClaim(options, { repo: REPO, pr: 8, from: 'sandbox-dev', to: 'pr-merge', toKind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.reason, 'lost-race')
    assert.equal(result.heldBy?.holder, 'rival')
  }
  const holders = gh.comments(REPO, 8).map((c) => parseMarker(c.body)?.holder)
  assert.deepEqual(holders, ['sandbox-dev', 'rival'])
})

test('handover back (fix-needed): pr-merge → dev bot uses the same operation', async () => {
  const { gh, options } = setup()
  await takeClaim(options, { repo: REPO, pr: 4, holder: 'pr-merge', kind: 'orca-bot', leaseMs: 30 * MIN })
  const back = await handoverClaim(options, { repo: REPO, pr: 4, from: 'pr-merge', to: 'sandbox-dev', toKind: 'orca-bot', leaseMs: 30 * MIN })
  assert.equal(back.ok, true)
  const checked = await checkClaim(options, REPO, 4)
  assert.equal(checked.status === 'held' && checked.claim.holder, 'sandbox-dev')
})
