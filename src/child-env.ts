// The environment for a CLI the plugin host starts (claude, gh, git, orca, bash). Orca's plugin
// host runs with a minimal env: ELECTRON_RUN_AS_NODE, PATH, HOME, TMPDIR, SSH_AUTH_SOCK,
// GIT_TERMINAL_PROMPT and its own IPC channel (NODE_CHANNEL_FD, NODE_CHANNEL_SERIALIZATION_MODE),
// and no USER, LOGNAME or SHELL. Claude Code finds its macOS Keychain login through $USER, so
// without it `claude -p` exits 1 with the result "Not logged in · Please run /login" (verified
// 2026-11-30; LOGNAME alone does not help). The host's IPC variables are not the child's: a child
// that inherits NODE_CHANNEL_FD treats that descriptor as its own parent channel.
import { userInfo } from 'node:os'

declare const process: { env: Record<string, string | undefined> }

/** The host's own variables, never passed to a child. */
export function isHostIpcVar(name: string): boolean {
  return name === 'ELECTRON_RUN_AS_NODE' || name.startsWith('NODE_CHANNEL_')
}

/** `env` without the host's IPC variables, with USER and LOGNAME set to `username` when missing or
 *  empty (an existing value is kept). Pure, for tests; `hostChildEnv` is the real one. */
export function childEnv(env: Record<string, string | undefined>, username: string | null): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [name, value] of Object.entries(env)) if (!isHostIpcVar(name)) out[name] = value
  if (username) {
    if (!out.USER) out.USER = username
    if (!out.LOGNAME) out.LOGNAME = username
  }
  return out
}

/** The current user's login name, or null when the OS cannot say. */
export function loginName(): string | null {
  try {
    return userInfo().username || null
  } catch {
    return null
  }
}

/** `childEnv` over this process's environment and the OS's login name. */
export function hostChildEnv(): Record<string, string | undefined> {
  return childEnv(process.env, loginName())
}
