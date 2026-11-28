// The file side of push approvals (src/policy.ts): `<plugin store>/push-approvals/`, read and
// consumed by both hooks, written by the worker when the owner presses "Approve one push".
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { APPROVALS_DIR, approvalFileName, type ApprovalStore, type PushApproval } from './policy'

export function approvalsDir(storeDir: string): string {
  return `${storeDir.replace(/[\\/]+$/, '')}/${APPROVALS_DIR}`
}

export function fsApprovalStore(dir: string): ApprovalStore {
  return {
    list: () => readdirSync(dir),
    read(name) {
      try {
        return readFileSync(`${dir}/${name}`, 'utf8')
      } catch {
        return null
      }
    },
    rename(from, to) {
      try {
        renameSync(`${dir}/${from}`, `${dir}/${to}`)
        return true
      } catch {
        return false
      }
    },
    remove(name) {
      try {
        unlinkSync(`${dir}/${name}`)
      } catch {
        // Already gone.
      }
    }
  }
}

/** Writes one approval file (the worker, for the owner's panel button). */
export function writeApproval(dir: string, approval: PushApproval): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const name = approvalFileName(approval)
  const tmp = `${dir}/.${name}.tmp`
  writeFileSync(tmp, `${JSON.stringify(approval, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, `${dir}/${name}`)
  return `${dir}/${name}`
}
