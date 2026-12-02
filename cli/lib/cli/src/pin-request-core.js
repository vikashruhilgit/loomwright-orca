"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.USAGE = void 0;
exports.parseArgs = parseArgs;
exports.pinRequest = pinRequest;
// `pin-request` (docs/PHONE-APPROVAL.md "First device from the phone"): a bot or Tony turns a
// request to pin the owner's first device into the item text he answers from the phone.
// Read-only on the store: it reads storage.json to refuse early when the path is closed, and
// writes nothing anywhere. The plugin worker pins only on the owner's own answer "Pin <code>",
// from a device on the frozen list, while no device is pinned.
const pin_request_1 = require("../../src/pin-request");
exports.USAGE = 'usage: pin-request [--device <orca device id>] [--store <storage.json>] [--json]\n' +
    '  Prints the item text for a one-time "pin this device" question (24 h expiry); writes nothing.\n' +
    '  --device: only that device may answer, and it is the one pinned. Without it, the device that answers pins itself.';
function parseArgs(argv) {
    const out = { device: null, store: null, json: false };
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        const value = () => {
            const v = argv[++i];
            if (v === undefined)
                throw new Error(`${flag} needs a value`);
            return v;
        };
        if (flag === '--device')
            out.device = value();
        else if (flag === '--store')
            out.store = value();
        else if (flag === '--json')
            out.json = true;
        else
            throw new Error(`unknown argument ${flag}`);
    }
    return out;
}
function obj(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function pinRequest(args, store, now, nonce) {
    const pins = obj(store[pin_request_1.PINNED_KEY]).devices;
    if ((Array.isArray(pins) && pins.length > 0) || obj(store[pin_request_1.BOOTSTRAP_KEY]).closed === true)
        return { ok: false, problems: [pin_request_1.PIN_CLOSED] };
    const rawFrozen = store[pin_request_1.FROZEN_KEY];
    const frozen = rawFrozen && typeof rawFrozen === 'object' ? (Array.isArray(obj(rawFrozen).devices) ? obj(rawFrozen).devices.filter(pin_request_1.isDeviceId) : []) : null;
    if (frozen && frozen.length === 0)
        return { ok: false, problems: ['no owner device is on the frozen list: pin a device in the Projects panel'] };
    if (args.device !== null) {
        if (!(0, pin_request_1.isDeviceId)(args.device))
            return { ok: false, problems: ['--device must be an Orca device id'] };
        if (frozen && !frozen.includes(args.device))
            return { ok: false, problems: [`device ${args.device} is not on the frozen list (${frozen.join(', ')})`] };
    }
    const made = (0, pin_request_1.newPinRequest)({ now, ...(args.device ? { device: args.device } : {}), ...(nonce ? { nonce } : {}) });
    if (!made.ok)
        return made;
    const options = [(0, pin_request_1.pinLabel)(made.code), pin_request_1.DECLINE_LABEL];
    return {
        ok: true,
        v: 1,
        code: made.code,
        request: made.request,
        text: made.text,
        ask: { prompt: pin_request_1.PIN_PROMPT, options },
        frozen,
        command: `orca bot item set <item> --status needs-you --comment-file <file with the text> --ask "${pin_request_1.PIN_PROMPT}" --option "${options[0]}" --option "${options[1]}"`
    };
}
