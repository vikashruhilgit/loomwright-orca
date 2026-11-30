// The env the plugin host gives the CLIs it starts (src/child-env.ts): USER and LOGNAME added when
// Orca's plugin host lacks them (Claude Code's Keychain login needs $USER), kept when present, and
// the host's own IPC variables dropped.
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { childEnv, isHostIpcVar } from './child-env'

declare const process: { cwd(): string }

// Orca's plugin host env as seen on 2026-11-30 (values made up).
const HOST = {
  ELECTRON_RUN_AS_NODE: '1',
  PATH: '/usr/bin:/bin',
  HOME: '/Users/me',
  TMPDIR: '/var/folders/x/T/',
  SSH_AUTH_SOCK: '/private/tmp/sock',
  GIT_TERMINAL_PROMPT: '0',
  NODE_CHANNEL_FD: '3',
  NODE_CHANNEL_SERIALIZATION_MODE: 'json'
}

test('child env: USER and LOGNAME are added when the host has neither', () => {
  const env = childEnv(HOST, 'me')
  assert.equal(env.USER, 'me')
  assert.equal(env.LOGNAME, 'me')
  assert.equal(env.HOME, '/Users/me')
  assert.equal(env.PATH, '/usr/bin:/bin')
  assert.equal(env.SSH_AUTH_SOCK, '/private/tmp/sock')
})

test('child env: an existing USER or LOGNAME is kept; an empty one is filled', () => {
  assert.deepEqual([childEnv({ USER: 'alice', LOGNAME: 'alice' }, 'me').USER, childEnv({ USER: 'alice', LOGNAME: 'alice' }, 'me').LOGNAME], ['alice', 'alice'])
  const half = childEnv({ LOGNAME: 'alice' }, 'me')
  assert.deepEqual([half.USER, half.LOGNAME], ['me', 'alice'])
  assert.equal(childEnv({ USER: '' }, 'me').USER, 'me')
})

test('child env: no login name known: nothing invented', () => {
  const env = childEnv(HOST, null)
  assert.equal('USER' in env, false)
  assert.equal('LOGNAME' in env, false)
})

test("child env: the host's IPC variables are dropped, nothing else is", () => {
  const env = childEnv(HOST, 'me')
  for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE']) assert.equal(name in env, false, name)
  assert.deepEqual(Object.keys(env).sort(), ['GIT_TERMINAL_PROMPT', 'HOME', 'LOGNAME', 'PATH', 'SSH_AUTH_SOCK', 'TMPDIR', 'USER'])
  assert.equal(isHostIpcVar('NODE_OPTIONS'), false)
  assert.equal(isHostIpcVar('NODE_CHANNEL_ANYTHING'), true)
})

test('child env: every CLI the plugin host starts gets it (claude probe, gh, git, orca, Loomwright scripts)', () => {
  const src = (name: string) => readFileSync(`${process.cwd()}/src/${name}`, 'utf8')
  const gh = src('gh.ts')
  assert.equal(gh.match(/execFile\(/g)?.length, 2)
  assert.equal(gh.match(/env: hostChildEnv\(\)/g)?.length, 2)
  assert.match(src('orca-cli.ts'), /execFile\(bin, args, \{[^}]*env: hostChildEnv\(\) \}/)
  const worker = src('worker.ts')
  assert.match(worker, /env: probeEnv\(process\.env, pathDirs, loginName\(\)\)/)
  assert.match(worker, /realRunsDeps\(\{ execFile, env: hostChildEnv,/)
  assert.match(src('runs-worker.ts'), /env: io\.env\?\.\(\)/)
})
