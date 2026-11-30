"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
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
const gh_1 = require("../../src/gh");
const claim_step_core_1 = require("./claim-step-core");
const log_writer_1 = require("./log-writer");
const receiver_read_1 = require("./receiver-read");
async function main() {
    let args;
    try {
        args = (0, claim_step_core_1.parseClaimArgs)(process.argv.slice(2), process.env);
    }
    catch (error) {
        process.stderr.write(`claim-step: ${error.message}\n`);
        process.exitCode = 2;
        return;
    }
    const receivers = () => (0, receiver_read_1.receiversMirrorRead)(args.store, process.env);
    if (args.op === 'receiver') {
        const answer = (0, claim_step_core_1.receiverStep)(args, receivers);
        process.stdout.write(`${JSON.stringify(answer.status, null, 2)}\n`);
        process.exitCode = answer.exit;
        return;
    }
    try {
        const github = (0, gh_1.ghClient)((0, gh_1.ghRunner)(process.env.LOOMWRIGHT_CLAIM_GH || undefined));
        const result = await (0, claim_step_core_1.claimStep)(args, { github, now: () => Date.now(), log: (0, log_writer_1.fileLogWriter)((0, log_writer_1.storeLogFile)(args.store)), receivers });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        process.exitCode = (0, claim_step_core_1.claimExitCode)(result);
    }
    catch (error) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: String(error.message).split('\n')[0] })}\n`);
        process.exitCode = 2;
    }
}
void main();
