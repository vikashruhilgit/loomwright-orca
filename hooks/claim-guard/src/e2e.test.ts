// Runs the committed, compiled hook (lib/) and the install scripts the way Claude Code and a
// person would, with no network: GitHub is never reached (non-writes, the kill switch, and a gh
// that does not exist). The live deny/allow on a real PR is in hooks/claim-guard/README.md.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
