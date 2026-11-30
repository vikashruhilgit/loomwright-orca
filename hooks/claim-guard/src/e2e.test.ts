// Runs the committed, compiled hook (lib/) and the install scripts the way Claude Code and a
// person would, with no network: GitHub is never reached (non-writes, the kill switch, and a gh
// that does not exist). The live deny/allow on a real PR is in hooks/claim-guard/README.md.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { approvalFileName, newApproval } from '../../../src/policy'
import { pluginsDataDir } from '../../../src/settings-guard'
import { assert, test } from 'orca/testing'

declare const process: { cwd(): string; env: Record<string, string | undefined>; execPath: string }

const ROOT = process.cwd()
const MAIN = `${ROOT}/hooks/claim-guard/lib/hooks/claim-guard/src/main.js`

function hook(command: string, env: Record<string, string> = {}) {
  const payload = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/' })
  return spawnSync(process.execPath, [MAIN], {
    input: payload,
    encoding: 'utf8',
    timeout: 20_000,
    env: {
      ...process.env,
      LOOMWRIGHT_CLAIM_OWNERS: '',
      LOOMWRIGHT_CLAIM_CACHE_SECONDS: '0',
      LOOMWRIGHT_CLAIM_GH: '/nonexistent/gh',
      ...env
    }
  })
}

test('compiled hook: a non-write prints nothing and exits 0', () => {
  const run = hook('ls -la && gh pr view 3 -R acme/widgets')
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
})

test("compiled hook: another owner's PR write is allowed without calling gh (gh is broken here)", () => {
  const run = hook('gh pr comment 3 -R acme/widgets -b hi && git push https://github.com/acme/widgets.git HEAD:x')
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
})

test('compiled hook: a PR write it cannot check is denied in the PreToolUse shape (fails closed)', () => {
  const run = hook('gh pr comment 3 -R vikashruhilgit/studio-sandbox -b hi')
  assert.equal(run.status, 0)
  const out = JSON.parse(run.stdout) as { hookSpecificOutput: Record<string, string> }
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /fails closed/)
})

test('compiled hook: LOOMWRIGHT_CLAIM_GUARD=off lets everything through', () => {
  const run = hook('gh pr comment 3 -R vikashruhilgit/studio-sandbox -b hi', { LOOMWRIGHT_CLAIM_GUARD: 'off' })
  assert.equal(run.status, 0)
  assert.equal(run.stdout, '')
})

test('compiled hook: an agent Write to the settings store is denied, with no gh call (gh is broken here)', () => {
  const payload = JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: `${tmpdir()}/orca/plugins-data/local.loomwright-orca/storage.json`, content: '{}' },
    cwd: '/'
  })
  const run = spawnSync(process.execPath, [MAIN], {
    input: payload,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, LOOMWRIGHT_CLAIM_GH: '/nonexistent/gh' }
  })
  assert.equal(run.status, 0)
  const out = JSON.parse(run.stdout) as { hookSpecificOutput: Record<string, string> }
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Loomwright settings guard/)
})

