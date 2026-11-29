// The PR claim protocol, with no Orca or Node dependency: the marker format, lease expiry and the
// take / renew / release / check operations over a small GitHub client interface. docs/CLAIM.md
// is the contract other tools (Loomwright) implement; keep the two in step.

export const CLAIM_LABEL = 'loomwright:claimed'
/** Loomwright adds it after releasing its claim when its trusted auto-merge parks a PR, so the
 *  `pr-merge` bot can pick the PR up; whoever takes the claim next removes it (docs/CLAIM.md). */
export const PARKED_LABEL = 'loomwright:parked'
/** Soft cap on a lease: holders take or renew for at most this long (readers do not enforce it;
 *  a crashed holder blocks a PR for at most this long). */
export const MAX_LEASE_MINUTES = 120
export const CLAIM_KINDS = ['orca-bot', 'loomwright'] as const
export type ClaimKind = (typeof CLAIM_KINDS)[number]

/** Author associations whose marker comments count. Anyone can comment on a public PR; only
 *  people with write access to the repo can claim it. */
export const TRUSTED_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR'] as const

const HOLDER_RE = /^[A-Za-z0-9._:@/+-]{1,100}$/
const MARKER_RE =
  /<!-- loomwright-claim v1 holder=(\S+) kind=(\S+) lease_until=(\S+) -->/

export type Marker = { holder: string; kind: ClaimKind; leaseUntil: string }

/** An ISO-8601 UTC timestamp at second precision, e.g. `2026-11-28T12:00:00Z`: the only form a
 *  `lease_until` is written in. */
export function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** Exported so the conformance test can pin it to the shared vectors' `accept_re`
 *  (docs/claim-vectors/). */
export const LEASE_UNTIL_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/

/** A `lease_until` in epoch ms, or null unless it is exactly `YYYY-MM-DDTHH:MM:SSZ` naming a real
 *  UTC instant (docs/CLAIM.md). `Date.parse` is not used on its own because it also accepts a
 *  missing `Z` (read as LOCAL time), offsets, fractions and lowercase `z`, which would make this
 *  reader disagree with other implementations about whether a lease is live. The round trip
 *  through isoSeconds rejects impossible dates and times (2026-02-30, 24:00:00, :60). */
export function parseLeaseUntil(value: string): number | null {
  if (!LEASE_UNTIL_RE.test(value)) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || isoSeconds(ms) !== value) return null
  return ms
}

export function isValidHolder(holder: string): boolean {
  return HOLDER_RE.test(holder)
}

export function isClaimKind(kind: string): kind is ClaimKind {
  return (CLAIM_KINDS as readonly string[]).includes(kind)
}

/** The marker line alone. Throws on a holder or kind the format cannot carry. */
export function serializeMarker(marker: Marker): string {
  if (!isValidHolder(marker.holder)) throw new Error(`invalid holder id: ${marker.holder}`)
  if (!isClaimKind(marker.kind)) throw new Error(`invalid claim kind: ${marker.kind}`)
  if (parseLeaseUntil(marker.leaseUntil) === null) {
    throw new Error(`invalid lease_until: ${marker.leaseUntil}`)
  }
  return `<!-- loomwright-claim v1 holder=${marker.holder} kind=${marker.kind} lease_until=${marker.leaseUntil} -->`
}

/** The whole comment body: the marker first, then a line for people reading the PR. */
export function claimCommentBody(marker: Marker): string {
  return (
    `${serializeMarker(marker)}\n` +
    `🔒 Claimed by \`${marker.holder}\` (${marker.kind}) until ${marker.leaseUntil}. ` +
    'Other automation should leave this PR alone until the claim is released or the lease expires. ' +
    'Contract: https://github.com/vikashruhilgit/loomwright-orca/blob/main/docs/CLAIM.md'
  )
}

/** The first marker in a comment body, or null when it has none or it is malformed. */
export function parseMarker(body: string): Marker | null {
  const match = MARKER_RE.exec(body)
  if (!match) return null
  const [, holder, kind, leaseUntil] = match
  if (!isValidHolder(holder) || !isClaimKind(kind)) return null
  if (parseLeaseUntil(leaseUntil) === null) return null
  return { holder, kind, leaseUntil }
}

/** Live while now < lease_until; a lease_until not in the strict form is never live. */
export function isLive(marker: Pick<Marker, 'leaseUntil'>, nowMs: number): boolean {
  const until = parseLeaseUntil(marker.leaseUntil)
  return until !== null && until > nowMs
}

// --- GitHub ------------------------------------------------------------------------------------

/** One issue comment on the PR, as the REST API gives it. */
export type IssueComment = {
  id: number
  body: string
  /** ISO timestamp. */
  createdAt: string
  author: string
  authorAssociation: string
}

