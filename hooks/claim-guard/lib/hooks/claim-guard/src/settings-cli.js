"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// `node settings-cli.js <install|uninstall> <settings.json> [<node> <main.js>]`: prints what the
// settings file would become. Never writes; install.sh diffs and writes it. Exit 10: nothing
// would change (compared as JSON, so a file formatted differently is not rewritten for nothing).
// Install adds two entries: the PreToolUse claim guard (main.js) and the daily usage budget's
// UserPromptSubmit gate (budget-prompt.js beside it); uninstall removes both.
const node_fs_1 = require("node:fs");
const settings_1 = require("./settings");
const [mode, file, node, script] = process.argv.slice(2);
try {
    const current = (0, settings_1.parseSettings)((0, node_fs_1.existsSync)(file) ? (0, node_fs_1.readFileSync)(file, 'utf8') : '');
    let next;
    if (mode === 'install') {
        if (!node || !script)
            throw new Error('install needs <node> <main.js>');
        const prompt = `${script.slice(0, script.lastIndexOf('/') + 1)}budget-prompt.js`;
        if (!(0, node_fs_1.existsSync)(prompt))
            throw new Error(`missing ${prompt}; run hooks/claim-guard/build.sh`);
        next = (0, settings_1.addPromptHook)((0, settings_1.addHook)(current, (0, settings_1.hookCommand)(node, script)), (0, settings_1.promptHookCommand)(node, prompt));
    }
    else if (mode === 'uninstall') {
        next = (0, settings_1.removePromptHook)((0, settings_1.removeHook)(current));
    }
    else
        throw new Error(`unknown mode ${mode}`);
    process.stdout.write((0, settings_1.serialize)(next));
    if ((0, settings_1.serialize)(next) === (0, settings_1.serialize)(current))
        process.exitCode = 10;
}
catch (error) {
    process.stderr.write(`settings-cli: ${error.message}\n`);
    process.exitCode = 1;
}
