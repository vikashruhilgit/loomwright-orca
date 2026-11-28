// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// The same requests are what `orca plugin dev request . claim.take --data '{...}'` calls.
import type { CheckResult, ClaimKind, ReleaseResult, RenewResult, TakeResult } from './claim'

export type ClaimTarget = {
  /** `owner/repo`. */
  repo: string
  pr: number
  /** Defaults to this Orca's holder id (setting `holderId`, else `orca-bot@<hostname>`). */
  holder?: string
}

/** One claimed PR in a repo, as the panel lists it. */
export type ClaimRow = {
  pr: number
  title: string
  branch: string
  url: string
  holder: string
  kind: ClaimKind
  leaseUntil: string
  live: boolean
  mine: boolean
}

export type ClaimList = {
  repo: string
  holder: string
  rows: ClaimRow[]
  refreshedAt: number
  /** Set when GitHub could not be read; `rows` is then empty. */
  error?: string
}

export type ClaimContext = {
  /** The focused workspace's GitHub repo, or null when none is focused or it has no GitHub origin. */
  repo: string | null
  branch: string | null
  holder: string
  /** Whether the agent.tool.before / terminal.send guard has a fresh claim index to decide from. */
  guard: { repos: string[]; claims: number; refreshedAt: number | null }
}

declare module 'orca' {
  interface PluginRequests {
    /** Takes the claim, or refuses naming the live holder; taking your own claim renews it. */
    'claim.take': {
      input: ClaimTarget & { kind?: ClaimKind; leaseMinutes?: number }
      output: TakeResult
    }
    /** Extends a live claim you hold; an expired one must be taken again. */
    'claim.renew': { input: ClaimTarget & { leaseMinutes?: number }; output: RenewResult }
    /** Deletes your marker comments; removes the label when no other live claim is left. */
    'claim.release': { input: ClaimTarget; output: ReleaseResult }
    /** The live holder, or free (with any expired markers). */
    'claim.check': { input: { repo: string; pr: number }; output: CheckResult }
    /** Claims on the open PRs labelled `loomwright:claimed` in a repo (default: the focused one). */
    'claim.list': { input: { repo?: string }; output: ClaimList }
    /** The focused workspace's repo and this Orca's holder id. */
    'claim.context': { output: ClaimContext }
  }
  interface PluginPanelEvents {
    /** Posted after a take, renew or release through this worker, and after a background refresh. */
    'claim.changed': { repo: string }
  }
}
