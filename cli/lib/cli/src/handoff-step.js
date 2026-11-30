"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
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
const gh_1 = require("../../src/gh");
const orca_cli_1 = require("../../src/orca-cli");
const node_os_1 = require("node:os");
const handoff_step_core_1 = require("./handoff-step-core");
const log_writer_1 = require("./log-writer");
const receiver_read_1 = require("./receiver-read");
async function main() {
    let args;
    try {
        args = (0, handoff_step_core_1.parseHandoffArgs)(process.argv.slice(2), process.env);
    }
    catch (error) {
        process.stderr.write(`handoff-step: ${error.message}\n`);
        process.exitCode = 2;
        return;
    }
    const gh = (0, gh_1.ghRunner)(process.env.LOOMWRIGHT_CLAIM_GH || undefined);
    const run = (a) => gh(a, { cwd: (0, node_os_1.tmpdir)() });
    try {
        const result = await (0, handoff_step_core_1.handoffStep)(args, {
            run,
            github: (0, gh_1.ghClient)(run),
            send: (0, handoff_step_core_1.orcaSender)((0, orca_cli_1.orcaCli)(process.env.LOOMWRIGHT_ORCA_BIN || undefined)),
            now: () => Date.now(),
            log: (0, log_writer_1.fileLogWriter)((0, log_writer_1.storeLogFile)()),
            receivers: () => (0, receiver_read_1.receiversMirrorRead)(null, process.env)
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (!result.ok)
            process.exitCode = 1;
    }
    catch (error) {
        process.stdout.write(`${JSON.stringify({ ok: false, repo: args.repo, pr: args.pr, error: String(error.message).split('\n')[0] })}\n`);
        process.exitCode = 2;
    }
}
void main();
