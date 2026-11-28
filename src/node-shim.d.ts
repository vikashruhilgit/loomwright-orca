// The two Node builtins the worker uses, typed narrowly so `tsc -p .` passes against Orca's
// typings without pulling in @types/node (the plugin has no package.json or node_modules).
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { cwd?: string; timeout?: number; maxBuffer?: number },
    callback: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void
  ): unknown
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readdirSync(path: string): string[]
}
declare module 'node:os' {
  export function hostname(): string
  export function homedir(): string
  export function platform(): string
}
