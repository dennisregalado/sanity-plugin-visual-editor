/** The few Node APIs the tests use (the repo has no `@types/node`). */
declare module 'node:v8' {
  export function serialize(value: unknown): Uint8Array
}
declare module 'node:fs' {
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options?: {recursive?: boolean; force?: boolean}): void
  export function readFileSync(path: URL | string, encoding: 'utf8'): string
}
declare module 'node:os' {
  export function tmpdir(): string
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare const process: {env: Record<string, string | undefined>}
