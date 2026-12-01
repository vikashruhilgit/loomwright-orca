"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// `node cli/lib/cli/src/propose.js --repo o/r --fields '<json>' [--json]` (docs/PHONE-APPROVAL.md).
// Prints the item text for a project-setup proposal: the diff against the stored project, the
// canonical proposal JSON and its hash. Exit 0 with the text; 2 on bad arguments, refused fields,
// or a store that cannot be read. Read-only: storage.json of the store src/store-path.ts resolves
// (`--store <file>` reads another one, for tests); a store with no storage.json yet is empty.
const node_fs_1 = require("node:fs");
const store_path_1 = require("../../src/store-path");
const propose_core_1 = require("./propose-core");
function fail(message) {
    process.stderr.write(`propose: ${message}\n`);
    process.exitCode = 2;
}
function main() {
    let args;
    try {
        args = (0, propose_core_1.parseArgs)(process.argv.slice(2));
    }
    catch (error) {
        fail(`${error.message}\n${propose_core_1.USAGE}`);
        return;
    }
    let fieldsText;
    try {
        fieldsText = args.fields ?? (0, node_fs_1.readFileSync)(args.fieldsFile === '-' ? 0 : args.fieldsFile, 'utf8');
    }
    catch (error) {
        fail(`cannot read ${args.fieldsFile}: ${String(error.message).split('\n')[0]}`);
        return;
    }
    let file;
    if (args.store)
        file = args.store;
    else {
        const r = (0, store_path_1.resolveStoreOnDisk)(process.env);
        if (!r.ok) {
            fail(`plugin store unreadable: ${r.message}`);
            return;
        }
        file = r.file;
    }
    let store = {};
    try {
        if ((0, node_fs_1.existsSync)(file))
            store = JSON.parse((0, node_fs_1.readFileSync)(file, 'utf8'));
    }
    catch (error) {
        fail(`${file} unreadable: ${String(error.message).split('\n')[0]}`);
        return;
    }
    if (!store || typeof store !== 'object' || Array.isArray(store)) {
        fail(`${file} is not a JSON object`);
        return;
    }
    const result = (0, propose_core_1.propose)({ repo: args.repo, fieldsText, expiryHours: args.expiryHours }, store, Date.now());
    if (!result.ok) {
        if (args.json)
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        fail(`refused: ${result.problems.join('; ')}`);
        return;
    }
    process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.text}\n`);
}
main();
