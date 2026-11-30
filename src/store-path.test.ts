import { assert, test } from 'orca/testing'
import { installedKeys, isOurKey, resolveStore, type StoreInputs } from './store-path'
import { touchesSettingsStore } from './settings-guard'

const DATA = '/u/orca/plugins-data'
const LOCK = '/u/orca/plugins/plugins.lock.json'
const INSTALLED = 'vikashruhilgit.loomwright-orca'
const LOCAL = 'local.loomwright-orca'

function lockOf(...keys: string[]): string {
  const plugins: Record<string, unknown> = {
    'stablyai.orca-vscode-default-themes': { pluginKey: 'stablyai.orca-vscode-default-themes', source: { kind: 'bundled' } }
  }
  for (const key of keys) plugins[key] = { pluginKey: key, version: '0.6.0', source: { kind: 'git', url: 'https://github.com/vikashruhilgit/loomwright-orca' } }
  return JSON.stringify({ version: 1, plugins })
}

/** `stored`: the folders holding storage.json. */
function inputs(over: Partial<StoreInputs> & { stored?: string[] } = {}): StoreInputs {
  const stored = new Set((over.stored ?? []).map((k) => `${DATA}/${k}`))
  return {
    dataDir: DATA,
    lockPath: LOCK,
    envStore: null,
    lockText: null,
    entries: over.stored ?? [],
    hasStorage: (dir) => stored.has(dir),
    ...over
  }
}

// The resolution table (docs/PROJECTS.md, "Which folder").
test('installed only: the install from the lock file, even before Orca has made its folder', () => {
  const r = resolveStore(inputs({ lockText: lockOf(INSTALLED) }))
  assert.deepEqual(r, { ok: true, how: 'installed', dir: `${DATA}/${INSTALLED}`, file: `${DATA}/${INSTALLED}/storage.json`, pluginKey: INSTALLED })
  const made = resolveStore(inputs({ lockText: lockOf(INSTALLED), stored: [INSTALLED] }))
  assert.equal(made.ok && made.dir, `${DATA}/${INSTALLED}`)
})

test('local only (a dev load, nothing installed): the single folder holding storage.json', () => {
  const r = resolveStore(inputs({ stored: [LOCAL] }))
  assert.deepEqual(r, { ok: true, how: 'single', dir: `${DATA}/${LOCAL}`, file: `${DATA}/${LOCAL}/storage.json`, pluginKey: LOCAL })
  // A lock file that lists only other plugins counts as no install.
  assert.equal(resolveStore(inputs({ lockText: lockOf(), stored: [LOCAL] })).ok && 'single', 'single')
})

test('both: the installed store wins over a stale local. one, with or without its own storage.json', () => {
  for (const stored of [[LOCAL], [LOCAL, INSTALLED]]) {
    const r = resolveStore(inputs({ lockText: lockOf(INSTALLED), stored }))
    assert.equal(r.ok && r.how, 'installed')
    assert.equal(r.ok && r.dir, `${DATA}/${INSTALLED}`)
  }
  // An install from a folder is keyed local. in the lock; a non-local install still wins over it.
  const r = resolveStore(inputs({ lockText: lockOf(LOCAL, INSTALLED), stored: [LOCAL] }))
  assert.equal(r.ok && r.dir, `${DATA}/${INSTALLED}`)
  const folderInstall = resolveStore(inputs({ lockText: lockOf(LOCAL), stored: [LOCAL] }))
  assert.equal(folderInstall.ok && folderInstall.how, 'installed')
})

test('neither: no store, with a message naming where it looked', () => {
  for (const r of [resolveStore(inputs()), resolveStore(inputs({ entries: [LOCAL] }))]) {
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.how, 'none')
    assert.match(!r.ok ? r.message : '', /no loomwright-orca store on this machine: no install in \/u\/orca\/plugins\/plugins\.lock\.json/)
  }
})

test('env override: LOOMWRIGHT_GUARD_STORE beats an install and a local store', () => {
  const r = resolveStore(inputs({ envStore: '/tmp/t/storage.json', lockText: lockOf(INSTALLED), stored: [LOCAL] }))
  assert.deepEqual(r, { ok: true, how: 'env', dir: '/tmp/t', file: '/tmp/t/storage.json', pluginKey: null })
  assert.equal(resolveStore(inputs({ envStore: '  ', stored: [LOCAL] })).ok && 'single', 'single') // blank: unset
  const win = resolveStore(inputs({ dataDir: 'C:\\o\\plugins-data', envStore: 'C:\\t\\storage.json' }))
  assert.equal(win.ok && win.dir, 'C:\\t')
})

test('ambiguous: two installs, two stores and no install, or an unreadable lock file; never a guess', () => {
  const two = resolveStore(inputs({ lockText: lockOf(INSTALLED, 'someone.loomwright-orca'), stored: [LOCAL] }))
  assert.equal(!two.ok && two.how, 'ambiguous')
  assert.match(!two.ok ? two.message : '', /someone\.loomwright-orca and vikashruhilgit\.loomwright-orca.*Not guessing/)

  const stores = resolveStore(inputs({ stored: [LOCAL, 'someone.loomwright-orca'] }))
  assert.equal(!stores.ok && stores.how, 'ambiguous')
  assert.match(!stores.ok ? stores.message : '', /each hold storage\.json and no install/)

  for (const lockText of ['{', '{"plugins": []}', 'null']) {
    const bad = resolveStore(inputs({ lockText, stored: [LOCAL] }))
    assert.equal(!bad.ok && bad.how, 'ambiguous')
    assert.match(!bad.ok ? bad.message : '', /install record .* is unreadable/)
  }
})

test('only [<source>.]loomwright-orca keys count, and bundled entries are not installs', () => {
  assert.ok(isOurKey('loomwright-orca') && isOurKey(LOCAL) && isOurKey(INSTALLED))
  for (const key of ['loomwright-orca2', 'x.loomwright-orca.bak', 'a.b.loomwright-orca', 'loomwright-orca-x', '.loomwright-orca']) assert.equal(isOurKey(key), false, key)
  const lock = JSON.stringify({ plugins: { [INSTALLED]: { source: { kind: 'bundled' } }, 'x.other': { source: { kind: 'git' } } } })
  assert.deepEqual(installedKeys(lock), [])
  const r = resolveStore(inputs({ entries: ['loomwright-orca2', 'other'], stored: [] }))
  assert.equal(!r.ok && r.how, 'none')
})

test('the settings guard protects every folder the resolver can pick', () => {
  for (const key of [INSTALLED, LOCAL, 'loomwright-orca', 'someone.loomwright-orca']) {
    assert.ok(touchesSettingsStore(`${DATA}/${key}/storage.json`), key)
  }
})