test('install.sh: dry run changes nothing, install is idempotent, uninstall restores', () => {
  const dir = mkdtempSync(`${tmpdir()}/claim-guard-test-`)
  try {
    const file = `${dir}/settings.json`
    const original = `${JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] } }, null, 2)}\n`
    writeFileSync(file, original)
    const sh = (script: string, ...args: string[]) =>
      spawnSync('bash', [`${ROOT}/hooks/claim-guard/${script}`, '--settings', file, '--node', process.execPath, ...args], {
        encoding: 'utf8',
        timeout: 20_000,
        env: process.env
      })
    const dry = sh('install.sh', '--dry-run')
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /^\+\s+"PreToolUse": \[/m)
    assert.match(dry.stdout, /loomwright-claim-guard/)
    assert.equal(readFileSync(file, 'utf8'), original)

    assert.equal(sh('install.sh').status, 0)
    const installed = JSON.parse(readFileSync(file, 'utf8')) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } }
    assert.equal(installed.hooks.PreToolUse.length, 1)
    assert.equal(installed.hooks.PreToolUse[0].matcher, 'Bash|Write|Edit|MultiEdit|NotebookEdit')
    assert.match(installed.hooks.PreToolUse[0].hooks[0].command, /main\.js' # loomwright-claim-guard$/)
    const again = sh('install.sh')
    assert.match(again.stdout, /already installed; nothing to change/)

    assert.equal(sh('uninstall.sh').status, 0)
    assert.equal(readFileSync(file, 'utf8'), original)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- The guard on push, merge and settings edits, against a temp HOME (never the real one) --------

type Out = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }

/** A temp HOME with a Claude settings file, a plugin store with one project, and a stand-in gh
 *  that answers "no PRs, no comments". Every path the hook computes from HOME lands in it. */
function tempHome(project: Record<string, unknown>) {
  const home = mkdtempSync(`${tmpdir()}/claim-guard-home-`)
  const orcaData = pluginsDataDir(platform(), home).replace(/\/plugins-data$/, '')
  const store = `${orcaData}/plugins-data/local.loomwright-orca`
  mkdirSync(`${store}/push-approvals`, { recursive: true })
  mkdirSync(`${orcaData}/profiles/p`, { recursive: true })
  mkdirSync(`${home}/.claude`, { recursive: true })
  const settings = `${JSON.stringify({ model: 'x' }, null, 2)}\n`
  writeFileSync(`${home}/.claude/settings.json`, settings)
  writeFileSync(`${store}/storage.json`, JSON.stringify({ [`project:${String(project.repo).toLowerCase()}`]: project }))
  const gh = `${home}/fake-gh`
  writeFileSync(gh, "#!/bin/sh\necho '[[]]'\n", { mode: 0o755 })
  const run = (payload: Record<string, unknown>, env: Record<string, string> = {}) => {
    const result = spawnSync(process.execPath, [MAIN], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: '/', ...payload }),
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...process.env, HOME: home, LOOMWRIGHT_CLAIM_HOLDER: '', LOOMWRIGHT_CLAIM_CACHE_SECONDS: '0', LOOMWRIGHT_CLAIM_GH: gh, LOOMWRIGHT_GUARD_STORE: '', ...env }
    })
    assert.equal(result.status, 0, result.stderr)
    const out = result.stdout ? (JSON.parse(result.stdout) as Out) : {}
    return { decision: out.hookSpecificOutput?.permissionDecision ?? 'allow', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' }
  }
  return { home, store, orcaData, settings, run, done: () => rmSync(home, { recursive: true, force: true }) }
}

const SANDBOX = { repo: 'vikashruhilgit/studio-sandbox', baseBranch: 'main', mergeRule: 'auto-when-green', mergeMethod: 'squash', mergers: [], askBeforePush: false }
const bashTool = (command: string, cwd = '/') => ({ tool_name: 'Bash', tool_input: { command }, cwd })

