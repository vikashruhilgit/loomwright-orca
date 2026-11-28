// install.sh / uninstall.sh's settings edits: idempotent, and leaving everything else alone.
import { assert, test } from 'orca/testing'
import { addHook, hookCommand, HOOK_TIMEOUT_SECONDS, MATCHER, parseSettings, removeHook, serialize, TAG } from './settings'

const CMD = hookCommand('/usr/bin/node', '/repo/hooks/claim-guard/lib/hooks/claim-guard/src/main.js')
const OTHER = { matcher: '*', hooks: [{ type: 'command', command: 'orca-bridge.sh' }] }

test('the command quotes paths and ends with the tag', () => {
  assert.equal(hookCommand("/a b/node", "/it's/main.js"), `'/a b/node' '/it'\\''s/main.js' ${TAG}`)
})

test('install adds one MATCHER group after existing hooks and keeps other settings', () => {
  const before = { model: 'x', hooks: { PreToolUse: [OTHER], Stop: [OTHER] } }
  const after = addHook(before, CMD)
  assert.deepEqual(after, {
    model: 'x',
    hooks: {
      PreToolUse: [OTHER, { matcher: MATCHER, hooks: [{ type: 'command', command: CMD, timeout: HOOK_TIMEOUT_SECONDS }] }],
      Stop: [OTHER]
    }
  })
  assert.deepEqual(before.hooks.PreToolUse, [OTHER], 'input not mutated')
})

test('install is idempotent and replaces a stale entry of ours', () => {
  const once = addHook({}, CMD)
  assert.equal(serialize(addHook(once, CMD)), serialize(once))
  const moved = addHook(once, hookCommand('/opt/node', '/new/main.js'))
  const ours = (moved.hooks as { PreToolUse: { hooks: { command: string }[] }[] }).PreToolUse
  assert.equal(ours.length, 1)
  assert.equal(ours[0].hooks[0].command, hookCommand('/opt/node', '/new/main.js'))
})

test('uninstall removes only our entry, and the containers it alone created', () => {
  assert.deepEqual(removeHook(addHook({ model: 'x' }, CMD)), { model: 'x' })
  assert.deepEqual(removeHook(addHook({ hooks: { PreToolUse: [OTHER] } }, CMD)), { hooks: { PreToolUse: [OTHER] } })
  const shared = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER.hooks[0], { type: 'command', command: CMD }] }] } }
  assert.deepEqual(removeHook(shared), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [OTHER.hooks[0]] }] } })
  assert.deepEqual(removeHook({ hooks: { PreToolUse: [OTHER] } }), { hooks: { PreToolUse: [OTHER] } })
})

test('parses an empty or missing file as {} and rejects a non-object', () => {
  assert.deepEqual(parseSettings(''), {})
  assert.throws(() => parseSettings('[]'))
})
