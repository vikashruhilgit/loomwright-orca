// Live, read-only: the Work view of vikashruhilgit/studio-sandbox through the real reads (gh REST
// pulls list and comments, `orca bot list`, this machine's handoff log), rendered by the real panel.
// Skipped unless LOOMWRIGHT_LIVE_WORK=1; the repo is pinned to the sandbox. It writes nothing: no
// project is saved (the sandbox's dev bot is passed in as if set up), no claim is touched.
//
//   LOOMWRIGHT_LIVE_WORK=1 [LOOMWRIGHT_LIVE_DEV_BOT=<holder>] [LOOMWRIGHT_LIVE_STORE=<storage.json>] orca plugin test .
//
// LOOMWRIGHT_LIVE_STORE reads the handoff log beside that file instead of this machine's store
// (the log merge-step / claim-step write with `--store` it), so a live check can use a temp store.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { assert, mockHost, mount, test } from 'orca/testing'
import { claimsFrom, type Claim } from '../src/claim'
import { ghClient, ghRunner } from '../src/gh'
import { HANDOFF_LOG_FILE, parseLog } from '../src/handoff-log'
import { listBots, orcaCli } from '../src/orca-cli'
import { pluginsDataDir, settingsStoreDir } from '../src/settings-guard'
import { buildProjectWork, claimCandidates, listOpenPulls, sortWarnings } from '../src/work'
import * as panel from '../src/work-panel'
import type { WorkStatus } from '../src/work-protocol'

declare const process: { env: Record<string, string | undefined> }

const REPO = 'vikashruhilgit/studio-sandbox'
const live = process.env.LOOMWRIGHT_LIVE_WORK === '1' && !process.env.CI

test(`live Work view of ${REPO} (read-only)`, async () => {
  if (!live) {
    console.log('skipped: set LOOMWRIGHT_LIVE_WORK=1 to read', REPO)
    return
  }
  const run = ghRunner()
  const github = ghClient(run)
  const pulls = await listOpenPulls(run, REPO)
  const dataDir = pluginsDataDir(platform(), homedir(), process.env.APPDATA)
  const dir = settingsStoreDir(dataDir, existsSync(dataDir) ? readdirSync(dataDir) : [], (d) => existsSync(`${d}/storage.json`))
  const override = process.env.LOOMWRIGHT_LIVE_STORE
  const file = override ? `${override.slice(0, override.lastIndexOf('/'))}/${HANDOFF_LOG_FILE}` : `${dir}/${HANDOFF_LOG_FILE}`
  const text = existsSync(file) ? readFileSync(file, 'utf8') : null
  const log = parseLog(text ?? '')
  const logged = new Set(log.entries.filter((e) => e.repo.toLowerCase() === REPO).map((e) => e.pr))
  const claims = new Map<number, Claim[] | { error: string }>()
  for (const pr of claimCandidates(pulls, (n) => logged.has(n))) claims.set(pr, claimsFrom(await github.listComments(REPO, pr)))
  let bots = null
  let botsError: string | undefined
  try {
    bots = await listBots(orcaCli())
  } catch (error) {
    botsError = (error as Error).message
  }
  const now = Date.now()
  const w = buildProjectWork({ repo: REPO, devBot: process.env.LOOMWRIGHT_LIVE_DEV_BOT ?? null, bots, pulls, claims, log: log.entries, now })
  const status: WorkStatus = {
    projects: [w],
    warnings: sortWarnings(w.warnings),
    ...(botsError ? { botsError } : {}),
    log: { file, entries: log.entries.length, skipped: log.skipped, missing: text === null },
    refreshedAt: now,
    refreshSeconds: 60
  }
  const view = await mount(panel, { host: mockHost({ requests: { 'work.status': status } }) })
  console.log(`[live] open PRs ${pulls.map((p) => `#${p.number}[${p.labels.join(',')}]`).join(' ') || '(none)'}; bots ${bots ? bots.map((b) => b.name).join(', ') || '(none)' : botsError}`)
  for (const line of view.summary()) console.log(`[live] ${line}`)
  for (const t of view.findAll({ type: 'Text' })) console.log(`[live]   ${JSON.stringify(t.text)}`)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
