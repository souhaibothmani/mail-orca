// The few Node built-ins the worker uses (it runs in Orca's Node plugin host). Types only, so the
// repo needs no @types/node.
interface Buffer extends Uint8Array {
  toString(encoding?: 'utf8' | 'base64' | 'latin1' | 'hex'): string
}
declare const Buffer: {
  from(data: string | Uint8Array, encoding?: 'utf8' | 'base64' | 'latin1'): Buffer
  byteLength(data: string): number
  concat(chunks: Uint8Array[]): Buffer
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
  export const get: NodeGet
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

declare module 'node:dns' {
  export const promises: { lookup(host: string, options: { all: true }): Promise<{ address: string; family: number }[]> }
}

interface NodeIncoming {
  statusCode?: number
  headers: Record<string, string | string[] | undefined>
  on(event: 'data', listener: (chunk: Uint8Array) => void): void
  on(event: 'end' | 'error' | 'close', listener: () => void): void
  resume(): void
  destroy(): void
}

interface NodeClientRequest {
  on(event: 'timeout', listener: () => void): void
  on(event: 'error', listener: (error: Error) => void): void
  destroy(error?: Error): void
}

type NodeGet = (
  url: URL,
  options: { lookup: unknown; timeout: number; headers: Record<string, string> },
  done: (res: NodeIncoming) => void
) => NodeClientRequest

declare module 'node:https' {
  export const get: NodeGet
}

declare module 'node:fs' {
  export const constants: { X_OK: number }
  export const promises: { access(path: string, mode: number): Promise<void> }
  export function mkdtempSync(prefix: string): string
  export function writeFileSync(path: string, data: string): void
  export function chmodSync(path: string, mode: number): void
  export function rmSync(path: string, options: { recursive: boolean; force: boolean }): void
}

declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string
}

declare module 'node:child_process' {
  export function spawn(
    file: string,
    args: string[],
    options: { stdio: ['ignore', 'pipe', 'ignore'] }
  ): {
    stdout: { on(event: 'data', listener: (chunk: Uint8Array) => void): void } | null
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'close', listener: (code: number | null) => void): void
    kill(): void
  }
}

declare module 'node:os' {
  export function tmpdir(): string
}

declare module 'node:child_process' {
  /** clip.ts: text on stdin, the answer on stdout. */
  export function spawn(
    file: string,
    args: string[],
    options: { stdio: ['pipe', 'pipe', 'ignore'] }
  ): {
    stdin: { end(data: string): void; on(event: 'error', listener: (error: Error) => void): void } | null
    stdout: { on(event: 'data', listener: (chunk: unknown) => void): void } | null
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'close', listener: (code: number | null) => void): void
    kill(): void
  }
}

declare module 'node:fs/promises' {
  export function mkdir(path: string, options: { recursive: boolean; mode?: number }): Promise<string | undefined>
  export function writeFile(path: string, data: Uint8Array | string, options?: { mode?: number }): Promise<void>
  export function readdir(path: string): Promise<string[]>
  export function rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>
  export function stat(path: string): Promise<{ mtimeMs: number }>
}

declare module 'node:path' {
  export function join(...parts: string[]): string
}