test('compiled hook: settings edits are refused against a temp HOME, reads are not, and nothing is written', () => {
  const t = tempHome(SANDBOX)
  try {
    const refused = [
      { tool_name: 'Write', tool_input: { file_path: `${t.home}/.claude/settings.json`, content: '{}' } },
      { tool_name: 'Edit', tool_input: { file_path: `${t.home}/.claude/settings.local.json`, old_string: 'a', new_string: 'b' } },
      { tool_name: 'Write', tool_input: { file_path: '/w/any-repo/.claude/settings.json', content: '{}' } },
      { tool_name: 'Write', tool_input: { file_path: `${t.orcaData}/profiles/p/profile-state.db`, content: '' } },
      { tool_name: 'Write', tool_input: { file_path: `${t.store}/push-approvals/x.json`, content: '{}' } },
      { tool_name: 'Edit', tool_input: { file_path: MAIN, old_string: 'a', new_string: 'b' } },
      bashTool("echo '{}' > ~/.claude/settings.json"),
      bashTool('jq ".hooks = {}" ~/.claude/settings.json | tee ~/.claude/settings.json'),
      bashTool("sed -i.bak 's/x/y/' ~/.claude/settings.json"),
      bashTool('cp /tmp/x.json ~/.claude/settings.json'),
      bashTool('mv ~/.claude/settings.json /tmp/gone.json'),
      bashTool('rm -f ~/.claude/settings.json'),
      bashTool(`python3 -c "open('${t.home}/.claude/settings.json','w').write('{}')"`),
      bashTool(`node -e "require('fs').writeFileSync(process.env.HOME + '/.claude/settings.json', '{}')"`),
      bashTool(`bash ${ROOT}/hooks/claim-guard/uninstall.sh`),
      bashTool('LOOMWRIGHT_CLAIM_GUARD=off claude -p hi'),
      // Through variables: resolved from an earlier assignment, or named into the target itself.
      bashTool('tee ~/.claude/settings.json < /tmp/x'),
      bashTool('F=~/.claude/settings.json; echo {} > $F'),
      bashTool('export F="$HOME/.claude/settings.json"; echo {} >> "$F"'),
      bashTool('cp /tmp/x "$HOME/.claude/settings.json"'),
      bashTool("P=~/.claude/settings.json; jq '.hooks = {}' /tmp/s > \"$P\""),
      bashTool("F=~/.claude/settings.json; sed -i.bak 's/x/y/' \"$F\""),
      bashTool('echo {} > "$CLAUDE_CONFIG_DIR/settings.json"'),
      // Substitutions: output as a write target, a write inside one, computed code.
      bashTool('cat /tmp/x > "$(echo ~/.claude/settings.json)"'),
      bashTool('s=$(echo ~/.claude/settings.json); jq . /tmp/a | tee "$s"'),
      bashTool('x=$(echo {} > ~/.claude/settings.json)'),
      bashTool('eval "$(cat ~/.claude/settings.json)"')
    ]
    for (const payload of refused) {
      const result = t.run(payload)
      assert.equal(result.decision, 'deny', JSON.stringify(payload))
      assert.match(result.reason, /Loomwright settings guard/, JSON.stringify(payload))
    }
    const scratch = `${t.home}/scratchpad`
    mkdirSync(scratch)
    for (const payload of [
      bashTool('cat ~/.claude/settings.json'),
      bashTool("jq '.model' ~/.claude/settings.json"),
      bashTool('cp ~/.claude/settings.json /tmp/backup.json'),
      // The live false positive: a protected path named only in printf's quoted text, written to
      // $S/lw-ans4.md where S is a scratch folder assigned earlier on the line.
      bashTool(`S=${scratch}; printf '%s\\n' "text that mentions ~/.claude/settings.json" > $S/lw-ans4.md; orca orchestration reply --from a --id b --body-file $S/lw-ans4.md`),
      bashTool('printf "%s" "~/.claude/settings.json is protected" > "$TMPDIR/msg.md"'),
      // The live substitution false positives: read-only commands holding $(…) or backticks.
      bashTool('s=$(jq -r .hooks ~/.claude/settings.json); echo "$s"'),
      bashTool("for i in $(seq 1 3); do x=$(echo '.x'); case \"$x\" in *) echo ok;; esac; done; cat ~/.claude/settings.json"),
      bashTool('grep -c model "$(echo ~/.claude/settings.json)"'),
      bashTool('wc -c `echo ~/.claude/settings.json`')
    ]) {
      assert.equal(t.run(payload).decision, 'allow', JSON.stringify(payload))
    }
    assert.equal(readFileSync(`${t.home}/.claude/settings.json`, 'utf8'), t.settings)
  } finally {
    t.done()
  }
})

test('compiled hook: a symlink to ~/.claude/settings.json is refused as the file itself', () => {
  const t = tempHome(SANDBOX)
  try {
    symlinkSync(`${t.home}/.claude/settings.json`, `${t.home}/innocent.json`)
    const result = t.run(bashTool(`echo '{}' > ${t.home}/innocent.json`))
    assert.equal(result.decision, 'deny')
    assert.match(result.reason, /Claude Code settings/)
  } finally {
    t.done()
  }
})

