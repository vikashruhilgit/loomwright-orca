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
  // The owner switched pr-merge on (docs/HANDOFF.md "Receiver readiness"). Under check the worker
  // writes no mirror, so the panel also warns that the bots cannot see the list.
  'pr-merge accepts PR handoffs': {
    storage: {
      'handoff:acceptingReceivers': { receivers: [{ bot: 'pr-merge', since: '2026-12-01T10:00:00.000Z' }] }
    }
  },
  // Phone approval (docs/PHONE-APPROVAL.md): one owner device first seen after the cutoff, not
  // pinned, so the panel says no phone answer is applied and offers it to pin.
  'owner device seen, not trusted': {
    storage: {
      'phone:bootstrapDevices': { devices: [], cutoff: '2026-12-01T03:46:09.000Z', frozenAt: '2026-12-02T10:00:00.000Z' },
      'phone:seenDevices': { devices: { 'c0ffee00-2222-4333-8444-555555555555': 1796200000000 } }
    }
  },
  // Trusted devices (docs/PHONE-APPROVAL.md "Which devices are trusted"): both owner devices were
  // paired before the cutoff, so they are trusted with nothing pinned; the Mac was then untrusted.
  'devices paired before 1 Dec trusted': {
    storage: {
      'phone:seenDevices': { devices: { '4766fc77-d82c-4723-bb05-55f8812e3f2e': 1796095285032, 'b3d08790-0000-4000-8000-000000000000': 1796000000000 } },
      'phone:bootstrapDevices': { devices: ['4766fc77-d82c-4723-bb05-55f8812e3f2e', 'b3d08790-0000-4000-8000-000000000000'], cutoff: '2026-12-01T03:46:09.000Z', frozenAt: '2026-12-02T10:00:00.000Z' },
      'phone:untrustedDevices': { devices: [{ device: 'b3d08790-0000-4000-8000-000000000000', untrustedAt: '2026-12-02T10:05:00.000Z' }] }
    }
  },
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
