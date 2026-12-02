// The Runs panel <-> worker contract (kept apart from src/protocol.ts; interfaces merge).
import type { InboxDoc, LaneStatusDoc, LoomwrightInstall, ResourcesDoc, RunListEntry, StatusLineDoc } from './loomwright'

/** One parallel /automate run of a project, as Loomwright reports it. */
export type RunReport = {
  /** Its `lane-status --list --json` entry; null when this Loomwright has no `--list` and the run is
   *  the one plain `lane-status --json` picks (the checkout's newest lane table). */
  entry: RunListEntry | null
  /** `lane-status [<run_file>] --json`; null when it could not be run or read, with `laneError`. */
  lanes: LaneStatusDoc | null
  laneError?: string
  /** `--inbox --json` / `--resources --json`; null when this Loomwright has no such JSON form (the
   *  panel then reads `lanes[].questions` / `machine{}`) or the call failed (`extrasError`). */
  inbox: InboxDoc | null
  resources: ResourcesDoc | null
  extrasError?: string
}

/** One Loomwright project on this machine: its checkout, and what Loomwright says about it. */
export type ProjectRuns = {
  /** `owner/name` from the checkout's origin, or null when it has none. */
  repo: string | null
  /** The Orca project's checkout (the primary); null for a `loomwright` project Orca has no checkout of. */
  path: string | null
  /** Why it is listed: a `.supervisor/` folder in the checkout, the project setting, or both. */
  source: 'supervisor-dir' | 'setting' | 'both'
  /** How the runs were found: `list` = `lane-status --list --json` (running and paused runs only);
   *  `newest` = an older Loomwright's plain `lane-status --json` (its newest lane table, finished or
   *  not); null when nothing was run (no checkout) or `--list` failed (`listError`). */
  discovery: 'list' | 'newest' | null
  /** Newest `run_started_at` first, null last. */
  runs: RunReport[]
  listError?: string
  /** `status-line.sh --json --root <path>`; null when this Loomwright has none (then `statusLine`). */
  statusJson: StatusLineDoc | null
  /** An older Loomwright's plain `status-line.sh --root <path>`, verbatim. */
  statusLine: string | null
  statusError?: string
  /** The calls this Loomwright has no JSON form of, each answered by the call made before it. */
  fallbacks: string[]
}

export type RunsStatus = {
  /** null: Loomwright is not installed here (`reason` says where it was looked for). */
  loomwright: LoomwrightInstall | null
  reason?: string
  projects: ProjectRuns[]
  /** `Loomwright <version>: update for full run status` when any call fell back; else null. */
  upgradeNotice: string | null
  refreshedAt: number
  /** Seconds between the panel's refreshes while it is visible (setting `statusRefreshSeconds`). */
  refreshSeconds: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Read-only: Loomwright's run status for every Loomwright project on this machine. Answers
     *  from a cache younger than 10 s unless `force`. Never starts or stops a run. */
    'runs.status': { input: { force?: boolean } | undefined; output: RunsStatus }
  }
}
