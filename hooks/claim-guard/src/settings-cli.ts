// `node settings-cli.js <install|uninstall> <settings.json> [<node> <main.js>]`: prints what the
// settings file would become. Never writes; install.sh diffs and writes it. Exit 10: nothing
// would change (compared as JSON, so a file formatted differently is not rewritten for nothing).
import { existsSync, readFileSync } from 'node:fs'
import { addHook, hookCommand, parseSettings, removeHook, serialize } from './settings'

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
    next = addHook(current, hookCommand(node, script))
  } else if (mode === 'uninstall') {
    next = removeHook(current)
  } else throw new Error(`unknown mode ${mode}`)
  process.stdout.write(serialize(next))
  if (serialize(next) === serialize(current)) process.exitCode = 10
} catch (error) {
  process.stderr.write(`settings-cli: ${(error as Error).message}\n`)
  process.exitCode = 1
}
