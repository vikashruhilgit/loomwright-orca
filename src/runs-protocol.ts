// The Runs panel <-> worker contract (kept apart from src/protocol.ts; interfaces merge).
import type { LaneStatusDoc, LoomwrightInstall } from './loomwright'

/** One Loomwright project on this machine: its checkout, and what Loomwright says about it. */
export type ProjectRuns = {
  /** `owner/name` from the checkout's origin, or null when it has none. */
  repo: string | null
  /** The Orca project's checkout (the primary); null for a `loomwright` project Orca has no checkout of. */
  path: string | null
  /** Why it is listed: a `.supervisor/` folder in the checkout, the project setting, or both. */
  source: 'supervisor-dir' | 'setting' | 'both'
  /** `lane-status --json` run in the checkout (Loomwright picks its newest lane table); null when
   *  it could not be run or read, with `laneError`. */
  lanes: LaneStatusDoc | null
  laneError?: string
  /** `status-line.sh --root <path>`, verbatim. */
  statusLine: string | null
  statusError?: string
}

export type RunsStatus = {
  /** null: Loomwright is not installed here (`reason` says where it was looked for). */
  loomwright: LoomwrightInstall | null
  reason?: string
  projects: ProjectRuns[]
  refreshedAt: number
  /** Seconds between the panel's refreshes while it is visible (setting `statusRefreshSeconds`). */
  refreshSeconds: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Read-only: Loomwright's lane-status and status line for every Loomwright project on this
     *  machine. Answers from a cache younger than 10 s unless `force`. Never starts or stops a run. */
    'runs.status': { input: { force?: boolean } | undefined; output: RunsStatus }
  }
}
