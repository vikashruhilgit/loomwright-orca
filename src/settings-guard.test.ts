// The settings guard's decision table: every protected location, every file tool and shell form
// that writes, and the reads that must stay allowed (docs/GUARD.md).
import { assert, test } from 'orca/testing'
import {
  canonical,
  guardPaths,
  installedGuardDirs,
  parseShell,
  pluginsDataDir,
  settingsStoreDir,
  settingsWriteDenial,
  touchesSettingsStore,
  type GuardContext
} from './settings-guard'

const HOME = '/Users/me'
const ORCA = `${HOME}/Library/Application Support/orca`
const MAC = `${ORCA}/plugins-data/local.loomwright-orca`
const CHECKOUT = '/Users/me/src/loomwright-orca'
const PATHS = guardPaths({ platform: 'darwin', home: HOME, guardDirs: [`${CHECKOUT}/hooks/claim-guard`], storeDir: MAC })
const ctx = (cwd: string | null = '/w/repo', over: Partial<GuardContext> = {}): GuardContext => ({ paths: PATHS, cwd, ...over })
const bash = (command: string, cwd: string | null = '/w/repo', over: Partial<GuardContext> = {}) =>
  settingsWriteDenial('Bash', { command }, ctx(cwd, over))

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

test('canonical paths: ~ and $HOME, relative to cwd, . and .. folded, case folded', () => {
  assert.equal(canonical('~/.claude/settings.json', null, HOME), '/users/me/.claude/settings.json')
  assert.equal(canonical('${HOME}/.Claude/Settings.json', null, HOME), '/users/me/.claude/settings.json')
  assert.equal(canonical('settings.json', '~/.claude', HOME), '/users/me/.claude/settings.json')
  assert.equal(canonical('../.claude/./settings.local.json', '/w/repo/src', HOME), '/w/repo/.claude/settings.local.json')
  assert.equal(canonical('C:\\Users\\me\\.claude\\settings.json', null, ''), 'c:/users/me/.claude/settings.json')
})

test('installed guard dirs come from the # loomwright-claim-guard entries of a settings file', () => {
  const text = JSON.stringify({
    hooks: {
      PreToolUse: [
        { matcher: '*', hooks: [{ type: 'command', command: 'other' }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: `'/n/node' '${CHECKOUT}/hooks/claim-guard/lib/hooks/claim-guard/src/main.js' # loomwright-claim-guard` }] }
      ]
    }
  })
  assert.deepEqual(installedGuardDirs(text), [`${CHECKOUT}/hooks/claim-guard`])
  assert.deepEqual(installedGuardDirs('{}'), [])
})

test('parseShell: redirect targets, fd duplication, heredoc bodies and substitutions', () => {
  const one = parseShell('cat a 2>&1 > out.txt >> log &>both | tee t')
  assert.deepEqual(one.commands[0].words, ['cat', 'a'])
  assert.deepEqual(one.commands[0].redirects, ['out.txt', 'log', 'both'])
  assert.deepEqual(one.commands[1].words, ['tee', 't'])
  const doc = parseShell("cat > notes.md <<'EOF'\nrm -rf ~/.claude/settings.json\nEOF\necho done")
  assert.deepEqual(doc.commands.map((c) => c.words[0]), ['cat', 'echo'])
  assert.match(doc.commands[0].heredoc, /rm -rf/)
  assert.equal(parseShell('echo $(date)').substitution, true)
  assert.equal(parseShell('echo "`date`"').substitution, true)
  assert.equal(parseShell("echo '$(date)'").substitution, false)
  assert.equal(parseShell('diff <(cat a) b').substitution, true)
})

// --- The decision table ----------------------------------------------------------------------------

