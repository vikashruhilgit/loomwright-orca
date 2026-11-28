// The Runs panel over a stand-in worker answering with REAL lane-status --json captures.
import { assert, mockHost, mount, test } from 'orca/testing'
import { LOOMWRIGHT_GOLDEN_LIVE, STUDIO_2026_11_01 } from './fixtures/lane-status'
import type { LaneStatusDoc } from './loomwright'
import * as panel from './runs-panel'
import type { RunsStatus } from './runs-protocol'

const LW = { dir: '/h/.claude/plugins/cache/atelier/loomwright/18.1.2', version: '18.1.2' }
const AT = Date.parse('2026-11-28T12:00:00Z')

function status(projects: RunsStatus['projects']): RunsStatus {
  return { loomwright: LW, projects, refreshedAt: AT, refreshSeconds: 60 }
}

test('warnings first, then each project: the live run with lanes, steps and PR links', async () => {
  let forced = 0
  const live = LOOMWRIGHT_GOLDEN_LIVE as unknown as LaneStatusDoc
  const h = mockHost({
    requests: {
      'runs.status': (input) => {
        if (input?.force) forced++
        return status([
          {
            repo: 'vikashruhilgit/loomwright-studio',
            path: '/w/loomwright-studio',
            source: 'supervisor-dir',
            lanes: STUDIO_2026_11_01 as unknown as LaneStatusDoc,
            statusLine: 'Loomwright · LOOP · completed_with_escalation · feature/x · 2d ago · ⚠ drain died'
          },
          { repo: 'o/r', path: '/work/primary', source: 'both', lanes: live, statusLine: 'Loomwright · no run state' }
        ])
      }
    }
  })
  const view = await mount(panel, { host: h })
  // Warnings come first: the first thing after the heading, before any project card.
  assert.deepEqual(view.summary().slice(0, 2), ['Heading "Loomwright runs"', 'Callout danger "3 need attention"'])
  const tree = JSON.stringify(view.tree())
  assert.ok(tree.indexOf('need attention') < tree.indexOf('automate-2026-11-01-171537'))
  assert.ok(view.find({ type: 'Callout', text: /vikashruhilgit\/loomwright-studio: Supervisor: drain died/ }))
  assert.ok(view.find({ type: 'Callout', text: /o\/r: L2 needs you: 2 question\(s\) — Which mode\?/ }))
  assert.ok(view.find({ type: 'Callout', text: /o\/r: Memory pressure: new lane launches are held/ }))

  // The finished studio run: waves with PR links, lanes folded away.
  assert.ok(view.find({ text: 'automate-2026-11-01-171537' }))
  assert.ok(view.find({ text: 'started 2026-11-01T17:15:37Z' }))
  assert.ok(view.find({ type: 'Link', text: '#208' }))
  assert.ok(view.find({ type: 'Link', text: '#212' }))
  assert.ok(view.find({ type: 'Collapsible', text: /8 lane\(s\), all finished/ }))

  // The live run: active, each lane's state, PR and steps.
  assert.ok(view.find({ type: 'Badge', text: 'active' }))
  assert.ok(view.find({ text: 'Pick ✓ · [Build running] · Merge' }))
  assert.ok(view.find({ type: 'Badge', text: 'awaiting_input' }))
  assert.ok(view.find({ text: 'Wave 2 not built yet: L2, L3' }))
  assert.ok(view.find({ text: /^Machine: load 3\.91 \/ 12 cpus/ }))
  assert.ok(view.find({ text: /Loomwright 18\.1\.2 · read-only/ }))

  // Nothing in the panel starts, stops or edits a run: the one button is Refresh.
  assert.deepEqual(view.findAll({ type: 'Button' }).length, 1)
  await view.press({ text: 'Refresh' })
  assert.equal(forced, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('Loomwright not installed', async () => {
  const h = mockHost({
    requests: {
      'runs.status': { loomwright: null, reason: 'Loomwright is not installed: no /h/x/<version>/scripts/automate-lanes.sh.', projects: [], refreshedAt: AT, refreshSeconds: 60 }
    }
  })
  const view = await mount(panel, { host: h })
  assert.ok(view.find({ type: 'Callout', text: /Loomwright is not installed: no \/h\/x/ }))
  assert.equal(view.find({ text: /No Loomwright project here/ }), null)
  await view.unmount()
})

test('no Loomwright project, and a worker error', async () => {
  const empty = await mount(panel, { host: mockHost({ requests: { 'runs.status': status([]) } }) })
  assert.ok(empty.find({ text: /No Loomwright project here/ }))
  await empty.unmount()
  const broken = await mount(panel, {
    host: mockHost({
      requests: {
        'runs.status': () => {
          throw new Error('lane-status timed out')
        }
      }
    })
  })
  assert.ok(broken.find({ type: 'Callout', text: /Could not read Loomwright status: .*lane-status timed out/ }))
  await broken.unmount()
})
