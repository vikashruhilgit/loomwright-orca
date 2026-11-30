// `node cli/lib/cli/src/merge-step.js --repo o/r --pr N [--apply] [--expect-sha SHA] [--fix-rounds N]`
// Prints the merge decision for one PR as JSON (docs/HANDOFF.md). With --apply and a `merge`
// decision it merges, as LOOMWRIGHT_CLAIM_HOLDER, only if that holder has the live claim and the
// head is still the SHA it evaluated. Exit 0 with a decision; 1 when --apply was refused; 2 on
// bad arguments or a GitHub read that failed.
//
// Settings are read, read-only, from the plugin's store (`storage.json` in the folder
// src/store-path.ts resolves, docs/PROJECTS.md); an ambiguous or missing store is reported, never
// guessed. `orca plugin dev request` reaches development plugins only, and
// installed plugins have no CLI request path, so the store file is the one source that works for
// both. `--store <file>` reads another file instead: for tests; the output names the source.
//
// A run with --apply, or by the PR's live claim holder, appends its decision to the handoff log
// beside the store file (cli/src/log-writer.ts; beside the --store file when one is given), which
// the Work panel reads. A read-only evaluation by anyone else logs nothing.
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { ghClient, ghRunner, type GhRunner } from '../../src/gh'
import { resolveStoreOnDisk } from '../../src/store-path'
import { mergeStep, parseArgs, type StoreRead } from './merge-step-core'
import { fileLogWriter, storeLogFile } from './log-writer'

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}

/** storage.json of the store src/store-path.ts resolves, or why there is none to read. */
function storeFile(): { file: string } | { error: string } {
  const r = resolveStoreOnDisk(process.env)
  return r.ok ? { file: r.file } : { error: r.message }
}

function readStore(file: string, override: boolean): StoreRead {
  const source = override ? `${file} (--store override)` : file
  try {
    return { source, json: JSON.parse(readFileSync(file, 'utf8')) as unknown }
  } catch (error) {
    return { source, error: String((error as Error).message).split('\n')[0] }
  }
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs(process.argv.slice(2), process.env)
  } catch (error) {
    process.stderr.write(`merge-step: ${(error as Error).message}\n`)
    process.exitCode = 2
    return
  }
  const gh = ghRunner(process.env.LOOMWRIGHT_CLAIM_GH || undefined)
  // Run gh outside any checkout, so `pr merge --delete-branch` touches only the remote.
  const run: GhRunner = (a) => gh(a, { cwd: tmpdir() })
  try {
    const result = await mergeStep(args, {
      run,
      github: ghClient(run),
      readStore: () => {
        if (args.store) return readStore(args.store, true)
        const at = storeFile()
        return 'file' in at ? readStore(at.file, false) : { source: 'plugin store (unresolved)', error: at.error }
      },
      now: () => Date.now(),
      log: fileLogWriter(storeLogFile(args.store))
    })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (result.applied && !result.applied.merged && result.applied.refused !== 'not-merge') process.exitCode = 1
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ repo: args.repo, pr: args.pr, error: String((error as Error).message).split('\n')[0] })}\n`)
    process.exitCode = 2
  }
}

void main()
