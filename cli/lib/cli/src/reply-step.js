"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// `node cli/lib/cli/src/reply-step.js --body-file <file|-> --repo o/r --pr N --dev-bot BOT
//    [--project P] [--round R] [--item N] [--worktree <selector>] [--checkout <path>]`
// Parses pr-merge's reply to a handoff, checks it against GitHub (read-only) and prints the dev
// bot's close-out checklist as JSON (reply-step-core.ts, docs/HANDOFF.md §2). Writes nothing to
// GitHub; appends the reply to the plugin's handoff log for the Work panel (cli/src/log-writer.ts).
// Exit 0 when GitHub agrees with the reply; 1 when it does not (do not close out: the steps say
// what to tell the owner); 2 on a body that is not a pr-merge reply, bad arguments, or a failed read.
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const gh_1 = require("../../src/gh");
const log_writer_1 = require("./log-writer");
const reply_step_core_1 = require("./reply-step-core");
async function main() {
    let args;
    try {
        args = (0, reply_step_core_1.parseReplyArgs)(process.argv.slice(2), process.env, (path) => (0, node_fs_1.readFileSync)(path === '-' ? 0 : path, 'utf8'));
    }
    catch (error) {
        process.stderr.write(`reply-step: ${error.message}\n`);
        process.exitCode = 2;
        return;
    }
    const gh = (0, gh_1.ghRunner)(process.env.LOOMWRIGHT_CLAIM_GH || undefined);
    const run = (a) => gh(a, { cwd: (0, node_os_1.tmpdir)() });
    try {
        const result = await (0, reply_step_core_1.replyStep)(args, { run, github: (0, gh_1.ghClient)(run), now: () => Date.now(), cliDir: __dirname, log: (0, log_writer_1.fileLogWriter)((0, log_writer_1.storeLogFile)()) });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (!result.verified)
            process.exitCode = 1;
    }
    catch (error) {
        process.stdout.write(`${JSON.stringify({ repo: args.repo, pr: args.pr, error: String(error.message).split('\n')[0] })}\n`);
        process.exitCode = 2;
    }
}
void main();
