// The settings guard's decision table: every protected location, every file tool and shell form
// that writes, and the reads that must stay allowed (docs/GUARD.md).
import { assert, test } from 'orca/testing'
import {
  canonical,
  guardPaths,
  guardUpdateCommand,
  installedGuardDirs,
  extractSubstitutions,
  parseShell,
  pluginsDataDir,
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

// Which store folder is live: src/store-path.test.ts.
test('the plugins-data folder, per platform', () => {
  assert.equal(pluginsDataDir('darwin', '/Users/me'), '/Users/me/Library/Application Support/orca/plugins-data')
  assert.equal(pluginsDataDir('linux', '/home/me'), '/home/me/.config/orca/plugins-data')
  assert.equal(pluginsDataDir('win32', 'C:\\Users\\me', 'C:\\Users\\me\\AppData\\Roaming'), 'C:\\Users\\me\\AppData\\Roaming\\orca\\plugins-data')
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

test('extractSubstitutions: outermost $(…), backticks and <(…) out, single quotes kept, unclosed is null', () => {
  const one = extractSubstitutions('s=$(jq -r ".a)" f); echo "`date`" <(cat b) \'$(x)\'')
  assert.equal(one?.line, "s=${__lwsub0}; echo \"${__lwsub1}\" ${__lwsub2} '$(x)'")
  assert.deepEqual(one?.subs.map((s) => s.inner), ['jq -r ".a)" f', 'date', 'cat b'])
  const nested = extractSubstitutions('echo "$(a "$(b)")"')
  assert.deepEqual(nested?.subs.map((s) => s.inner), ['a "$(b)"'])
  assert.equal(extractSubstitutions('echo $(a'), null)
  assert.equal(extractSubstitutions('echo `a'), null)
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
  ['redirect through an exported variable', 'Bash', { command: 'export F="$HOME/.claude/settings.json" && echo {} > "$F"' }, null],
  ['jq > "$P", P assigned a protected path', 'Bash', { command: `P="${MAC}/storage.json"; jq '.x = 1' "$P" > /tmp/o && cat /tmp/o > "$P"` }, null],
  ['jq > "$P", P assigned ~/.claude/settings.json', 'Bash', { command: "P=~/.claude/settings.json; jq '.hooks = {}' /tmp/s > \"$P\"" }, null],
  ['sed -i through a variable', 'Bash', { command: "F=~/.claude/settings.json; sed -i '' 's/a/b/' \"$F\"" }, null],
  ['cp onto "$HOME/…"', 'Bash', { command: 'cp /tmp/x "$HOME/.claude/settings.json"' }, null],
  ['tee through a folder variable', 'Bash', { command: 'D=~/.claude; echo {} | tee "$D/settings.local.json"' }, null],
  ['redirect, unresolved variable, settings file name', 'Bash', { command: 'echo {} > "$CLAUDE_CONFIG_DIR/settings.json"' }, null],
  ['redirect, unresolved variable, a project settings file', 'Bash', { command: 'echo {} > $REPO/.claude/settings.local.json' }, null],
  ['redirect, unresolved variable inside ~/.claude', 'Bash', { command: 'echo {} > ~/.claude/$NAME' }, null],
  ['redirect, unresolved variable under a protected folder', 'Bash', { command: 'echo x > "$ORCA_DIR/profiles/p/orca-data.json"' }, null],
  ['redirect, unresolved variable with a protected default', 'Bash', { command: 'echo {} > "${F:-$HOME/.claude/settings.json}"' }, null],
  ['redirect, a variable named for settings', 'Bash', { command: 'echo {} > "$SETTINGS_FILE"' }, null],
  ['redirect, a prefix-only assignment keeps the outer value possible', 'Bash', { command: 'F=~/.claude/settings.json true; echo {} > $F' }, null],
  ['redirect, a for-loop variable over a protected path', 'Bash', { command: 'for f in ~/.claude/settings.json; do echo {} > "$f"; done' }, null],
  ['redirect, a protected value then a conditional other one', 'Bash', { command: 'F=~/.claude/settings.json; [ -n "$X" ] && F=/tmp/x; echo {} > $F' }, null],
  ['rm -rf a variable holding .claude', 'Bash', { command: 'rm -rf "$X/.claude"' }, null],
  ['redirect whose resolved target is protected, relative', 'Bash', { command: 'cd ~ && N=.claude/settings.json && echo {} > $N' }, '/w/repo'],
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
  // Substitutions: their output as a write target, a write inside one, or computed code.
  ['$(…) as a redirect target', 'Bash', { command: 'cat /tmp/x > "$(echo ~/.claude/settings.json)"' }, null],
  ['backticks as an mv target', 'Bash', { command: 'mv /tmp/x `echo ~/.claude/settings.json`' }, null],
  ['$(…) folder joined to a settings name, cp target', 'Bash', { command: 'cp /tmp/x "$(dirname /tmp/a)/.claude/settings.json"' }, null],
  ['sed -i on a $(…) target', 'Bash', { command: "sed -i '' 's/a/b/' \"$(echo ~/.claude/settings.json)\"" }, null],
  ['a variable set from $(…), then a redirect into it', 'Bash', { command: 's=$(echo ~/.claude/settings.json); jq . /tmp/a > "$s"' }, null],
  ['a variable set from $(…), then tee into it', 'Bash', { command: 's=$(ls ~/.claude/settings.json); jq . /tmp/a | tee "$s"' }, null],
  ['a copy of a $(…) variable, then a redirect', 'Bash', { command: 'x=$(cat ~/.claude/settings.json); y=$x; echo {} > "$y"' }, null],
  ['a for loop over $(…) of a settings glob, sed -i', 'Bash', { command: "for f in $(ls ~/.claude/settings*.json); do sed -i '' s/a/b/ \"$f\"; done" }, null],
  ['a for loop over a settings glob, sed -i', 'Bash', { command: "for f in ~/.claude/settings*.json; do sed -i '' s/a/b/ \"$f\"; done" }, null],
  ['a redirect inside $(…)', 'Bash', { command: 'x=$(echo {} > ~/.claude/settings.json)' }, null],
  ['tee inside a quoted $(…)', 'Bash', { command: 'echo "$(jq . /tmp/a | tee ~/.claude/settings.json)"' }, null],
  ['a write in a nested $(…)', 'Bash', { command: 'echo "$(echo "$(echo {} > ~/.claude/settings.json)")"' }, null],
  ['a write inside backticks', 'Bash', { command: 'echo `rm -f ~/.claude/settings.json`' }, null],
  ['inside $(…), a variable from the outer line', 'Bash', { command: 'F=~/.claude/settings.json; x=$(echo {} > $F)' }, null],
  ['inside $(…), after a cd on the outer line', 'Bash', { command: 'cd ~/.claude && x=$(echo {} > settings.json)' }, '/w/repo'],
  ['>(…) process substitution writing', 'Bash', { command: 'jq . /tmp/a > >(tee ~/.claude/settings.json)' }, null],
  ['eval of $(…) naming a protected path', 'Bash', { command: 'eval "$(cat ~/.claude/settings.json)"' }, null],
  ['bash -c of $(…) naming a protected path', 'Bash', { command: 'bash -c "$(echo \'echo {} > ~/.claude/settings.json\')"' }, null],
  ['source <(…) naming the store', 'Bash', { command: `source <(cat "${MAC}/storage.json")` }, null],
  ['a $(…) that does not close, naming a protected path', 'Bash', { command: 'echo $(echo ~/.claude/settings.json' }, null],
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
  ['an unrelated command', 'Bash', { command: 'npm test && git push origin feat/x' }, '/w/repo'],
  // A variable target that resolves, or cannot be protected, while the line names a protected path elsewhere.
  ['the live false positive: settings named in a printf argument, redirect into $S/f, S assigned earlier', 'Bash', {
    command: "S=/private/tmp/claude-501/x/scratchpad; printf '%s\\n' \"Never edit ~/.claude/settings.json; the guard refuses it.\" > $S/lw-ans4.md; orca orchestration reply --from a --id b --body-file $S/lw-ans4.md"
  }, null],
  ['export S, then a redirect into it', 'Bash', { command: 'export S=/tmp/scratch; echo "see ~/.claude/settings.json" > "$S/notes.md"' }, null],
  ['an unassigned scratch variable, settings named in an argument', 'Bash', { command: 'printf "%s" "~/.claude/settings.json is protected" > "$TMPDIR/msg.md"' }, null],
  ['cp into a variable folder, settings named on the line', 'Bash', { command: 'cp /tmp/notes.md "$BACKUP/out.md" && echo "not ~/.claude/settings.json"' }, null],
  ['an extension-only tail', 'Bash', { command: 'jq . ~/.claude/settings.json > "$OUT.json"' }, null],
  ['a hook env file', 'Bash', { command: 'echo "X=1 # not ~/.claude/settings.json" >> "$CLAUDE_ENV_FILE"' }, null],
  // Substitutions that only read: the live false positives, and their kin.
  ['live: a variable set from $(jq … settings.json), echoed', 'Bash', { command: 's=$(jq -r .hooks ~/.claude/settings.json); echo "$s"' }, null],
  ['live: a loop of $(…) with no protected path', 'Bash', { command: "for i in $(seq 1 3); do x=$(gh api repos/o/r/commits/abc/check-runs -q '.x'); case \"$x\" in *) echo ok;; esac; done" }, null],
  ['live: the same loop next to a read of settings', 'Bash', { command: "for i in $(seq 1 3); do x=$(gh api repos/o/r/commits/abc/check-runs -q '.x'); case \"$x\" in *) echo ok;; esac; done; cat ~/.claude/settings.json" }, null],
  ['live: grep of a "$(echo settings path)"', 'Bash', { command: 'grep -c claim-guard "$(echo ~/.claude/settings.json)"' }, null],
  ['cat $(…) into /tmp', 'Bash', { command: 'cat $(echo ~/.claude/settings.json) > /tmp/x' }, null],
  ['backticks, read only', 'Bash', { command: 'wc -c `echo ~/.claude/settings.json`' }, null],
  ['nested $(…), read into /tmp', 'Bash', { command: 'echo "$(echo "$(cat ~/.claude/settings.json)")" > /tmp/y' }, null],
  ['diff of two <(…)', 'Bash', { command: 'diff <(jq -S . ~/.claude/settings.json) <(jq -S . /tmp/b)' }, null],
  ['a for loop over $(…) of settings, reading each', 'Bash', { command: 'for f in $(ls ~/.claude/settings*.json); do jq . "$f"; done' }, null],
  ['a $(…) variable written to /tmp', 'Bash', { command: 'h=$(jq .hooks ~/.claude/settings.json) && printf "%s" "$h" > /tmp/hooks.json' }, null],
  ['$(…) in single quotes is text', 'Bash', { command: "echo '$(touch ~/.claude/settings.json)'" }, null]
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

// --- The sanctioned update: exactly `bash <checkout>/hooks/claim-guard/update.sh` ----------------

const UPDATE = `${CHECKOUT}/hooks/claim-guard/update.sh`

test('update.sh: the exact forms are allowed, from any cwd', () => {
  for (const [command, cwd] of [
    [`bash ${UPDATE}`, '/tmp'],
    [UPDATE, '/tmp'],
    [`bash ${UPDATE}\r`, '/tmp'],
    [`bash "${UPDATE}"`, null],
    [`'${UPDATE}'`, null],
    [`  bash   ${UPDATE}  \n`, '/w/repo'],
    ['bash ~/src/loomwright-orca/hooks/claim-guard/update.sh', null],
    ['bash hooks/claim-guard/update.sh', CHECKOUT],
    ['./update.sh', `${CHECKOUT}/hooks/claim-guard`],
    [`bash ${CHECKOUT}/hooks/../hooks/claim-guard/update.sh`, null]
  ] as [string, string | null][]) {
    assert.equal(guardUpdateCommand(command, ctx(cwd)), `${CHECKOUT}/hooks/claim-guard`, command)
    assert.equal(bash(command, cwd), null, command)
  }
})

test('update.sh: every look-alike, extra, chain, pipe, prefix or other path is refused', () => {
  const refused: [string, string | null][] = [
    [`bash ${UPDATE} ${CHECKOUT}`, null],
    [`bash ${UPDATE} --force`, null],
    [`${UPDATE} /tmp/other`, null],
    [`bash ${UPDATE}; rm -rf ~/.claude`, null],
    [`bash ${UPDATE} && git -C ${CHECKOUT} reset --hard HEAD~3`, null],
    [`bash ${UPDATE} || true`, null],
    [`${UPDATE} | tee /tmp/log`, null],
    [`bash ${UPDATE} > /tmp/log 2>&1`, null],
    [`(bash ${UPDATE})`, null],
    [`bash -c '${UPDATE}'`, null],
    [`bash -x ${UPDATE}`, null],
    [`sh ${UPDATE}`, null],
    [`source ${UPDATE}`, null],
    [`. ${UPDATE}`, null],
    [`sudo bash ${UPDATE}`, null],
    [`env bash ${UPDATE}`, null],
    [`X=1 bash ${UPDATE}`, null],
    [`PATH=/tmp/evil:$PATH ${UPDATE}`, null],
    [`bash ${UPDATE} # note`, null],
    [`bash $(echo ${UPDATE})`, null],
    [`bash ${UPDATE}\nrm -rf ~/.claude`, null],
    [`bash ${CHECKOUT}/hooks/claim-guard/updat*.sh`, null],
    [`cd ${CHECKOUT} && bash hooks/claim-guard/update.sh`, '/tmp'],
    [`${CHECKOUT}/hooks/claim-guard/build.sh`, null],
    [`${CHECKOUT}/hooks/claim-guard/build.sh --check`, null],
    [`bash ${CHECKOUT}/hooks/claim-guard/update.sh.bak`, null],
    // Edits to update.sh itself: it is a guard file.
    [`echo 'exit 0' > ${UPDATE}`, null],
    [`sed -i '' s/refuse/true/ ${UPDATE}`, null],
    [`cp /tmp/x.sh ${UPDATE}`, null],
    [`chmod +x ${UPDATE}`, null],
    // Raw git that moves the checkout stays refused.
    ['git pull --ff-only', CHECKOUT],
    [`git -C ${CHECKOUT} merge --ff-only origin/main`, '/tmp'],
    [`git -C ${CHECKOUT} reset --hard origin/main`, '/tmp']
  ]
  for (const [command, cwd] of refused) {
    assert.equal(guardUpdateCommand(command, ctx(cwd)), null, command)
    assert.match(bash(command, cwd) ?? '', /Loomwright settings guard/, command)
  }
  assert.match(settingsWriteDenial('Write', { file_path: UPDATE, content: 'exit 0' }, ctx()) ?? '', /installed Loomwright claim guard/)
  assert.match(settingsWriteDenial('Edit', { file_path: UPDATE, old_string: 'a', new_string: 'b' }, ctx()) ?? '', /installed Loomwright claim guard/)
})

test('update.sh: only an installed checkout\'s copy counts', () => {
  for (const [command, cwd] of [
    ['bash /w/worktree/hooks/claim-guard/update.sh', null],
    ['/w/worktree/hooks/claim-guard/update.sh', null],
    ['bash hooks/claim-guard/update.sh', '/w/worktree'],
    [`bash /Users/me/src/loomwright-orca2/hooks/claim-guard/update.sh`, null],
    [`bash /Users/me/src/loomwright-orca/hooks/claim-guard/lib/update.sh`, null]
  ] as [string, string | null][]) {
    assert.equal(guardUpdateCommand(command, ctx(cwd)), null, command)
  }
  // No installed guard known: nothing is the sanctioned update.
  assert.equal(guardUpdateCommand(`bash ${UPDATE}`, { paths: guardPaths({ platform: 'darwin', home: HOME }), cwd: null }), null)
  // A worktree's own update.sh is not a guard file, so the settings guard has nothing to say.
  assert.equal(bash('bash hooks/claim-guard/update.sh /tmp/clone', '/w/worktree'), null)
})

// The daily usage budget's store files (docs/BUDGET.md; requirement S5, S9): the cache, the
// settings mirror and the history are written only by the plugin worker and the `budget` CLI.
test('budget: agents are refused writes to usage-budget.json, usage-budget-settings.json and usage-history.jsonl', () => {
  for (const file of ['usage-budget.json', 'usage-budget-settings.json', 'usage-history.jsonl']) {
    const at = `${MAC}/${file}`
    assert.ok(settingsWriteDenial('Write', { file_path: at, content: '{}' }, ctx()), `Write ${file}`)
    assert.ok(settingsWriteDenial('Edit', { file_path: at, old_string: 'a', new_string: 'b' }, ctx()), `Edit ${file}`)
    assert.ok(bash(`echo '{}' > "${at}"`), `> ${file}`)
    assert.ok(bash(`printf x >> "${at}"`), `>> ${file}`)
    assert.ok(bash(`cp /tmp/x "${at}"`), `cp ${file}`)
    assert.ok(bash(`rm "${at}"`), `rm ${file}`)
    // Reading them stays allowed: the hook and planners read the cache.
    assert.equal(bash(`cat "${at}"`), null, `cat ${file}`)
    assert.equal(settingsWriteDenial('Read', { file_path: at }, ctx()), null, `Read ${file}`)
  }
})

// Billing source per bot (requirement S13): the plugin worker is the ONLY writer of a bot home's
// `.claude/settings.local.json` (apiKeyHelper, the marker) and of its log, state and backups in the
// store. Agents, bots included, stay refused; reading stays allowed.
test('billing: agents are refused writes to a bot home\'s settings and to billing-writes.jsonl, billing-state.json and billing-backups/', () => {
  const targets = [
    `${HOME}/.orca/bots/lw-dev/.claude/settings.local.json`,
    `${HOME}/.orca/bots/tony/.claude/settings.json`,
    `${MAC}/billing-writes.jsonl`,
    `${MAC}/billing-state.json`,
    `${MAC}/billing-backups/lw-dev.0123456789abcdef.settings.local.json`
  ]
  for (const at of targets) {
    assert.ok(settingsWriteDenial('Write', { file_path: at, content: '{"apiKeyHelper":"echo x"}' }, ctx()), `Write ${at}`)
    assert.ok(settingsWriteDenial('Edit', { file_path: at, old_string: 'a', new_string: 'b' }, ctx()), `Edit ${at}`)
    assert.ok(bash(`echo '{}' > "${at}"`), `> ${at}`)
    assert.ok(bash(`printf x >> "${at}"`), `>> ${at}`)
    assert.ok(bash(`rm "${at}"`), `rm ${at}`)
    // From inside the bot home too (a bot session's own cwd).
    assert.ok(bash(`echo '{}' > .claude/settings.local.json`, `${HOME}/.orca/bots/lw-dev`), 'relative, in the bot home')
    assert.equal(bash(`cat "${at}"`), null, `cat ${at}`)
    assert.equal(settingsWriteDenial('Read', { file_path: at }, ctx()), null, `Read ${at}`)
  }
})

test('budget: the CLI runs: its command line does not name the store folder, so record / plan / fit are not refused', () => {
  for (const command of [
    `node ${CHECKOUT}/cli/lib/cli/src/budget.js record --kind automate-item --repo o/r --run r1 --session abc --files 7 --phases 3 --ok true`,
    `node ${CHECKOUT}/cli/lib/cli/src/budget.js plan --run r1 --queued i3 i4 --reason "budget: daily"`,
    `node ${CHECKOUT}/cli/lib/cli/src/budget.js fit --estimate auto --kind automate-item --size M --count 5`
  ]) {
    assert.equal(bash(command), null, command)
  }
})

test('budget: a line that unsets or empties LOOMWRIGHT_UNATTENDED, or sets LOOMWRIGHT_BUDGET, is refused; setting the marker is fine', () => {
  for (const command of [
    'unset LOOMWRIGHT_UNATTENDED',
    'env -u LOOMWRIGHT_UNATTENDED claude -p x',
    'LOOMWRIGHT_UNATTENDED= claude -p x',
    'export LOOMWRIGHT_UNATTENDED=""',
    'export -n LOOMWRIGHT_UNATTENDED',
    'declare +x LOOMWRIGHT_UNATTENDED',
    'LOOMWRIGHT_BUDGET=off claude -p x',
    'export LOOMWRIGHT_BUDGET=off',
    'env LOOMWRIGHT_BUDGET=off orca orchestration worker-start --spec x',
    'cd /w && LOOMWRIGHT_BUDGET=OFF bash -c "claude -p x"'
  ]) {
    const denied = bash(command)
    assert.ok(denied, command)
    assert.match(denied, /daily usage budget/, command)
  }
  for (const command of ['LOOMWRIGHT_UNATTENDED=worker claude -p x', 'export LOOMWRIGHT_UNATTENDED=bot', 'echo $LOOMWRIGHT_UNATTENDED', 'env | grep LOOMWRIGHT_BUDGET', 'unset FOO']) {
    assert.equal(bash(command), null, command)
  }
})

// The handoff receivers mirror (docs/HANDOFF.md, "Receiver readiness"): only the plugin worker
// writes it, from the owner's switch in the Projects panel, so no agent can switch a receiver on.
test('receivers: agents are refused writes to handoff-receivers.json, and may read it', () => {
  const at = `${MAC}/handoff-receivers.json`
  const on = '{"v":1,"writtenAt":"2026-12-01T10:00:00Z","receivers":[{"bot":"pr-merge","since":"2026-12-01T10:00:00Z"}]}'
  assert.ok(settingsWriteDenial('Write', { file_path: at, content: on }, ctx()), 'Write')
  assert.ok(settingsWriteDenial('Edit', { file_path: at, old_string: '[]', new_string: '[{"bot":"pr-merge"}]' }, ctx()), 'Edit')
  assert.ok(bash(`echo '${on}' > "${at}"`), '>')
  assert.ok(bash(`cp /tmp/on.json "${at}"`), 'cp')
  assert.ok(bash(`mv /tmp/on.json "${at}"`), 'mv')
  assert.ok(bash(`rm "${at}"`), 'rm')
  assert.ok(bash(`node -e 'require("fs").writeFileSync(process.argv[1], "x")' "${at}"`), 'node -e')
  assert.equal(bash(`cat "${at}"`), null, 'cat')
  assert.equal(settingsWriteDenial('Read', { file_path: at }, ctx()), null, 'Read')
  // The CLI that reads it names no store path, so it runs.
  assert.equal(bash(`node ${CHECKOUT}/cli/lib/cli/src/claim-step.js receiver --to pr-merge`), null, 'claim-step receiver')
})

// Phone approval (docs/PHONE-APPROVAL.md, S3): an agent may not forge an owner answer by writing
// Orca's items database, mint a pairing offer, or make the owner's panel requests.
test('S3: writes to <Orca data>/bot-items.sqlite* are refused; reads stay allowed', () => {
  const db = `${ORCA}/bot-items.sqlite`
  for (const [name, tool, input] of [
    ['sqlite3 insert', 'Bash', { command: `sqlite3 "${db}" "INSERT INTO events VALUES (1)"` }],
    ['sqlite3 on the -wal side file', 'Bash', { command: `sqlite3 "${db}-wal" .dump` }],
    ['redirect', 'Bash', { command: `echo x > "${db}"` }],
    ['cp over it', 'Bash', { command: `cp /tmp/forged.sqlite "${db}"` }],
    ['rm the shm file', 'Bash', { command: `rm -f "${db}-shm"` }],
    ['python naming it', 'Bash', { command: `python3 -c "import sqlite3; sqlite3.connect('${db}')"` }],
    ['python naming it by file name only', 'Bash', { command: `cd "${ORCA}" && python3 -c "import sqlite3; sqlite3.connect('bot-items.sqlite')"` }],
    ['Write tool', 'Write', { file_path: db, content: 'x' }]
  ] as [string, string, unknown][]) {
    const denial = settingsWriteDenial(tool, input, ctx())
    assert.ok(denial, name)
  }
  assert.match(String(settingsWriteDenial('Write', { file_path: db, content: 'x' }, ctx())), /bot items/)
  assert.equal(bash(`sqlite3 -readonly "${db}" "SELECT count(*) FROM items"`), null, 'sqlite3 -readonly')
  assert.equal(bash(`ls -la "${ORCA}" | grep bot-items`), null, 'ls')
  assert.equal(settingsWriteDenial('Read', { file_path: db }, ctx()), null, 'Read')
  assert.equal(bash('orca bot item show 51 --json'), null, 'the CLI read the worker uses')
})

test('S3: agents may not run orca pair or orca serve reset-identity; --help is a read', () => {
  for (const command of [
    'orca pair --mobile',
    'orca pair',
    '/Applications/Orca.app/Contents/Resources/bin/orca pair --mobile --json',
    'orca serve reset-identity',
    'cd /tmp && orca pair --mobile | tee /tmp/code'
  ]) {
    assert.match(String(bash(command)), /orca pair/, command)
  }
  assert.equal(bash('orca pair --help'), null)
  assert.equal(bash('orca serve --help'), null)
  assert.equal(bash('orca serve status'), null)
  assert.equal(bash('echo "orca pair is refused"'), null)
})

test('S3: the owner panel requests, receivers.set and proposals.decide|pin included, are refused to agents', () => {
  for (const request of ['project.save', 'project.remove', 'project.approvePush', 'receivers.set', 'proposals.decide', 'proposals.pin']) {
    assert.ok(bash(`orca plugin dev request . ${request} --data '{}'`), request)
  }
  assert.equal(bash("orca plugin dev request . proposals.list --data '{}'"), null)
  assert.equal(bash('orca plugin dev request . receivers.list'), null)
  // The pinned devices live in the plugin's storage.json, which agents may not write.
  assert.ok(settingsWriteDenial('Write', { file_path: `${MAC}/storage.json`, content: '{"phone:pinnedDevices":{}}' }, ctx()))
  assert.ok(bash(`echo '{}' > "${MAC}/proposals.log"`))
})

// Trusted devices (docs/PHONE-APPROVAL.md "Which devices are trusted"): the frozen list and the
// untrust revocations live in the plugin's storage.json, so an agent cannot add a device to the list
// or lift a revocation by writing them; reading it still runs.
test('trusted devices: writes to the frozen list and the revocations in storage.json are refused', () => {
  const store = `${MAC}/storage.json`
  for (const [name, tool, input] of [
    ['Write tool', 'Write', { file_path: store, content: '{"phone:bootstrapDevices":{"devices":["c0ffee00-new"]}}' }],
    ['Edit tool', 'Edit', { file_path: store, old_string: '"devices":["b3d08790', new_string: '"devices":["c0ffee00","b3d08790' }],
    ['jq into it', 'Bash', { command: `jq '.["phone:bootstrapDevices"].devices += ["c0ffee00"]' "${store}" > /tmp/s && mv /tmp/s "${store}"` }],
    ['python rewriting it', 'Bash', { command: `python3 -c "import json;p='${store}';d=json.load(open(p));d.pop('phone:untrustedDevices');json.dump(d,open(p,'w'))"` }],
    ['sed -i', 'Bash', { command: `sed -i '' 's/phone:untrustedDevices/x/' "${store}"` }]
  ] as [string, string, unknown][]) {
    assert.ok(settingsWriteDenial(tool, input, ctx()), name)
  }
  assert.equal(bash(`cat "${store}"`), null, 'reading it')
  // Pin and untrust stay owner-only panel requests.
  assert.ok(bash(`orca plugin dev request . proposals.pin --data '{"device":"c0ffee00-2222","pinned":true}'`))
  assert.ok(bash(`orca plugin dev request . proposals.pin --data '{"device":"4766fc77-d82c-4723-bb05-55f8812e3f2e","pinned":false}'`))
})
