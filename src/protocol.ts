// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// The same requests are what `orca plugin dev request . claim.take --data '{...}'` calls.
import type { CheckResult, ClaimKind, ReleaseResult, RenewResult, TakeResult } from './claim'
import type { PushApproval } from './policy'
import type { BotRow, NextStep, ProjectDraft, ProjectSettings, RepoProbe } from './project'
import type { Receiver } from './receivers'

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

export type ProjectList = {
  projects: ProjectSettings[]
  /** Where the bot CLIs and the hook read them on this machine (src/store-path.ts; the folder the
   *  settings guard protects), or null with `storeError` when that is ambiguous or not there yet. */
  storeDir: string | null
  storeError?: string
}

export type ProjectSaveResult =
  | { ok: true; project: ProjectSettings; notes: string[]; next: NextStep[] }
  /** Refused, and why: unknown repo, missing base branch, a merge method the repo forbids. */
  | { ok: false; reason: string }

/** A bot from `orca bot list`, with the repos its description says it serves. */
export type BotInfo = BotRow & { serves: string[] }

export type BotList = {
  bots: BotInfo[]
  /** Set when the bot list could not be read; setup then takes a typed bot name. */
  error?: string
}

/** The bots that accept PR handoffs (src/receivers.ts), and whether the CLIs can see the list. */
export type ReceiverList = {
  receivers: Receiver[]
  /** The mirror the CLIs read (`<store>/handoff-receivers.json`), or null with `mirrorError`
   *  when it could not be written: the CLIs then answer "unknown" and refuse every handover. */
  mirror: string | null
  mirrorError?: string
  /** Stored entries that were dropped as invalid. */
  problems: string[]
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
    /** Every set-up project, from the plugin's own storage. */
    'project.list': { output: ProjectList }
    /** One project's settings, or null when it is not set up. */
    'project.get': { input: { repo: string }; output: { project: ProjectSettings | null } }
    /** Reads GitHub for setup (read-only): the repo, the base branch (default: the repo's
     *  default), its protection and rulesets, allowed merge methods, whether Orca has the repo,
     *  and the bots that serve it. */
    'project.probe': { input: { repo: string; baseBranch?: string }; output: RepoProbe }
    /** Validates against GitHub and stores the project; an approving-review requirement forces
     *  the merge rule to `ask`. Refuses (ok: false) an unknown repo or missing base branch. */
    'project.save': { input: ProjectDraft; output: ProjectSaveResult }
    'project.remove': { input: { repo: string }; output: { removed: boolean } }
    /** The owner's one-shot approval for the next agent push to `repo` (any branch, or `branch`),
     *  valid for `minutes` (default 30, at most a day). Agents are refused this request. */
    'project.approvePush': {
      input: { repo: string; branch?: string | null; minutes?: number }
      output: { ok: true; approval: PushApproval; file: string; askBeforePush: boolean } | { ok: false; reason: string }
    }
    /** `orca bot list`, with which repos each bot serves. */
    'project.bots': { output: BotList }
    /** The bots the owner has switched on to accept PR handoffs. */
    'receivers.list': { output: ReceiverList }
    /** The owner switches one receiver on (keeping its `since` when it is already on) or off;
     *  the mirror is rewritten at once. */
    'receivers.set': { input: { bot: string; accepting: boolean }; output: ReceiverList }
  }
  interface PluginPanelEvents {
    /** Posted after a take, renew or release through this worker, and after a background refresh. */
    'claim.changed': { repo: string }
    /** Posted after a project is saved or removed. */
    'project.changed': { repo: string }
    /** Posted after the receivers list changed. */
    'receivers.changed': Record<string, never>
  }
}
