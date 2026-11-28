// `node cli/lib/cli/src/reply-step.js --body-file <file|-> --repo o/r --pr N --dev-bot BOT
//    [--project P] [--round R] [--item N] [--worktree <selector>] [--checkout <path>]`
// Parses pr-merge's reply to a handoff, checks it against GitHub (read-only) and prints the dev
// bot's close-out checklist as JSON (reply-step-core.ts, docs/HANDOFF.md §2). Writes nothing to
// GitHub; appends the reply to the plugin's handoff log for the Work panel (cli/src/log-writer.ts).
// Exit 0 when GitHub agrees with the reply; 1 when it does not (do not close out: the steps say
// what to tell the owner); 2 on a body that is not a pr-merge reply, bad arguments, or a failed read.
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { ghClient, ghRunner, type GhRunner } from '../../src/gh'
import { fileLogWriter, storeLogFile } from './log-writer'
import { parseReplyArgs, replyStep } from './reply-step-core'

declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  stdout: { write(text: string): void }
  stderr: { write(text: string): void }
  exitCode?: number
}
declare const __dirname: string

async function main(): Promise<void> {
  let args: ReturnType<typeof parseReplyArgs>
  try {
    args = parseReplyArgs(process.argv.slice(2), process.env, (path) => readFileSync(path === '-' ? 0 : path, 'utf8'))
  } catch (error) {
    process.stderr.write(`reply-step: ${(error as Error).message}\n`)
    process.exitCode = 2
    return
  }
  const gh = ghRunner(process.env.LOOMWRIGHT_CLAIM_GH || undefined)
  const run: GhRunner = (a) => gh(a, { cwd: tmpdir() })
  try {
    const result = await replyStep(args, { run, github: ghClient(run), now: () => Date.now(), cliDir: __dirname, log: fileLogWriter(storeLogFile()) })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.verified) process.exitCode = 1
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ repo: args.repo, pr: args.pr, error: String((error as Error).message).split('\n')[0] })}\n`)
    process.exitCode = 2
  }
}

void main()