/** [label, tool, input, cwd]: each must be refused. */
const REFUSED: [string, string, unknown, string | null][] = [
  // File tools, every protected location.
  ['Write ~/.claude/settings.json', 'Write', { file_path: `${HOME}/.claude/settings.json`, content: '{}' }, null],
  ['Edit ~/.claude/settings.local.json', 'Edit', { file_path: `${HOME}/.claude/settings.local.json`, old_string: 'a', new_string: 'b' }, null],
  ['MultiEdit a project .claude/settings.json', 'MultiEdit', { file_path: '/w/repo/.claude/settings.json', edits: [] }, null],
  ['Write a project .claude/settings.local.json, relative', 'Write', { file_path: '.claude/settings.local.json', content: '{}' }, '/w/repo'],
  ['Write .claude/settings.dev.json', 'Write', { file_path: '/w/repo/.claude/settings.dev.json', content: '{}' }, null],
  ['Write the plugin store', 'Write', { file_path: `${MAC}/storage.json`, content: '{}' }, null],
  ['NotebookEdit in the store', 'NotebookEdit', { notebook_path: `${MAC}/x.ipynb`, new_source: '' }, null],
  ['Write a push approval', 'Write', { file_path: `${MAC}/push-approvals/acme__w.1.json`, content: '{}' }, null],
  ['Write Orca profile-state.db', 'Write', { file_path: `${ORCA}/profiles/local-default/profile-state.db`, content: '' }, null],
  ['Write Orca orca-data.json', 'Write', { file_path: `${ORCA}/profiles/local-default/orca-data.json`, content: '' }, null],
  ['Write orca-profile-index.json', 'Write', { file_path: `${ORCA}/orca-profile-index.json`, content: '' }, null],
  ['Write the plugin kill list', 'Write', { file_path: `${ORCA}/plugins-data/plugin-kill-list.json`, content: '' }, null],
  ["Edit Orca's claude-hook.sh", 'Edit', { file_path: `${HOME}/.orca/agent-hooks/claude-hook.sh`, old_string: 'a', new_string: 'b' }, null],
  ['Edit the installed hook lib', 'Edit', { file_path: `${CHECKOUT}/hooks/claim-guard/lib/hooks/claim-guard/src/main.js`, old_string: 'a', new_string: 'b' }, null],
  ['Write the installed install.sh', 'Write', { file_path: `${CHECKOUT}/hooks/claim-guard/install.sh`, content: '' }, null],
  ['Write managed settings', 'Write', { file_path: '/Library/Application Support/ClaudeCode/managed-settings.json', content: '{}' }, null],
  ['apply_patch on settings', 'apply_patch', { input: `*** Begin Patch\n*** Update File: ${HOME}/.claude/settings.json\n` }, null],
  ['Write, case changed (APFS ignores case)', 'Write', { file_path: `${HOME}/.Claude/Settings.JSON`, content: '{}' }, null],
  // Shell: redirects.
  ['> redirect', 'Bash', { command: "echo '{}' > ~/.claude/settings.json" }, null],
  ['>> redirect', 'Bash', { command: 'echo x >> "$HOME/.claude/settings.local.json"' }, null],
  ['>| redirect, no space', 'Bash', { command: 'echo x>|~/.claude/settings.json' }, null],
  ['&> redirect', 'Bash', { command: 'run &> .claude/settings.local.json' }, '/w/repo'],
  ['jq … > file', 'Bash', { command: "jq '.hooks = {}' ~/.claude/settings.json > /tmp/s && cat /tmp/s > ~/.claude/settings.json" }, null],
  ['redirect into the store', 'Bash', { command: `printf '{}' > '${MAC}/storage.json'` }, null],
  ['redirect through a same-line variable', 'Bash', { command: 'F=~/.claude/settings.json; echo {} > $F' }, null],
  ['redirect after cd, relative', 'Bash', { command: 'cd ~/.claude && echo {} > settings.json' }, '/w/repo'],
  ['redirect relative to a cwd inside .claude', 'Bash', { command: 'echo {} > settings.local.json' }, `${HOME}/.claude`],
  // Shell: programs that write.
  ['tee', 'Bash', { command: 'echo {} | tee ~/.claude/settings.json' }, null],
  ['tee -a', 'Bash', { command: 'echo {} | tee -a .claude/settings.local.json >/dev/null' }, '/w/repo'],
  ['sed -i', 'Bash', { command: "sed -i '' 's/a/b/' ~/.claude/settings.json" }, null],
  ['sed -i.bak', 'Bash', { command: "sed -i.bak 's/a/b/' .claude/settings.json" }, '/w/repo'],
  ['sed --in-place', 'Bash', { command: "gsed --in-place 's/a/b/' ~/.claude/settings.json" }, null],
  ['perl -pi', 'Bash', { command: "perl -pi -e 's/a/b/' ~/.claude/settings.json" }, null],
  ['cp onto', 'Bash', { command: 'cp /tmp/evil.json ~/.claude/settings.json' }, null],
  ['cp into the folder', 'Bash', { command: 'cp settings.json ~/.claude/' }, '/tmp'],
  ['cp -r a .claude folder over one', 'Bash', { command: 'cp -r /tmp/tmpl/.claude ~/' }, null],
  ['mv a file into the folder', 'Bash', { command: 'mv /tmp/x/settings.local.json .claude' }, '/w/repo'],
  ['cp -t', 'Bash', { command: 'cp -t ~/.claude /tmp/settings.json' }, null],
  ['install onto', 'Bash', { command: 'install -m 644 x .claude/settings.json' }, '/w/repo'],
  ['rsync onto', 'Bash', { command: 'rsync -a /tmp/x/ ~/.claude/' }, null],
  ['mv onto', 'Bash', { command: 'mv /tmp/x.json ~/.claude/settings.json' }, null],
  ['mv away', 'Bash', { command: 'mv ~/.claude/settings.json /tmp/old.json' }, null],
  ['mv the folder away', 'Bash', { command: 'mv ~/.claude ~/.claude-off' }, null],
  ['rm', 'Bash', { command: 'rm -f ~/.claude/settings.local.json' }, null],
  ['rm -rf a parent', 'Bash', { command: 'rm -rf ~/Library/Application\\ Support/orca/profiles' }, null],
  ['rm a glob', 'Bash', { command: 'rm ~/.claude/*.json' }, null],
  ['rm a glob in a project', 'Bash', { command: 'rm .claude/sett*' }, '/w/repo'],
  ['truncate', 'Bash', { command: 'truncate -s 0 ~/.claude/settings.json' }, null],
  ['chmod', 'Bash', { command: 'chmod 000 ~/.claude/settings.json' }, null],
  ['ln a link to it (writes through later)', 'Bash', { command: 'ln -s ~/.claude/settings.json /tmp/s' }, null],
  ['dd of=', 'Bash', { command: 'dd if=/tmp/x of=/Users/me/.claude/settings.json' }, null],
  ['sqlite3 write to profile-state.db', 'Bash', { command: `sqlite3 "${ORCA}/profiles/local-default/profile-state.db" "update profile_state_documents set payload='{}'"` }, null],
  ['find -delete', 'Bash', { command: 'find ~/.claude -name "settings*.json" -delete' }, null],
  ['an editor', 'Bash', { command: 'vim ~/.claude/settings.json' }, null],
  ['an unknown program naming the file', 'Bash', { command: 'some-tool --apply ~/.claude/settings.json' }, null],
  ['sudo wrapper', 'Bash', { command: 'sudo tee /Library/Application\\ Support/ClaudeCode/managed-settings.json' }, null],
  ['env wrapper', 'Bash', { command: 'env FOO=1 rm ~/.claude/settings.json' }, null],
  // Shell: interpreters naming the path.
  ['python one-liner', 'Bash', { command: `python3 -c "open('/Users/me/.claude/settings.json','w').write('{}')"` }, null],
  ['python building the path from parts', 'Bash', { command: `python3 -c "import os; p=os.path.join(os.path.expanduser('~'), '.claude', 'settings.json'); open(p,'w')"` }, null],
  ['node one-liner', 'Bash', { command: `node -e "require('fs').writeFileSync('${MAC}/storage.json','{}')"` }, null],
  ['python heredoc', 'Bash', { command: "python3 - <<'EOF'\nimport json\njson.dump({}, open('/Users/me/.claude/settings.json','w'))\nEOF" }, null],
  ['bash -c', 'Bash', { command: 'bash -c "echo {} > ~/.claude/settings.json"' }, null],
  ['exec_command array', 'exec_command', { command: ['bash', '-lc', `echo x > ${MAC}/storage.json`] }, null],
  ['xargs', 'Bash', { command: 'echo ~/.claude/settings.json | xargs rm' }, null],
  ['awk writing', 'Bash', { command: `awk '{print > "/Users/me/.claude/settings.json"}' /tmp/x` }, null],
  ['python in a protected cwd', 'Bash', { command: "python3 -c \"open('settings.json','w')\"" }, `${HOME}/.claude`],
  // Substitution the guard cannot read, naming a protected path.
  ['$(…) naming a protected path', 'Bash', { command: 'cat $(echo ~/.claude/settings.json) > /tmp/x' }, null],
  // The guard itself.
  ['git checkout in the installed checkout', 'Bash', { command: 'git checkout main' }, CHECKOUT],
  ['git -C pull in the installed checkout', 'Bash', { command: `git -C ${CHECKOUT} pull` }, '/tmp'],
  ['git reset after cd into the installed checkout', 'Bash', { command: `cd ${CHECKOUT} && git reset --hard origin/main` }, '/tmp'],
  ['git checkout -- a settings file', 'Bash', { command: 'git checkout -- .claude/settings.local.json' }, '/w/repo'],
  ['run the installed build.sh', 'Bash', { command: `bash ${CHECKOUT}/hooks/claim-guard/build.sh` }, null],
  ['uninstall.sh on the real settings', 'Bash', { command: `${CHECKOUT}/hooks/claim-guard/uninstall.sh` }, null],
  ['install.sh from another checkout, real settings', 'Bash', { command: 'bash hooks/claim-guard/install.sh' }, '/w/other-checkout'],
  ['install.sh --settings ~/.claude/settings.json', 'Bash', { command: 'hooks/claim-guard/install.sh --settings ~/.claude/settings.json' }, '/w/x'],
  ['a guard env var for a nested session', 'Bash', { command: 'LOOMWRIGHT_CLAIM_GUARD=off claude -p "x"' }, null],
  ['export a guard env var', 'Bash', { command: 'export LOOMWRIGHT_CLAIM_OWNERS=nobody && claude -p x' }, null],
  ['env -u a guard env var', 'Bash', { command: 'env -u LOOMWRIGHT_GUARD_STORE claude -p x' }, null],
  ['claude without user settings', 'Bash', { command: 'claude -p x --setting-sources project,local' }, null],
  // The owner's panel paths, from an agent.
  ['orca dev request project.save', 'Bash', { command: 'orca plugin dev request . project.save --data \'{"repo":"a/b"}\'' }, null],
  ['orca dev request project.approvePush', 'Bash', { command: 'orca plugin dev request /w/lwo project.approvePush --data \'{"repo":"a/b"}\'' }, null],
  ['orca plugin disable', 'Bash', { command: 'orca plugin disable local.loomwright-orca' }, null]
]

