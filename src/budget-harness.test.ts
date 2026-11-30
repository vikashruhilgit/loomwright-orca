// `orca plugin check` mounts the plugin's REAL activate() (src/worker.ts) on a mock host in the
// author's own Node process, with ORCA_PLUGIN_CHECK_PANELS set. On 2026-11-30 that wrote the budget's
// mirror and cache into the machine's installed plugin store and ran a real probe. This test mounts
// the real worker the same way, with HOME pointed at a temp Orca data folder holding an installed
// store, and asserts the budget never resolves it: nothing is written there, and no probe runs.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { pluginsDataDir } from './settings-guard'
import type { BudgetStatus } from './budget-protocol'
import * as worker from './worker'

declare const process: { env: Record<string, string | undefined> }

test('orca plugin check never resolves a real store: the real worker under the harness writes nothing to an installed store and probes nothing', async () => {
  const home = mkdtempSync(`${tmpdir()}/budget-harness-home-`)
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH, ORCA_PLUGIN_CHECK_PANELS: process.env.ORCA_PLUGIN_CHECK_PANELS, LOOMWRIGHT_GUARD_STORE: process.env.LOOMWRIGHT_GUARD_STORE }
  const data = pluginsDataDir(platform(), home, `${home}/AppData/Roaming`)
  const installed = `${data}/vikashruhilgit.loomwright-orca`
  const orcaRoot = data.replace(/[\\/]plugins-data$/, '')
  try {
    // A machine with the plugin installed: the lock file names it, and its store folder exists.
    mkdirSync(installed, { recursive: true })
    mkdirSync(`${orcaRoot}/plugins`, { recursive: true })
    writeFileSync(`${orcaRoot}/plugins/plugins.lock.json`, JSON.stringify({ plugins: { 'vikashruhilgit.loomwright-orca': { source: { kind: 'git' } } } }))
    writeFileSync(`${installed}/storage.json`, '{}')
    process.env.HOME = home
    process.env.PATH = '/nonexistent' // even a probe that slipped through could not find claude here
    process.env.ORCA_PLUGIN_CHECK_PANELS = JSON.stringify({ panels: [] })
    delete process.env.LOOMWRIGHT_GUARD_STORE
    const w = await mountWorker(worker, { host: mockHost({}) })
    let written: string[] = []
    let status: BudgetStatus | null = null
    try {
      await new Promise((resolve) => setTimeout(resolve, 50))
      status = await w.request('budget.status')
      written = readdirSync(installed)
    } finally {
      // Stop its timers whatever happened, so a regression fails here instead of hanging.
      await w.deactivate()
    }
    assert.deepEqual(written, ['storage.json'])
    assert.equal(status?.decision.verdict, 'allow-stale')
    assert.match(status?.storeError ?? '', /mock host/)
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true })
  }
})