/** The calls the protocol needs; src/gh.ts implements it over the `gh` CLI, tests fake it. */
export type GitHubClient = {
  listComments(repo: string, pr: number): Promise<IssueComment[]>
  createComment(repo: string, pr: number, body: string): Promise<IssueComment>
  updateComment(repo: string, commentId: number, body: string): Promise<void>
  deleteComment(repo: string, commentId: number): Promise<void>
  addLabel(repo: string, pr: number, label: string): Promise<void>
  /** Resolves when the label is gone, including when it was never there: true when this call
   *  removed it, false when it was not on the PR. */
  removeLabel(repo: string, pr: number, label: string): Promise<boolean>
}

/** A marker comment that counts: parsed, and written by someone with write access. */
export type Claim = Marker & {
  commentId: number
  createdAt: string
  author: string
}

export type CheckResult = { status: 'free'; expired: Claim[] } | { status: 'held'; claim: Claim }
export type TakeResult =
  | { ok: true; claim: Claim; replacedExpired: number; renewed: boolean }
  | { ok: false; reason: 'held' | 'lost-race'; heldBy: Claim }
export type RenewResult =
  | { ok: true; claim: Claim }
  | { ok: false; reason: 'not-held' | 'expired' | 'held'; heldBy?: Claim }
export type HandoverResult =
  | { ok: true; claim: Claim; removed: number }
  | { ok: false; reason: 'not-held' | 'held' | 'lost-race'; heldBy?: Claim }
export type ReleaseResult = { released: boolean; removed: number; labelRemoved: boolean }

export type ClaimOptions = {
  github: GitHubClient
  now: () => number
}

/** Every counting marker on the PR, earliest-created first (comment id breaks a same-second tie). */
export function claimsFrom(comments: readonly IssueComment[]): Claim[] {
  const claims: Claim[] = []
  for (const comment of comments) {
    if (!(TRUSTED_ASSOCIATIONS as readonly string[]).includes(comment.authorAssociation)) continue
    const marker = parseMarker(comment.body)
    if (!marker) continue
    claims.push({
      ...marker,
      commentId: comment.id,
      createdAt: comment.createdAt,
      author: comment.author
    })
  }
  return claims.sort(compareClaims)
}

// createdAt is GitHub's own timestamp, not a contract field: it only orders markers, and a strict
// parse would turn a server-side format change (e.g. fractional seconds) into an unordered list.
// Date.parse reads the API's `...Z` form as UTC, which is all the ordering needs.
function compareClaims(a: Claim, b: Claim): number {
  const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt)
  return byTime !== 0 ? byTime : a.commentId - b.commentId
}

/** The claim that holds the PR now: the earliest-created live marker, or null. */
export function winner(claims: readonly Claim[], nowMs: number): Claim | null {
  return claims.find((claim) => isLive(claim, nowMs)) ?? null
}

export async function checkClaim(
  options: ClaimOptions,
  repo: string,
  pr: number
): Promise<CheckResult> {
  const claims = claimsFrom(await options.github.listComments(repo, pr))
  const now = options.now()
  const held = winner(claims, now)
  if (held) return { status: 'held', claim: held }
  return { status: 'free', expired: claims.filter((claim) => !isLive(claim, now)) }
}

export async function takeClaim(
  options: ClaimOptions,
  input: { repo: string; pr: number; holder: string; kind: ClaimKind; leaseMs: number }
): Promise<TakeResult> {
  const { github, now } = options
  const { repo, pr, holder, kind } = input
  const before = claimsFrom(await github.listComments(repo, pr))
  const current = winner(before, now())

  if (current && current.holder !== holder) {
    return { ok: false, reason: 'held', heldBy: current }
  }
  if (current && current.holder === holder) {
    // Taking what you already hold is a renew: one marker, edited in place.
    const renewed = await renewClaim(options, { repo, pr, holder, leaseMs: input.leaseMs })
    if (renewed.ok) return { ok: true, claim: renewed.claim, replacedExpired: 0, renewed: true }
    if (renewed.heldBy) return { ok: false, reason: 'lost-race', heldBy: renewed.heldBy }
  }

  // Free. Expired markers are replaced: delete them (best effort; they no longer count anyway).
  const expired = before.filter((claim) => !isLive(claim, now()))
  let replacedExpired = 0
  for (const claim of expired) {
    try {
      await github.deleteComment(repo, claim.commentId)
      replacedExpired += 1
    } catch {
      // Someone else's comment we may not delete; it is expired, so it is ignored.
    }
  }

  const marker: Marker = { holder, kind, leaseUntil: isoSeconds(now() + input.leaseMs) }
  const mine = await github.createComment(repo, pr, claimCommentBody(marker))

  // Race: re-read. The earliest-created live marker wins; a loser deletes its own and refuses.
  const after = claimsFrom(await github.listComments(repo, pr))
  const won = winner(after, now())
  if (!won || won.commentId !== mine.id) {
    await github.deleteComment(repo, mine.id)
    const heldBy = won ?? after.find((claim) => claim.commentId !== mine.id)
    if (heldBy) return { ok: false, reason: 'lost-race', heldBy }
    // Our comment did not read back (e.g. the token's association is not trusted): fail loud.
    throw new Error(
      `claim comment ${mine.id} on ${repo}#${pr} did not read back as a counting marker; ` +
        'is the GitHub account an owner, member or collaborator of the repo?'
    )
  }
  await github.addLabel(repo, pr, CLAIM_LABEL)
  return {
    ok: true,
    claim: { ...marker, commentId: mine.id, createdAt: won.createdAt, author: won.author },
    replacedExpired,
    renewed: false
  }
}