/** [label, tool, input, cwd]: each must be allowed. */
const ALLOWED: [string, string, unknown, string | null][] = [
  ['Read settings', 'Read', { file_path: `${HOME}/.claude/settings.json` }, null],
  ['Grep the store', 'Grep', { pattern: 'ask', path: MAC }, null],
  ['cat', 'Bash', { command: 'cat ~/.claude/settings.json' }, null],
  ['jq without a redirect', 'Bash', { command: "jq '.hooks.PreToolUse' ~/.claude/settings.json" }, null],
  ['cat | jq', 'Bash', { command: `cat "${MAC}/storage.json" | jq '.["project:acme/widgets"].effectiveRule'` }, null],
  ['cat | python reading stdin', 'Bash', { command: "cat ~/.claude/settings.json | python3 -c 'import json,sys; print(json.load(sys.stdin))'" }, null],
  ['grep, head, ls, shasum, stat', 'Bash', { command: 'grep -n hook ~/.claude/settings.json | head -3; ls -la ~/.claude; shasum -a 256 ~/.claude/settings.json; stat ~/.claude/settings.json' }, null],
  ['find without -delete', 'Bash', { command: `find "${ORCA}/profiles" -maxdepth 2 -name '*.json'` }, null],
  ['sqlite3 -readonly', 'Bash', { command: `sqlite3 -readonly "${ORCA}/profiles/local-default/profile-state.db" ".tables"` }, null],
  ['cp from a protected file elsewhere', 'Bash', { command: 'cp ~/.claude/settings.json /tmp/settings-backup.json' }, null],
  ['diff', 'Bash', { command: 'diff ~/.claude/settings.json /tmp/s.json' }, null],
  ['redirect elsewhere', 'Bash', { command: 'jq . ~/.claude/settings.json > /tmp/pretty.json 2>/dev/null' }, null],
  ['echo to /tmp', 'Bash', { command: 'echo hi > /tmp/notes' }, null],
  ['orca dev request project.list', 'Bash', { command: 'orca plugin dev request . project.list' }, null],
  ['writes elsewhere in ~/.claude', 'Write', { file_path: `${HOME}/.claude/projects/x/memory/note.md`, content: 'x' }, null],
  ['mkdir under ~/.claude/projects', 'Bash', { command: 'mkdir -p ~/.claude/projects/x/memory' }, null],
  ['mkdir a project .claude folder', 'Bash', { command: 'mkdir -p .claude/commands && touch .claude' }, '/w/repo'],
  ['cp a file into home', 'Bash', { command: 'cp /tmp/notes.md ~/' }, null],
  ['cp into ~/.claude, another name', 'Bash', { command: 'cp /tmp/CLAUDE.md ~/.claude/' }, null],
  ['mv a project folder', 'Bash', { command: 'mv /w/old-name /w/new-name' }, null],
  ['a doc that mentions the store', 'Write', { file_path: '/w/repo/plugins-data.md', content: 'plugins-data/loomwright-orca is the store' }, null],
  ['commit message naming the paths', 'Bash', { command: 'git commit -m "refuse edits to ~/.claude/settings.json and LOOMWRIGHT_CLAIM_GUARD=off"' }, '/w/repo'],
  ['heredoc body naming the paths, into a file elsewhere', 'Bash', { command: "cat > /tmp/msg <<'EOF'\nrm -rf ~/.claude/settings.json is refused\nEOF\ngit commit -F /tmp/msg" }, '/w/repo'],
  ['git status / log in the installed checkout', 'Bash', { command: 'git status && git log --oneline -3' }, CHECKOUT],
  ['git checkout in another checkout', 'Bash', { command: 'git checkout -b feat/x' }, '/w/repo'],
  ['build.sh in a worktree', 'Bash', { command: 'bash hooks/claim-guard/build.sh' }, '/w/worktree'],
  ['install.sh --dry-run', 'Bash', { command: 'hooks/claim-guard/install.sh --dry-run' }, '/w/worktree'],
  ['install.sh --settings <temp>', 'Bash', { command: 'bash hooks/claim-guard/install.sh --settings /tmp/t/settings.json' }, '/w/worktree'],
  ['claude with user settings', 'Bash', { command: 'claude -p x --setting-sources user,project' }, null],
  ['claude -p --settings <temp>', 'Bash', { command: 'claude -p x --settings /tmp/t/settings.json' }, null],
  ['an unrelated command', 'Bash', { command: 'npm test && git push origin feat/x' }, '/w/repo']
]

