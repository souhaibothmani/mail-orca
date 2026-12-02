// The few Node built-ins the worker uses (it runs in Orca's Node plugin host). Types only, so the
// repo needs no @types/node.
interface Buffer extends Uint8Array {
  toString(encoding?: 'utf8' | 'base64' | 'latin1' | 'hex'): string
}
declare const Buffer: {
  from(data: string | Uint8Array, encoding?: 'utf8' | 'base64' | 'latin1'): Buffer
  byteLength(data: string): number
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Buffer
  export function createHash(algorithm: 'sha256'): { update(data: string): { digest(): Buffer } }
}

declare module 'node:http' {
  export interface IncomingMessage {
    url?: string
  }
  export interface ServerResponse {
    writeHead(status: number, headers?: Record<string, string>): ServerResponse
    end(body?: string): void
  }
  export interface Server {
    listen(port: number, host: string, done: () => void): Server
    once(event: 'error', listener: (error: Error) => void): Server
    address(): { port: number } | string | null
    close(): void
    unref(): Server
  }
  export function createServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Server
}

declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { timeout?: number; maxBuffer?: number },
    done: (error: (Error & { code?: number | string; killed?: boolean; signal?: string | null }) | null, stdout: string, stderr: string) => void
  ): unknown
}

declare const process: { platform: string }
