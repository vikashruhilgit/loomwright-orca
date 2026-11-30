// `node cli/lib/cli/src/claim-step.js <check|take|renew|release|handover|unpark> --repo o/r --pr N
//    [--holder ID] [--to ID] [--lease-minutes M] [--store <storage.json>]`
// `node cli/lib/cli/src/claim-step.js receiver --to <bot> [--store <storage.json>]`
// The claim operations a bot runs from a shell (docs/CLAIM.md, docs/HANDOFF.md), printed as JSON.
// The holder is --holder, else LOOMWRIGHT_CLAIM_HOLDER. Exit 0 on success, 1 on a refusal, 2 on
// bad arguments or a GitHub error. A take that removed `loomwright:parked`, and unpark, append a
// `parked-pickup` line to the handoff log (cli/src/log-writer.ts; beside the --store file when one
// is given, for tests), which the Work panel reads.
//
// `receiver` reads only the handoff receivers mirror (src/receivers.ts) and prints
// {"v":1,"receiver","accepting","reason","since"}: exit 0 accepting, 11 not accepting, 20 unknown.
// It builds no GitHub client and writes nothing. `handover --to pr-merge` asks the same first and
// refuses `not-accepting` (exit 11, or 20 when unknown) before any GitHub call.
import { ghClient, ghRunner } from '../../src/gh'
import { claimExitCode, claimStep, parseClaimArgs, receiverStep } from './claim-step-core'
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
  let args: ReturnType<typeof parseClaimArgs>
  try {
    args = parseClaimArgs(process.argv.slice(2), process.env)
  } catch (error) {
    process.stderr.write(`claim-step: ${(error as Error).message}\n`)
    process.exitCode = 2
    return
  }
  const receivers = () => receiversMirrorRead(args.store, process.env)
  if (args.op === 'receiver') {
    const answer = receiverStep(args, receivers)
    process.stdout.write(`${JSON.stringify(answer.status, null, 2)}\n`)
    process.exitCode = answer.exit
    return
  }
  try {
    const github = ghClient(ghRunner(process.env.LOOMWRIGHT_CLAIM_GH || undefined))
    const result = await claimStep(args, { github, now: () => Date.now(), log: fileLogWriter(storeLogFile(args.store)), receivers })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = claimExitCode(result)
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String((error as Error).message).split('\n')[0] })}\n`)
    process.exitCode = 2
  }
}

void main()
