// The Node builtins the Claude Code hook uses beyond src/node-shim.d.ts, typed narrowly (no
// @types/node). Ambient module declarations merge with that file's.
declare module 'node:fs' {
  export function readFileSync(path: string | number, encoding: 'utf8'): string
  export function writeFileSync(path: string, data: string, options?: { mode?: number }): void
  export function appendFileSync(path: string, data: string): void
  export function mkdirSync(path: string, options?: { recursive?: boolean; mode?: number }): unknown
  export function renameSync(from: string, to: string): void
  export function existsSync(path: string): boolean
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
}
declare module 'node:os' {
  export function tmpdir(): string
  export function homedir(): string
}
declare module 'node:child_process' {
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { input?: string; env?: Record<string, string | undefined>; encoding: 'utf8'; timeout?: number; cwd?: string }
  ): { status: number | null; stdout: string; stderr: string; error?: Error }
}
declare module 'node:fs' {
  export function realpathSync(path: string): string
  export function readdirSync(path: string): string[]
}
declare module 'node:os' {
  export function platform(): string
}
declare module 'node:fs' {
  export function symlinkSync(target: string, path: string): void
}
