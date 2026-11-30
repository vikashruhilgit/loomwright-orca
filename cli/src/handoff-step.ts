// `node cli/lib/cli/src/handoff-step.js --repo o/r --pr N --project P --dev-bot BOT [--round R]
//    [--to pr-merge] [--lease-minutes 60] [--allow-no-checks]`
// The dev bot's side of the handoff (docs/HANDOFF.md §1, handoff-step-core.ts): checks the PR is
// ready, hands the claim to pr-merge, sends the handoff, and hands the claim back if the send
// fails. A merge bot that does not accept PR handoffs (src/receivers.ts) is refused
// `not-accepting` before any claim write: the dev bot keeps the claim. Prints JSON.
// Exit 0 when handed off; 1 when refused (nothing sent; the result's `holder`
// says who holds the PR); 2 on bad arguments or a GitHub read that failed.
//
// LOOMWRIGHT_ORCA_BIN replaces the `orca` binary used for the send (tests); LOOMWRIGHT_CLAIM_GH
// replaces gh, as for claim-step. Each attempt past the readiness check is appended to the handoff
// log in the plugin's store (cli/src/log-writer.ts), which the Work panel reads.
import { ghClient, ghRunner, type GhRunner } from '../../src/gh'
import { orcaCli } from '../../src/orca-cli'
import { tmpdir } from 'node:os'
import { handoffStep, orcaSender, parseHandoffArgs } from './handoff-step-core'
import { fileLogWriter, storeLogFile } from './log-writer'
import { receiversMirrorRead } from './receiver-read'

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}

async function main(): Promise<void> {
  let args: ReturnType<typeof parseHandoffArgs>
  try {
    args = parseHandoffArgs(process.argv.slice(2), process.env)
  } catch (error) {
    process.stderr.write(`handoff-step: ${(error as Error).message}\n`)
    process.exitCode = 2
    return
  }
  const gh = ghRunner(process.env.LOOMWRIGHT_CLAIM_GH || undefined)
  const run: GhRunner = (a) => gh(a, { cwd: tmpdir() })
  try {
    const result = await handoffStep(args, {
      run,
      github: ghClient(run),
      send: orcaSender(orcaCli(process.env.LOOMWRIGHT_ORCA_BIN || undefined)),
      now: () => Date.now(),
      log: fileLogWriter(storeLogFile()),
      receivers: () => receiversMirrorRead(null, process.env)
    })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, repo: args.repo, pr: args.pr, error: String((error as Error).message).split('\n')[0] })}\n`)
    process.exitCode = 2
  }
}

void main()
