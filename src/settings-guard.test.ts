// Agents may read the plugin's settings store but not change it, on every tool and path spelling.
import { assert, test } from 'orca/testing'
import { isReadOnlyLine, pluginsDataDir, settingsStoreDir, settingsWriteDenial, touchesSettingsStore } from './settings-guard'

const MAC = '/Users/me/Library/Application Support/orca/plugins-data/local.loomwright-orca'

test('the store folder, per platform and key', () => {
  assert.equal(pluginsDataDir('darwin', '/Users/me'), '/Users/me/Library/Application Support/orca/plugins-data')
  assert.equal(pluginsDataDir('linux', '/home/me'), '/home/me/.config/orca/plugins-data')
  assert.equal(pluginsDataDir('win32', 'C:\\Users\\me', 'C:\\Users\\me\\AppData\\Roaming'), 'C:\\Users\\me\\AppData\\Roaming\\orca\\plugins-data')
  const data = '/d/plugins-data'
  assert.equal(settingsStoreDir(data, [], () => false), '/d/plugins-data/loomwright-orca')
  assert.equal(settingsStoreDir(data, ['other', 'local.loomwright-orca'], () => false), '/d/plugins-data/local.loomwright-orca')
  assert.equal(
    settingsStoreDir(data, ['catalog.loomwright-orca', 'local.loomwright-orca'], (dir) => dir.endsWith('/local.loomwright-orca')),
    '/d/plugins-data/local.loomwright-orca'
  )
})

test('matches the store however the path is spelled', () => {
  for (const text of [
    `${MAC}/storage.json`,
    '~/Library/Application\\ Support/orca/plugins-data/loomwright-orca/settings.json',
    '"$HOME/Library/Application Support/orca/plugins-data//local.loomwright-orca"',
    'C:\\Users\\me\\AppData\\Roaming\\orca\\plugins-data\\loomwright-orca\\storage.json',
    '/home/me/.config/orca/PLUGINS-DATA/Loomwright-Orca'
  ]) {
    assert.ok(touchesSettingsStore(text), text)
  }
  for (const text of ['plugins-data/loomwright-orca2', 'plugins-data/other', 'src/loomwright-orca/storage.json']) {
    assert.equal(touchesSettingsStore(text), false, text)
  }
})

test('read-only lines are only readers with nothing redirected or substituted', () => {
  for (const line of ['cat a | jq .', 'ls -la x && stat x', 'grep ask x 2>/dev/null', 'head -5 x 2>&1 | wc -l', 'X=1 tail x']) {
    assert.ok(isReadOnlyLine(line), line)
  }
  for (const line of ['cat a > b', 'cat a >> b', 'tee b', 'sed -i s/a/b/ x', 'python3 -c "open(1)"', 'cat $(rm x)', 'cat `rm x`', 'cp a b', 'jq . a > a']) {
    assert.equal(isReadOnlyLine(line), false, line)
  }
})

test('settingsWriteDenial: file tools and shell writes on the store are refused, reads are not', () => {
  const store = `${MAC}/storage.json`
  for (const [tool, input] of [
    ['Write', { file_path: store, content: '{}' }],
    ['Edit', { file_path: store, old_string: 'a', new_string: 'b' }],
    ['MultiEdit', { file_path: store, edits: [{ old_string: 'a', new_string: 'b' }] }],
    ['NotebookEdit', { notebook_path: `${MAC}/x.ipynb`, new_source: '' }],
    ['apply_patch', { input: `*** Begin Patch\n*** Update File: ${store}\n` }],
    ['Bash', { command: `printf '{}' > '${store}'` }],
    ['Bash', { command: `rm -f "${store}"` }],
    ['Bash', { command: `mv "${MAC}" /tmp/x` }],
    ['Bash', { command: `node -e "require('fs').writeFileSync('${store}','{}')"` }],
    ['exec_command', { command: ['bash', '-lc', `echo x > ${store}`] }],
    ['Bash', { command: 'orca plugin dev request /w/loomwright-orca project.remove --data \'{"repo":"a/b"}\'' }]
  ] as const) {
    assert.match(settingsWriteDenial(tool, input) ?? '', /Loomwright settings guard/, `${tool} ${JSON.stringify(input)}`)
  }
  for (const [tool, input] of [
    ['Read', { file_path: store }],
    ['Grep', { pattern: 'ask', path: MAC }],
    ['Bash', { command: `cat "${store}" | jq '.["project:acme/widgets"].effectiveRule'` }],
    ['Bash', { command: 'orca plugin dev request . project.list' }],
    ['Bash', { command: 'echo hi > /tmp/notes' }],
    ['Write', { file_path: '/w/repo/plugins-data.md', content: 'plugins-data/loomwright-orca is the store' }]
  ] as const) {
    assert.equal(settingsWriteDenial(tool, input), null, `${tool} ${JSON.stringify(input)}`)
  }
  assert.equal(settingsWriteDenial(undefined, {}), null)
})
