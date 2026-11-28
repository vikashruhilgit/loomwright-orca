// The Node builtins the bot CLIs use beyond src/node-shim.d.ts and the hook's shim, typed
// narrowly (no @types/node). Ambient module declarations merge with those files'.
declare module 'node:os' {
  export function platform(): string
}
