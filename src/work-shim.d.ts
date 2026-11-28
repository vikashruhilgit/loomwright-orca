// The Node builtin the Work panel's worker side adds (reading the handoff log), typed narrowly like
// src/node-shim.d.ts. Ambient module declarations merge with that file's.
declare module 'node:fs' {
  export function readFileSync(path: string | number, encoding: 'utf8'): string
}
