"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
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
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const gh_1 = require("../../src/gh");
const store_path_1 = require("../../src/store-path");
const merge_step_core_1 = require("./merge-step-core");
const log_writer_1 = require("./log-writer");
/** storage.json of the store src/store-path.ts resolves, or why there is none to read. */
function storeFile() {
    const r = (0, store_path_1.resolveStoreOnDisk)(process.env);
    return r.ok ? { file: r.file } : { error: r.message };
}
function readStore(file, override) {
    const source = override ? `${file} (--store override)` : file;
    try {
        return { source, json: JSON.parse((0, node_fs_1.readFileSync)(file, 'utf8')) };
    }
    catch (error) {
        return { source, error: String(error.message).split('\n')[0] };
    }
}
async function main() {
    let args;
    try {
        args = (0, merge_step_core_1.parseArgs)(process.argv.slice(2), process.env);
    }
    catch (error) {
        process.stderr.write(`merge-step: ${error.message}\n`);
        process.exitCode = 2;
        return;
    }
    const gh = (0, gh_1.ghRunner)(process.env.LOOMWRIGHT_CLAIM_GH || undefined);
    // Run gh outside any checkout, so `pr merge --delete-branch` touches only the remote.
    const run = (a) => gh(a, { cwd: (0, node_os_1.tmpdir)() });
    try {
        const result = await (0, merge_step_core_1.mergeStep)(args, {
            run,
            github: (0, gh_1.ghClient)(run),
            readStore: () => {
                if (args.store)
                    return readStore(args.store, true);
                const at = storeFile();
                return 'file' in at ? readStore(at.file, false) : { source: 'plugin store (unresolved)', error: at.error };
            },
            now: () => Date.now(),
            log: (0, log_writer_1.fileLogWriter)((0, log_writer_1.storeLogFile)(args.store))
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (result.applied && !result.applied.merged && result.applied.refused !== 'not-merge')
            process.exitCode = 1;
    }
    catch (error) {
        process.stdout.write(`${JSON.stringify({ repo: args.repo, pr: args.pr, error: String(error.message).split('\n')[0] })}\n`);
        process.exitCode = 2;
    }
}
void main();
