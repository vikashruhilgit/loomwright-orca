"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// `node cli/lib/cli/src/pin-request.js [--device <id>] [--json]` (docs/PHONE-APPROVAL.md "First
// device from the phone"). Prints the item text for the one-time phone pin request: the canonical
// request JSON and its code. Exit 0 with the text; 2 on bad arguments, when the path is closed (a
// device is pinned), or a store that cannot be read. Read-only: storage.json of the store
// src/store-path.ts resolves (`--store <file>` reads another one, for tests).
const node_fs_1 = require("node:fs");
const store_path_1 = require("../../src/store-path");
const pin_request_core_1 = require("./pin-request-core");
function fail(message) {
    process.stderr.write(`pin-request: ${message}\n`);
    process.exitCode = 2;
}
function main() {
    let args;
    try {
        args = (0, pin_request_core_1.parseArgs)(process.argv.slice(2));
    }
    catch (error) {
        fail(`${error.message}\n${pin_request_core_1.USAGE}`);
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
    const result = (0, pin_request_core_1.pinRequest)({ device: args.device }, store, Date.now());
    if (!result.ok) {
        if (args.json)
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        fail(`refused: ${result.problems.join('; ')}`);
        return;
    }
    process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${result.text}\n`);
}
main();
