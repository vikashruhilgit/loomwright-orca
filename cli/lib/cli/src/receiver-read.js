"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.receiversMirrorRead = receiversMirrorRead;
// Reads the handoff receivers mirror (src/receivers.ts) for claim-step and handoff-step: from the
// store folder src/store-path.ts resolves, or beside claim-step's `--store <storage.json>` (tests).
// Read-only: it never makes a folder or writes a file.
const node_fs_1 = require("node:fs");
const receivers_1 = require("../../src/receivers");
const store_path_1 = require("../../src/store-path");
const nodeFs = { exists: node_fs_1.existsSync, read: (path) => (0, node_fs_1.readFileSync)(path, 'utf8') };
function receiversMirrorRead(storeOverride, env, fs = nodeFs) {
    let dir;
    if (storeOverride) {
        const cut = storeOverride.replace(/\\/g, '/').lastIndexOf('/');
        dir = cut < 0 ? '.' : storeOverride.slice(0, cut);
    }
    else {
        const store = (0, store_path_1.resolveStoreOnDisk)(env);
        if (!store.ok)
            return { text: null, why: `plugin store unreadable: ${store.message}` };
        dir = store.dir;
    }
    const file = `${dir}/${receivers_1.RECEIVERS_FILE}`;
    if (!fs.exists(file))
        return { text: null, why: `no receivers mirror at ${file} (the plugin worker writes it on start: is this plugin version running in Orca?)` };
    try {
        return { text: fs.read(file), file };
    }
    catch (error) {
        return { text: null, why: `receivers mirror unreadable: ${String(error.message).split('\n')[0]}` };
    }
}
