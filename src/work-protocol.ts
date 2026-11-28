// The Work panel <-> worker contract (kept apart from src/protocol.ts; interfaces merge).
import type { ProjectWork, WorkWarning } from './work'

export type WorkStatus = {
  /** One per project set up in the Projects panel. */
  projects: ProjectWork[]
  /** Every project's warnings, most urgent first. */
  warnings: WorkWarning[]
  /** Set when `orca bot list` could not be read: bot presence is then unknown. */
  botsError?: string
  /** The handoff log the dev bot's CLIs append to (src/handoff-log.ts). */
  log: { file: string; entries: number; skipped: number; missing: boolean; error?: string }
  refreshedAt: number
  /** Seconds between the panel's refreshes while it is visible (at least 60). */
  refreshSeconds: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Read-only: per set-up project, its bots, open PRs with their claims, and the handoff log's
     *  round and last reply per PR, with warnings. Answers from a cache younger than 30 s unless
     *  `force`. Writes nothing. */
    'work.status': { input: { force?: boolean } | undefined; output: WorkStatus }
  }
}
