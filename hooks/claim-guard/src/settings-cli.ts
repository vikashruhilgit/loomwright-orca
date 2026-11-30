// `node settings-cli.js <install|uninstall> <settings.json> [<node> <main.js>]`: prints what the
// settings file would become. Never writes; install.sh diffs and writes it. Exit 10: nothing
// would change (compared as JSON, so a file formatted differently is not rewritten for nothing).
// Install adds two entries: the PreToolUse claim guard (main.js) and the daily usage budget's
// UserPromptSubmit gate (budget-prompt.js beside it); uninstall removes both.
import { existsSync, readFileSync } from 'node:fs'
import { addHook, addPromptHook, hookCommand, parseSettings, promptHookCommand, removeHook, removePromptHook, serialize } from './settings'

declare const process: {
  argv: string[]
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}

const [mode, file, node, script] = process.argv.slice(2)
try {
  const current = parseSettings(existsSync(file) ? readFileSync(file, 'utf8') : '')
  let next
  if (mode === 'install') {
    if (!node || !script) throw new Error('install needs <node> <main.js>')
    const prompt = `${script.slice(0, script.lastIndexOf('/') + 1)}budget-prompt.js`
    if (!existsSync(prompt)) throw new Error(`missing ${prompt}; run hooks/claim-guard/build.sh`)
    next = addPromptHook(addHook(current, hookCommand(node, script)), promptHookCommand(node, prompt))
  } else if (mode === 'uninstall') {
    next = removePromptHook(removeHook(current))
  } else throw new Error(`unknown mode ${mode}`)
  process.stdout.write(serialize(next))
  if (serialize(next) === serialize(current)) process.exitCode = 10
} catch (error) {
  process.stderr.write(`settings-cli: ${(error as Error).message}\n`)
  process.exitCode = 1
}
