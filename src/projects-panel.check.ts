// `orca plugin check` renders the Projects panel with the real worker on a fresh mock host. The
// worker reads projects from the mock storage; GitHub is read only on "Read repo", which check
// never presses. The bot list is `orca bot list` (read-only); where no Orca CLI is reachable (CI)
// the panel shows that it could not be read. src/projects-panel.test.tsx covers the flow.
import { defineCheck } from 'orca/testing'

const PROTECTION = {
  classic: 'protected',
  approvingReviews: 1,
  requiredChecks: ['ci'],
  conversationResolution: false,
  rulesetMergeMethods: null,
  read: ['Branch protection: 1 approving review(s) required, required checks: ci']
}

export default defineCheck({
  'no project set up': {},
  'one project set up': {
    storage: {
      'project:vikashruhilgit/loomwright': {
        repo: 'vikashruhilgit/loomwright',
        baseBranch: 'main',
        mergeRule: 'auto-when-green',
        effectiveRule: 'ask',
        forcedBy: 'branch protection requires 1 approving review(s), so the owner approves each PR and the merge bot merges after',
        mergeMethod: 'squash',
        deleteBranch: true,
        requiredChecks: 'all',
        loomwright: true,
        devBot: 'lw-dev',
        askVia: 'orca-item',
        protection: PROTECTION,
        savedAt: '2026-11-28T12:00:00.000Z'
      }
    }
  }
})