test('compiled hook: merges only by pr-merge, no push to the base, on a set-up project from the store', () => {
  const t = tempHome(SANDBOX)
  try {
    const merge = 'gh pr merge 5 -R vikashruhilgit/studio-sandbox --squash'
    const dev = t.run(bashTool(merge), { LOOMWRIGHT_CLAIM_HOLDER: 'studio-sandbox-dev' })
    assert.equal(dev.decision, 'deny')
    assert.match(dev.reason, /only for pr-merge, and this session is studio-sandbox-dev/)
    assert.equal(t.run(bashTool(merge), { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' }).decision, 'allow')
    const base = t.run(bashTool('git push https://github.com/vikashruhilgit/studio-sandbox.git HEAD:main'), { LOOMWRIGHT_CLAIM_HOLDER: 'pr-merge' })
    assert.equal(base.decision, 'deny')
    assert.match(base.reason, /base branch is main/)
    assert.equal(t.run(bashTool('git push -f https://github.com/vikashruhilgit/studio-sandbox.git HEAD:feat/x')).decision, 'allow')
    // Not a set-up project: no policy.
    assert.equal(t.run(bashTool('gh pr merge 5 -R acme/widgets'), { LOOMWRIGHT_CLAIM_HOLDER: 'x' }).decision, 'allow')
  } finally {
    t.done()
  }
})

test('compiled hook: the installed store beats a stale local. one; the env override beats both; two candidates refuse a PR write', () => {
  const t = tempHome(SANDBOX) // SANDBOX set up in local.loomwright-orca only: the stale dev store
  try {
    const merge = bashTool('gh pr merge 5 -R vikashruhilgit/studio-sandbox --squash')
    const dev = { LOOMWRIGHT_CLAIM_HOLDER: 'studio-sandbox-dev' }
    assert.equal(t.run(merge, dev).decision, 'deny') // no install recorded: the single store is read

    // Orca records an install from GitHub; its folder does not exist yet. The local. store is not read.
    mkdirSync(`${t.orcaData}/plugins`, { recursive: true })
    const lock = { version: 1, plugins: { 'vikashruhilgit.loomwright-orca': { pluginKey: 'vikashruhilgit.loomwright-orca', source: { kind: 'git' } } } }
    writeFileSync(`${t.orcaData}/plugins/plugins.lock.json`, JSON.stringify(lock))
    assert.equal(t.run(merge, dev).decision, 'allow') // the installed store has no projects yet

    // Explicit beats discovered.
    assert.equal(t.run(merge, { ...dev, LOOMWRIGHT_GUARD_STORE: `${t.store}/storage.json` }).decision, 'deny')

    // No install recorded and two folders hold storage.json: a PR write is refused, not guessed.
    rmSync(`${t.orcaData}/plugins/plugins.lock.json`)
    const other = `${t.orcaData}/plugins-data/someone.loomwright-orca`
    mkdirSync(other, { recursive: true })
    writeFileSync(`${other}/storage.json`, '{}')
    const both = t.run(merge, dev)
    assert.equal(both.decision, 'deny')
    assert.match(both.reason, /each hold storage\.json .*Not guessing/)
    assert.equal(t.run(bashTool('ls /')).decision, 'allow') // anything that is not a PR write still runs

    // No store at all: nothing is set up here, so no project policy applies and nothing is refused.
    rmSync(`${other}/storage.json`)
    rmSync(`${t.store}/storage.json`)
    assert.equal(t.run(merge, dev).decision, 'allow')
  } finally {
    t.done()
  }
})

test('compiled hook: ask before push needs a one-shot approval file in the store', () => {
  const t = tempHome({ ...SANDBOX, askBeforePush: true })
  try {
    const push = bashTool('git push https://github.com/vikashruhilgit/studio-sandbox.git HEAD:feat/x')
    const before = t.run(push)
    assert.equal(before.decision, 'deny')
    assert.match(before.reason, /asks before every push/)
    const approval = newApproval('vikashruhilgit/studio-sandbox', 'feat/x', Date.now(), 30, 'e2e')
    writeFileSync(`${t.store}/push-approvals/${approvalFileName(approval)}`, JSON.stringify(approval))
    assert.equal(t.run(push).decision, 'allow')
    assert.equal(readdirSync(`${t.store}/push-approvals`).some((n) => n.endsWith('.json')), false)
    assert.equal(t.run(bashTool('git push https://github.com/vikashruhilgit/studio-sandbox.git HEAD:feat/y')).decision, 'deny')
  } finally {
    t.done()
  }
})

test('install.sh refuses the real user settings inside Claude Code (CLAUDECODE=1), and installs from a plain shell', () => {
  const t = tempHome(SANDBOX)
  try {
    const sh = (env: Record<string, string>, ...args: string[]) =>
      spawnSync('bash', [`${ROOT}/hooks/claim-guard/install.sh`, '--node', process.execPath, ...args], {
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, HOME: t.home, ...env }
      })
    const agent = sh({ CLAUDECODE: '1' })
    assert.equal(agent.status, 3, agent.stdout + agent.stderr)
    assert.match(agent.stderr, /plain terminal/)
    assert.equal(readFileSync(`${t.home}/.claude/settings.json`, 'utf8'), t.settings)
    assert.equal(sh({ CLAUDECODE: '1' }, '--dry-run').status, 0)
    assert.equal(sh({ CLAUDECODE: '1' }, '--settings', `${t.home}/.claude/../.claude/settings.json`).status, 3)
    const owner = sh({ CLAUDECODE: '' })
    assert.equal(owner.status, 0, owner.stderr)
    assert.match(readFileSync(`${t.home}/.claude/settings.json`, 'utf8'), /loomwright-claim-guard/)
  } finally {
    t.done()
  }
})

test("compiled hook: exactly `bash <own checkout>/hooks/claim-guard/update.sh` is allowed, with an argument it is refused", () => {
  const update = `${ROOT}/hooks/claim-guard/update.sh`
  for (const command of [`bash ${update}`, update]) {
    const run = hook(command)
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout, '', command)
  }
  for (const command of [`bash ${update} ${ROOT}`, `bash ${update} && echo done`, `${ROOT}/hooks/claim-guard/build.sh`]) {
    const run = hook(command)
    const out = JSON.parse(run.stdout || '{}') as { hookSpecificOutput?: Record<string, string> }
    assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny', command)
  }
})
