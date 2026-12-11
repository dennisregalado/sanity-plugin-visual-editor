declare module 'cloudflare:workers' {
  export class DurableObject<Env = unknown> {
    protected readonly ctx: {
      readonly id: {readonly name?: string; toString(): string}
      waitUntil(promise: Promise<unknown>): void
      readonly storage: import('./store').HubStorage
    }
    protected readonly env: Env
    constructor(ctx: unknown, env: Env)
  }
}

declare class WebSocketPair {
  0: WebSocket
  1: WebSocket
}
