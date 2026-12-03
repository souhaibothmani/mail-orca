// Images of an open mail, for a panel frame that has no network: the worker downloads them and
// hands back data: URLs. Only real images, only from the public internet, and not too big.
//
// "Only the public internet" is checked where it counts: on every address the name resolves to,
// when the connection is made (Node's `lookup` hook). A name that points at 127.0.0.1, or that
// changes its answer between two lookups, never reaches the local network.

/**
 * Largest image shown: a newsletter's banner can be several MB. Past one answer's size (1 MiB) the
 * panel takes it in pieces (`mail.imagePiece`).
 */
export const MAX_IMAGE_BYTES = 8_000_000
/** All the images inside one mail (`cid:`) together, at most: a reply with many photos stays bounded. */
export const INLINE_IMAGE_BYTES = 30_000_000

const TYPES = new Set(['image/png', 'image/gif', 'image/jpeg', 'image/webp', 'image/bmp', 'image/avif'])

/** The image type of some bytes, by their first bytes (a server's Content-Type can be wrong). */
export function sniff(bytes: Uint8Array): string | null {
  const b = (i: number) => bytes[i]
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png'
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46) return 'image/gif'
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg'
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return 'image/webp'
  if (b(0) === 0x42 && b(1) === 0x4d) return 'image/bmp'
  // ISO box "ftyp" with an AVIF brand (still or sequence).
  if (b(4) === 0x66 && b(5) === 0x74 && b(6) === 0x79 && b(7) === 0x70 && b(8) === 0x61 && b(9) === 0x76 && b(10) === 0x69 && (b(11) === 0x66 || b(11) === 0x73)) return 'image/avif'
  return null
}

function v4Private(a: number, b: number): boolean {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
}

/** Whether a resolved IP address (v4 or v6) is on this machine or a private network. */
export function isPrivateAddress(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a)
  if (v4) return v4Private(Number(v4[1]), Number(v4[2]))
  if (!a.includes(':')) return true
  // IPv4 inside IPv6: ::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d, and their hex forms.
  const tail = /(?:^::(?:ffff:)?|^64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  if (tail) return isPrivateAddress(tail[1])
  const hex = /^(?:::(?:ffff:)?|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a)
  if (hex) {
    const hi = parseInt(hex[1], 16)
    return v4Private(hi >> 8, hi & 0xff)
  }
  return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith('64:ff9b:')
}

/**
 * A first look at the host as written: obvious local names and literal private addresses are
 * refused before any lookup. The address check at connection time is the one that counts.
 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true
  if (/^[\d.]+$/.test(h) || h.includes(':')) return isPrivateAddress(h)
  // One label (a machine on the local network) or a number in another base.
  return !h.includes('.') || /^0x[0-9a-f]+$/.test(h)
}

/**
 * A data: URL for bytes that really are one of the allowed image types; else null. The type comes
 * from the bytes, never from what the server or the mail declares (SVG and HTML stay out).
 */
export function toDataUrl(bytes: Uint8Array): string | null {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null
  const type = sniff(bytes)
  if (!type || !TYPES.has(type)) return null
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
}

/**
 * One answer of a server: status, the Location header, and the body read up to a cap. `read`
 * answers the bytes, 'big' past the cap, or null when the connection broke or timed out.
 */
export type Answer = { status: number; location: string | null; length: number; read(cap: number): Promise<Uint8Array | 'big' | null>; drop(): void }

/** A whole download (answer and body) takes at most this long: a slow drip cannot hold it. */
export const TOTAL_MS = 15_000

/** Makes one GET. Swapped in tests; the real one checks every resolved address (below). */
export type Transport = (url: URL) => Promise<Answer>

let transport: Transport | null = null
/** Tests use a fake server. */
export function useTransport(t: Transport | null): void {
  transport = t
}

type Resolve = (host: string) => Promise<{ address: string; family: number }[]>
type LookupDone = (err: Error | null, address?: unknown, family?: number) => void

