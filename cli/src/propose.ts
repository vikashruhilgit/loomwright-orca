// `node cli/lib/cli/src/propose.js --repo o/r --fields '<json>' [--json]` (docs/PHONE-APPROVAL.md).
// Prints the item text for a project-setup proposal: the diff against the stored project, the
// canonical proposal JSON and its hash. Exit 0 with the text; 2 on bad arguments, refused fields,
// or a store that cannot be read. Read-only: storage.json of the store src/store-path.ts resolves
// (`--store <file>` reads another one, for tests); a store with no storage.json yet is empty.
import { existsSync, readFileSync } from 'node:fs'
import { resolveStoreOnDisk } from '../../src/store-path'
import { parseArgs, propose, USAGE } from './propose-core'

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}

function fail(message: string): void {
  process.stderr.write(`propose: ${message}\n`)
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
  let fieldsText: string
  try {
    fieldsText = args.fields ?? readFileSync(args.fieldsFile === '-' ? 0 : (args.fieldsFile as string), 'utf8')
  } catch (error) {
    fail(`cannot read ${args.fieldsFile}: ${String((error as Error).message).split('\n')[0]}`)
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
  const result = propose({ repo: args.repo, fieldsText, expiryHours: args.expiryHours }, store, Date.now())
  if (!result.ok) {
    if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    fail(`refused: ${result.problems.join('; ')}`)
    return
  }
  process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.text}\n`)
}

main()
