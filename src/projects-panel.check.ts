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
  // Phone approval (docs/PHONE-APPROVAL.md): two owner devices seen in item history, none pinned,
  // so the panel says no phone answer is applied and offers each device to pin.
  'owner devices seen, none pinned': {
    storage: {
      'phone:seenDevices': {
        devices: { 'b3d08790-0000-4000-8000-000000000000': 1796000000000, '4766fc77-d82c-4723-bb05-55f8812e3f2e': 1796095285032 }
      }
    }
  },
  // Bootstrap pin (docs/PHONE-APPROVAL.md "First device from the phone"): the phone pinned itself
  // by answering a pin request; the path is closed and the panel says so.
  'first device pinned by phone': {
    storage: {
      'phone:seenDevices': { devices: { '4766fc77-d82c-4723-bb05-55f8812e3f2e': 1796095285032 } },
      'phone:bootstrapDevices': { devices: ['4766fc77-d82c-4723-bb05-55f8812e3f2e', 'b3d08790-0000-4000-8000-000000000000'], cutoff: '2026-12-01T03:46:09.000Z', frozenAt: '2026-12-02T10:00:00.000Z' },
      'phone:pinnedDevices': { devices: [{ device: '4766fc77-d82c-4723-bb05-55f8812e3f2e', pinnedAt: '2026-12-02T10:05:00.000Z', by: 'phone' }] },
      'phone:bootstrapPin': { closed: true, reason: 'pinned by phone', device: '4766fc77-d82c-4723-bb05-55f8812e3f2e', code: 'abcdef012345', item: 70, question: 'e20', answer: 'e21', at: '2026-12-02T10:05:00.000Z' }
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