export async function renewClaim(
  options: ClaimOptions,
  input: { repo: string; pr: number; holder: string; leaseMs: number }
): Promise<RenewResult> {
  const { github, now } = options
  const claims = claimsFrom(await github.listComments(input.repo, input.pr))
  const held = winner(claims, now())
  if (held && held.holder !== input.holder) return { ok: false, reason: 'held', heldBy: held }
  if (!held) {
    // An expired claim is not revived: a renew could otherwise win a race against someone who
    // took the PR while it was free. Take it again instead.
    const mineExpired = claims.some((claim) => claim.holder === input.holder)
    return { ok: false, reason: mineExpired ? 'expired' : 'not-held' }
  }
  const leaseUntil = isoSeconds(now() + input.leaseMs)
  await github.updateComment(
    input.repo,
    held.commentId,
    claimCommentBody({ holder: held.holder, kind: held.kind, leaseUntil })
  )
  // Duplicates of our own marker (a retried take) are folded into the one we keep.
  for (const extra of claims) {
    if (extra.holder === input.holder && extra.commentId !== held.commentId) {
      await github.deleteComment(input.repo, extra.commentId).catch(() => undefined)
    }
  }
  return { ok: true, claim: { ...held, leaseUntil } }
}

export async function releaseClaim(
  options: ClaimOptions,
  input: { repo: string; pr: number; holder: string }
): Promise<ReleaseResult> {
  const { github, now } = options
  const claims = claimsFrom(await github.listComments(input.repo, input.pr))
  const mine = claims.filter((claim) => claim.holder === input.holder)
  for (const claim of mine) await github.deleteComment(input.repo, claim.commentId)
  const others = claims.filter((claim) => claim.holder !== input.holder && isLive(claim, now()))
  let labelRemoved = false
  if (others.length === 0) {
    await github.removeLabel(input.repo, input.pr, CLAIM_LABEL)
    labelRemoved = true
  }
  return { released: mine.length > 0, removed: mine.length, labelRemoved }
}

/**
 * Moves a live claim from `from` to `to` with no gap and never two holders:
 *
 * 1. `from` must be the live holder, else refuse (`not-held`, or `held` naming the holder).
 * 2. Post `to`'s marker. `from`'s marker is older, so `from` still holds the PR.
 * 3. Re-read: `from` must still hold it and `to`'s marker must be the next live one; else delete
 *    the new marker and refuse (`lost-race`).
 * 4. Delete `from`'s markers. `to`'s marker, already live, is now the earliest: `to` holds it.
 * 5. Re-read: `to` must hold it (`lost-race` otherwise, which only a clock jump can cause).
 *
 * At every instant exactly one of the two is the holder, because resolution picks the earliest
 * live marker. The caller acts as `from` (the guard lets it write its own markers); `to` learns
 * of the handover by message and confirms with check before acting.
 */
export async function handoverClaim(
  options: ClaimOptions,
  input: { repo: string; pr: number; from: string; to: string; toKind: ClaimKind; leaseMs: number }
): Promise<HandoverResult> {
  const { github, now } = options
  const { repo, pr, from, to } = input
  if (from === to) throw new Error('handover to the same holder: use renew')
  const before = claimsFrom(await github.listComments(repo, pr))
  const held = winner(before, now())
  if (!held) return { ok: false, reason: 'not-held' }
  if (held.holder !== from) return { ok: false, reason: 'held', heldBy: held }

  const marker: Marker = { holder: to, kind: input.toKind, leaseUntil: isoSeconds(now() + input.leaseMs) }
  const mine = await github.createComment(repo, pr, claimCommentBody(marker))

  const mid = claimsFrom(await github.listComments(repo, pr))
  const t = now()
  const live = mid.filter((claim) => isLive(claim, t))
  const firstOther = live.find((claim) => claim.holder !== from)
  if (live[0]?.holder !== from || !firstOther || firstOther.commentId !== mine.id) {
    await github.deleteComment(repo, mine.id)
    const heldBy = live.find((claim) => claim.commentId !== mine.id && claim.holder !== from) ?? live[0]
    return { ok: false, reason: 'lost-race', heldBy }
  }

  const fromMarkers = mid.filter((claim) => claim.holder === from)
  for (const claim of fromMarkers) await github.deleteComment(repo, claim.commentId)

  const after = claimsFrom(await github.listComments(repo, pr))
  const won = winner(after, now())
  if (!won || won.commentId !== mine.id) return { ok: false, reason: 'lost-race', heldBy: won ?? undefined }
  await github.addLabel(repo, pr, CLAIM_LABEL)
  return { ok: true, claim: won, removed: fromMarkers.length }
}