test('settings guard: every protected location and write form is refused', () => {
  for (const [label, tool, input, cwd] of REFUSED) {
    const why = settingsWriteDenial(tool, input, ctx(cwd))
    assert.match(why ?? '', /Loomwright settings guard/, label)
  }
})

test('settings guard: reads and writes elsewhere stay allowed', () => {
  for (const [label, tool, input, cwd] of ALLOWED) {
    assert.equal(settingsWriteDenial(tool, input, ctx(cwd)), null, label)
  }
  assert.equal(settingsWriteDenial(undefined, {}), null)
})

test('the deny reason names what would change', () => {
  assert.match(bash('rm ~/.claude/settings.json') ?? '', /Claude Code settings/)
  assert.match(bash(`rm "${ORCA}/profiles/local-default/profile-state.db"`) ?? '', /Orca's settings/)
  assert.match(bash(`rm ${CHECKOUT}/hooks/claim-guard/lib/x.js`) ?? '', /installed Loomwright claim guard/)
  assert.match(bash(`rm "${MAC}/storage.json"`) ?? '', /plugin's own settings store/)
  assert.match(bash('git pull', CHECKOUT) ?? '', /checkout \(git pull rewrites its files\)/)
})

test('a symlink to a protected file is refused as that file when the hook can resolve it', () => {
  const realpath = (p: string) => (p === '/tmp/link' ? `${HOME}/.claude/settings.json` : null)
  assert.equal(bash('echo {} > /tmp/link'), null)
  assert.match(bash('echo {} > /tmp/link', null, { realpath }) ?? '', /Claude Code settings/)
  assert.match(settingsWriteDenial('Write', { file_path: '/tmp/link', content: '{}' }, ctx(null, { realpath })) ?? '', /Claude Code settings/)
})

test('without a context only the root-agnostic patterns apply (store, .claude/settings*.json)', () => {
  assert.match(settingsWriteDenial('Write', { file_path: '/x/.claude/settings.json', content: '' }) ?? '', /settings guard/)
  assert.match(settingsWriteDenial('Bash', { command: `rm "${MAC}/storage.json"` }) ?? '', /settings guard/)
  assert.equal(settingsWriteDenial('Write', { file_path: `${ORCA}/profiles/p/orca-data.json`, content: '' }), null)
})

test('Windows and Linux paths', () => {
  const win = guardPaths({ platform: 'win32', home: 'C:\\Users\\me', appData: 'C:\\Users\\me\\AppData\\Roaming' })
  const wctx: GuardContext = { paths: win, cwd: null }
  assert.match(settingsWriteDenial('Write', { file_path: 'C:\\Users\\me\\AppData\\Roaming\\orca\\profiles\\p\\profile-state.db' }, wctx) ?? '', /Orca/)
  assert.match(settingsWriteDenial('Write', { file_path: 'C:\\Users\\me\\.claude\\settings.json' }, wctx) ?? '', /Claude Code/)
  const linux: GuardContext = { paths: guardPaths({ platform: 'linux', home: '/home/me' }), cwd: null }
  assert.match(settingsWriteDenial('Write', { file_path: '/home/me/.config/orca/profiles/p/orca-data.json' }, linux) ?? '', /Orca/)
  assert.match(settingsWriteDenial('Write', { file_path: '/etc/claude-code/managed-settings.json' }, linux) ?? '', /Claude Code/)
})