/** What `lookup` answers the http module: refused when any address the name has is private. */
export function guardedLookup(resolve: Resolve): (host: string, options: { all?: boolean }, done: LookupDone) => void {
  return (host, options, done) => {
    resolve(host).then(
      (list) => {
        if (!list.length || list.some((x) => isPrivateAddress(x.address))) {
          done(Object.assign(new Error(`${host} is on a private network`), { code: 'PRIVATE' }))
          return
        }
        if (options.all) done(null, list)
        else done(null, list[0].address, list[0].family)
      },
      (e: Error) => done(e)
    )
  }
}

/** The real GET: node:http(s), a guarded lookup, no cookies, a neutral User-Agent, 10 s. */
const nodeTransport: Transport = async (url) => {
  const http = url.protocol === 'https:' ? await import('node:https') : await import('node:http')
  const dns = await import('node:dns')
  const lookup = guardedLookup((host) => dns.promises.lookup(host, { all: true }))
  return new Promise<Answer>((resolve, reject) => {
    const req = http.get(url, { lookup, timeout: 10_000, headers: { Accept: 'image/*', 'User-Agent': 'Mozilla/5.0 (Macintosh) OrcaMail/1' } }, (res) => {
      resolve({
        status: res.statusCode ?? 0,
        location: typeof res.headers.location === 'string' ? res.headers.location : null,
        length: Number(res.headers['content-length'] ?? 0),
        drop: () => {
          clearTimeout(total)
          res.resume()
        },
        read: (cap) =>
          new Promise((done) => {
            const chunks: Uint8Array[] = []
            let size = 0
            let settled = false
            const finish = (v: Uint8Array | 'big' | null) => {
              if (settled) return
              settled = true
              clearTimeout(total)
              done(v)
            }
            res.on('data', (c: Uint8Array) => {
              size += c.length
              if (size > cap) {
                res.destroy()
                finish('big')
              } else chunks.push(c)
            })
            res.on('end', () => finish(Buffer.concat(chunks)))
            res.on('error', () => finish(null))
            // Destroyed by the total timer, or closed early: a broken download, not an answer.
            res.on('close', () => finish(null))
          })
      })
    })
    // The idle timeout counts only silence; this one counts the whole download.
    const total = setTimeout(() => req.destroy(new Error('timed out')), TOTAL_MS)
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', (e) => {
      clearTimeout(total)
      reject(e)
    })
  })
}

/**
 * Downloads one image of a mail. `data` null with `final` true means "never" (not an image, too
 * big, private, gone); `final` false means "not now" (network, timeout, server error), so the
 * worker may try again later.
 */
export async function fetchImage(src: string): Promise<{ data: string | null; final: boolean }> {
  const never = { data: null, final: true }
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return never
  }
  const get = transport ?? nodeTransport
  // At most 3 redirects, each one checked again.
  for (let hop = 0; hop < 4; hop++) {
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || isPrivateHost(url.hostname)) return never
    let answer: Answer
    try {
      answer = await get(url)
    } catch (e) {
      return { data: null, final: (e as { code?: string }).code === 'PRIVATE' }
    }
    if (answer.status >= 300 && answer.status < 400) {
      answer.drop()
      if (!answer.location) return never
      try {
        url = new URL(answer.location, url)
      } catch {
        return never
      }
      continue
    }
    if (answer.status !== 200) {
      answer.drop()
      return { data: null, final: answer.status >= 400 && answer.status < 500 }
    }
    if (answer.length > MAX_IMAGE_BYTES) {
      answer.drop()
      return never
    }
    const bytes = await answer.read(MAX_IMAGE_BYTES)
    // A broken or timed-out body is "not now"; too big is "never".
    if (bytes === null) return { data: null, final: false }
    if (bytes === 'big') return never
    return { data: toDataUrl(bytes), final: true }
  }
  return never
}
