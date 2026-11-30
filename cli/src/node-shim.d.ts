// The Node builtins the bot CLIs use beyond src/node-shim.d.ts and the hook's shim, typed
// narrowly (no @types/node). Ambient module declarations merge with those files'.
declare module 'node:os' {
  export function platform(): string
}
// The budget CLI (cli/src/budget.ts): transcript modification times for attribution.
declare module 'node:fs' {
  export function statSync(path: string): { mtimeMs: number }
}
