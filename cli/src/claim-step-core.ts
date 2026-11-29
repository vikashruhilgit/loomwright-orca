// The claim operations for bots, over any GitHubClient (claim-step.ts wires gh). Adds what the
// handoff needs on top of src/claim.ts: the 120-minute lease cap, removing the
// `loomwright:parked` label when a take succeeds, and `unpark` for a holder that got the claim
// by handover (docs/CLAIM.md).
import {
  checkClaim,
  handoverClaim,
  isValidHolder,
  MAX_LEASE_MINUTES,
  PARKED_LABEL,
  releaseClaim,
  renewClaim,
  takeClaim,
  type ClaimOptions
} from '../../src/claim'
import type { LogOutcome, LogWriter } from './log-writer'

export const CLAIM_OPS = ['check', 'take', 'renew', 'release', 'handover', 'unpark'] as const
export type ClaimOp = (typeof CLAIM_OPS)[number]
export type ClaimArgs = {
  op: ClaimOp
  repo: string
  pr: number
  holder: string | null
  to: string | null
  leaseMinutes: number
  /** `--store <storage.json>`: the handoff log goes beside this file instead (tests). */
  store: string | null
}

export const DEFAULT_LEASE_MINUTES = 30

export function parseClaimArgs(argv: readonly string[], env: Record<string, string | undefined>): ClaimArgs {
  const [op, ...rest] = argv
  if (!(CLAIM_OPS as readonly string[]).includes(op)) throw new Error(`first argument must be one of ${CLAIM_OPS.join(', ')}`)
  const out: ClaimArgs = { op: op as ClaimOp, repo: '', pr: 0, holder: null, to: null, leaseMinutes: DEFAULT_LEASE_MINUTES, store: null }
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null]
    const value = () => {
      if (inline !== null) return inline
      const next = rest[++i]
      if (next === undefined) throw new Error(`${flag} needs a value`)
      return next
    }
    if (flag === '--repo') out.repo = value()
    else if (flag === '--pr') out.pr = Number(value().replace(/^#/, ''))
    else if (flag === '--holder') out.holder = value()
    else if (flag === '--to') out.to = value()
    else if (flag === '--lease-minutes') out.leaseMinutes = Number(value())
    else if (flag === '--store') out.store = value()
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(out.repo)) throw new Error('--repo owner/name is required')
  if (!Number.isInteger(out.pr) || out.pr <= 0) throw new Error('--pr <number> is required')
  out.holder = (out.holder ?? env.LOOMWRIGHT_CLAIM_HOLDER ?? '').trim() || null
  if (out.op !== 'check') {
    if (!out.holder || !isValidHolder(out.holder)) throw new Error('a holder is needed: --holder or LOOMWRIGHT_CLAIM_HOLDER (letters, digits, . _ : @ / + -)')
  }
  if (out.op === 'handover' && (!out.to || !isValidHolder(out.to))) throw new Error('handover needs --to <holder>')
  if (!Number.isInteger(out.leaseMinutes) || out.leaseMinutes < 1 || out.leaseMinutes > MAX_LEASE_MINUTES) {
    throw new Error(`--lease-minutes must be 1-${MAX_LEASE_MINUTES} (the soft lease cap)`)
  }
  return out
}

export async function claimStep(
  args: ClaimArgs,
  options: ClaimOptions & { log?: LogWriter }
): Promise<{ ok: boolean; [key: string]: unknown }> {
  const { repo, pr } = args
  const pickup = (via: 'take' | 'unpark'): { log?: LogOutcome } =>
    options.log ? { log: options.log({ v: 1, at: new Date(options.now()).toISOString(), event: 'parked-pickup', repo, pr, holder, via }) } : {}
  const leaseMs = args.leaseMinutes * 60_000
  const holder = args.holder ?? ''
  switch (args.op) {
    case 'check': {
      const result = await checkClaim(options, repo, pr)
      return { ok: true, ...result }
    }
    case 'take': {
      const result = await takeClaim(options, { repo, pr, holder, kind: 'orca-bot', leaseMs })
      if (!result.ok) return { ...result }
      // Whoever takes a parked PR ends the park (docs/CLAIM.md): pr-merge picking it up, or
      // Loomwright taking it back.
      // `wasParked`: the label was on the PR and this take removed it; only then is it a pickup.
      let unparked = false
      let wasParked = false
      try {
        wasParked = await options.github.removeLabel(repo, pr, PARKED_LABEL)
        unparked = true
      } catch {
        unparked = false
      }
      return { ...result, unparked, wasParked, ...(wasParked ? pickup('take') : {}) }
    }
    case 'renew':
      return { ...(await renewClaim(options, { repo, pr, holder, leaseMs })) }
    case 'release':
      return { ok: true, ...(await releaseClaim(options, { repo, pr, holder })) }
    case 'unpark': {
      // Loomwright hands a parked PR over to pr-merge, then labels it (docs/HANDOFF.md §5): the
      // holder ends the park. Only the live holder may, so a label is never removed from a PR
      // that someone else is about to pick up.
      const claim = await checkClaim(options, repo, pr)
      if (claim.status !== 'held') return { ok: false, reason: 'not-held' }
      if (claim.claim.holder !== holder) return { ok: false, reason: 'held', heldBy: claim.claim }
      await options.github.removeLabel(repo, pr, PARKED_LABEL)
      return { ok: true, unparked: true, claim: claim.claim, ...pickup('unpark') }
    }
    case 'handover':
      return { ...(await handoverClaim(options, { repo, pr, from: holder, to: args.to!, toKind: 'orca-bot', leaseMs })) }
  }
}
