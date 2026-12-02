// `node cli/lib/cli/src/pin-request.js [--device <id>] [--json]` (docs/PHONE-APPROVAL.md "First
// device from the phone"). Prints the item text for the one-time phone pin request: the canonical
// request JSON and its code. Exit 0 with the text; 2 on bad arguments, when the path is closed (a
// device is pinned), or a store that cannot be read. Read-only: storage.json of the store
// src/store-path.ts resolves (`--store <file>` reads another one, for tests).
import { existsSync, readFileSync } from 'node:fs'
import { resolveStoreOnDisk } from '../../src/store-path'
import { parseArgs, pinRequest, USAGE } from './pin-request-core'

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}

function fail(message: string): void {
  process.stderr.write(`pin-request: ${message}\n`)
  process.exitCode = 2
}

function main(): void {
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    fail(`${(error as Error).message}\n${USAGE}`)
    return
  }
  let file: string
  if (args.store) file = args.store
  else {
    const r = resolveStoreOnDisk(process.env)
    if (!r.ok) {
      fail(`plugin store unreadable: ${r.message}`)
      return
    }
    file = r.file
  }
  let store: Record<string, unknown> = {}
  try {
    if (existsSync(file)) store = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch (error) {
    fail(`${file} unreadable: ${String((error as Error).message).split('\n')[0]}`)
    return
  }
  if (!store || typeof store !== 'object' || Array.isArray(store)) {
    fail(`${file} is not a JSON object`)
    return
  }
  const result = pinRequest({ device: args.device }, store, Date.now())
  if (!result.ok) {
    if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    fail(`refused: ${result.problems.join('; ')}`)
    return
  }
  process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.text}\n`)
}

main()
