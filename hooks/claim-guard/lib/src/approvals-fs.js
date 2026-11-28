"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.approvalsDir = approvalsDir;
exports.fsApprovalStore = fsApprovalStore;
exports.writeApproval = writeApproval;
// The file side of push approvals (src/policy.ts): `<plugin store>/push-approvals/`, read and
// consumed by both hooks, written by the worker when the owner presses "Approve one push".
const node_fs_1 = require("node:fs");
const policy_1 = require("./policy");
function approvalsDir(storeDir) {
    return `${storeDir.replace(/[\\/]+$/, '')}/${policy_1.APPROVALS_DIR}`;
}
function fsApprovalStore(dir) {
    return {
        list: () => (0, node_fs_1.readdirSync)(dir),
        read(name) {
            try {
                return (0, node_fs_1.readFileSync)(`${dir}/${name}`, 'utf8');
            }
            catch {
                return null;
            }
        },
        rename(from, to) {
            try {
                (0, node_fs_1.renameSync)(`${dir}/${from}`, `${dir}/${to}`);
                return true;
            }
            catch {
                return false;
            }
        },
        remove(name) {
            try {
                (0, node_fs_1.unlinkSync)(`${dir}/${name}`);
            }
            catch {
                // Already gone.
            }
        }
    };
}
/** Writes one approval file (the worker, for the owner's panel button). */
function writeApproval(dir, approval) {
    (0, node_fs_1.mkdirSync)(dir, { recursive: true, mode: 0o700 });
    const name = (0, policy_1.approvalFileName)(approval);
    const tmp = `${dir}/.${name}.tmp`;
    (0, node_fs_1.writeFileSync)(tmp, `${JSON.stringify(approval, null, 2)}\n`, { mode: 0o600 });
    (0, node_fs_1.renameSync)(tmp, `${dir}/${name}`);
    return `${dir}/${name}`;
}
