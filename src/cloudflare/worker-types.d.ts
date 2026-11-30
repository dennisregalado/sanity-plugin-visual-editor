declare module 'cloudflare:workers' {
  export class DurableObject<Env = unknown> {
    protected readonly ctx: {
      readonly id: {readonly name?: string; toString(): string}
      waitUntil(promise: Promise<unknown>): void
    }
    protected readonly env: Env
    constructor(ctx: unknown, env: Env)
  }
  export class WorkerEntrypoint<Env = unknown> {
    protected readonly env: Env
    constructor(ctx: unknown, env: Env)
  }
}

declare class WebSocketPair {
  0: WebSocket
  1: WebSocket
}
