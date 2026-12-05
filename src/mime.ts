// Mail text in and out: addresses, encoded headers, the raw message Gmail sends, reply quoting.
// No `orca` and no network here, so the tests run it alone.
import type { MailFull, Person } from './protocol'

/** "Ann <ann@x.com>, bob@y.com" -> people. Commas inside quotes stay in the name. */
export function parseAddresses(value: string | null | undefined): Person[] {
  if (!value) return []
  const out: Person[] = []
  let part = ''
  let quoted = false
  let angle = false
  const flush = () => {
    const p = parseAddress(part)
    if (p) out.push(p)
    part = ''
  }
  for (const ch of value) {
    if (ch === '"') quoted = !quoted
    else if (ch === '<' && !quoted) angle = true
    else if (ch === '>' && !quoted) angle = false
    if ((ch === ',' || ch === ';') && !quoted && !angle) flush()
    else part += ch
  }
  flush()
  return out
}

function parseAddress(raw: string): Person | null {
  const s = raw.trim()
  if (!s) return null
  const m = /^(.*?)\s*<([^<>]+)>\s*$/.exec(s)
  if (m) {
    const name = decodeHeader(m[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1'))
    return { name, email: m[2].trim() }
  }
  return { name: '', email: s.replace(/^<|>$/g, '') }
}

/** For the composer and for headers: Name <email>, or just the email. */
export function formatPerson(p: Person): string {
  if (!p.name || p.name === p.email) return p.email
  const name = /[",;<>@()]/.test(p.name) ? `"${p.name.replace(/(["\\])/g, '\\$1')}"` : p.name
  return `${name} <${p.email}>`
}

/** The addresses a composer field holds, checked: the bad ones come back apart. */
export function splitRecipients(value: string): { people: Person[]; bad: string[] } {
  const people = parseAddresses(value)
  const bad = people.filter((p) => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(p.email)).map((p) => p.email)
  return { people: people.filter((p) => !bad.includes(p.email)), bad }
}

/** RFC 2047 words (=?UTF-8?B?…?= and =?…?Q?…?=) back to text. */
export function decodeHeader(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (whole, charset: string, enc: string, data: string) => {
      try {
        const bytes =
          enc.toUpperCase() === 'B'
            ? Buffer.from(data, 'base64')
            : Buffer.from(
                data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))),
                'latin1'
              )
        return new TextDecoder(charset.toLowerCase() === 'utf8' ? 'utf-8' : charset).decode(bytes)
      } catch {
        return whole
      }
    })
}

/** A header value safe for the wire: plain ASCII as it is, anything else as =?UTF-8?B?…?=. */
export function encodeHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ')
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  // Whole characters per word, each word under 75 characters on the wire.
  const words: string[] = []
  let chunk = ''
  for (const ch of clean) {
    if (Buffer.byteLength(chunk + ch) > 45) {
      words.push(chunk)
      chunk = ''
    }
    chunk += ch
  }
  if (chunk) words.push(chunk)
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join(' ')
}

/** People for a header: an ASCII name quoted when it must be, any other name as encoded words. */
function encodePeople(people: Person[]): string {
  return people
    .map((p) => {
      if (!p.name || p.name === p.email) return p.email
      const ascii = /^[\x20-\x7e]*$/.test(p.name)
      return ascii ? formatPerson(p) : `${encodeHeader(p.name)} <${p.email}>`
    })
    .join(', ')
}

export type RawInput = {
  from: Person
  to: Person[]
  cc: Person[]
  subject: string
  text: string
  inReplyTo?: string | null
  references?: string | null
  date?: Date
}

/**
 * The References of a reply: the thread's ids plus the one it answers. Long threads keep the first
 * and the last 9 (as RFC 5322 allows), one id per folded line, so no line passes 998 characters.
 */
function references(before: string | null | undefined, parent: string): string {
  const ids = [...(before ?? '').matchAll(/<[^<>\s]+>/g)].map((m) => m[0])
  if (!ids.includes(parent)) ids.push(parent)
  const kept = ids.length > 10 ? [ids[0], ...ids.slice(-9)] : ids
  return kept.join('\r\n ')
}

/** A plain-text RFC 5322 message, UTF-8, base64 body; what Gmail's send and drafts take. */
export function buildRaw(input: RawInput): string {
  const headers = [
    `From: ${encodePeople([input.from])}`,
    input.to.length ? `To: ${encodePeople(input.to)}` : null,
    input.cc.length ? `Cc: ${encodePeople(input.cc)}` : null,
    `Subject: ${encodeHeader(input.subject)}`,
    `Date: ${(input.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`,
    input.inReplyTo ? `In-Reply-To: ${input.inReplyTo}` : null,
    input.inReplyTo ? `References: ${references(input.references, input.inReplyTo)}` : null,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64'
  ].filter((h): h is string => h !== null)
  const body = Buffer.from(input.text.replace(/\r?\n/g, '\r\n'))
    .toString('base64')
    .replace(/.{76}/g, '$&\r\n')
  return `${headers.join('\r\n')}\r\n\r\n${body}`
}

/** base64url for Gmail's `raw`. */
export const toBase64Url = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export const fromBase64Url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')

export function replySubject(subject: string): string {
  return /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`
}

/**
 * Who a reply goes to: Reply-To, else the sender. A reply to my own mail goes to its recipients.
 * `all` adds everyone else on To and Cc, never me twice.
 */
export function replyRecipients(mail: MailFull, me: string, all: boolean): { to: Person[]; cc: Person[] } {
  const mine = (p: Person) => p.email.toLowerCase() === me.toLowerCase()
  const fromMe = mine(mail.from)
  let to = fromMe ? mail.to : mail.replyTo.length ? mail.replyTo : [mail.from]
  let cc: Person[] = []
  if (all) {
    const seen = new Set(to.map((p) => p.email.toLowerCase()))
    for (const p of [...mail.to, ...mail.cc]) {
      const key = p.email.toLowerCase()
      if (mine(p) || seen.has(key)) continue
      seen.add(key)
      cc.push(p)
    }
  }
  to = to.filter((p) => !mine(p) || fromMe)
  if (to.length === 0 && cc.length) [to, cc] = [cc, []]
  return { to, cc }
}

/** The quoted original under a reply, as mail clients write it. */
export function quote(mail: MailFull, text: string): string {
  const when = new Date(mail.date).toUTCString()
  const who = mail.from.name ? `${mail.from.name} <${mail.from.email}>` : mail.from.email
  const quoted = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
  return `On ${when}, ${who} wrote:\n${quoted}`
}

/** HTML to readable plain text, for quoting an HTML-only mail in a reply. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---------- reading a raw message (Apple Mail gives the source) ----------

export type Parsed = {
  /** Header names in lower case; the first of each. */
  headers: Record<string, string>
  html: string | null
  text: string | null
  /** `cid`: the file's Content-ID, when it has one (an HTML body may show it inline). */
  files: { name: string; size: number; cid?: string }[]
  /** Parts inside the mail by Content-ID (no < >), for cid: images; only when asked for. */
  inline: Record<string, { type: string; base64: string; size: number }>
  /** The attached files' bytes, in the order of `files`; only when asked for. */
  fileData?: { type: string; base64: string }[]
}

/** Head and body of a message or part; folded header lines joined. */
function splitPart(raw: string): { headers: Record<string, string>; body: string } {
  // A part may start with its blank line: no headers, all body (RFC 2046).
  if (/^\r?\n/.test(raw)) return { headers: {}, body: raw.replace(/^\r?\n/, '') }
  const m = /\r?\n\r?\n/.exec(raw)
  const head = m ? raw.slice(0, m.index) : raw
  const body = m ? raw.slice(m.index + m[0].length) : ''
  const headers: Record<string, string> = {}
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    const name = line.slice(0, i).trim().toLowerCase()
    if (!(name in headers)) headers[name] = line.slice(i + 1).trim()
  }
  return { headers, body }
}

/** A parameter of a header value: boundary, charset, name, filename (also RFC 2231 `name*=`). */
export function headerParam(value: string | undefined, name: string): string | null {
  if (!value) return null
  const ext = new RegExp(`(?:^|;)\\s*${name}\\*(?:0\\*)?=([^;]+)`, 'i').exec(value)
  if (ext) {
    const v = ext[1].trim().replace(/^"|"$/g, '')
    const m = /^([^']*)'[^']*'(.*)$/.exec(v)
    try {
      return m ? new TextDecoder(m[1] || 'utf-8').decode(percentBytes(m[2])) : decodeURIComponent(v)
    } catch {
      return v
    }
  }
  const plain = new RegExp(`(?:^|;)\\s*${name}=("([^"]*)"|[^;\\s]+)`, 'i').exec(value)
  return plain ? (plain[2] ?? plain[1]) : null
}

function percentBytes(s: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3))) {
      out.push(parseInt(s.slice(i + 1, i + 3), 16))
      i += 2
    } else out.push(s.charCodeAt(i) & 0xff)
  }
  return new Uint8Array(out)
}

/**
 * Quoted-printable to bytes. Characters above ASCII (the source was already text) go back as the
 * part's charset would have them: one byte for a latin charset, UTF-8 otherwise.
 */
function qpBytes(s: string, charset: string | null): Uint8Array {
  const oneByte = !!charset && /^(iso-8859-1|latin1|us-ascii|windows-1252|cp1252)$/i.test(charset)
  const clean = s.replace(/=\r?\n/g, '')
  const out: number[] = []
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (ch === '=' && /^[0-9a-f]{2}$/i.test(clean.slice(i + 1, i + 3))) {
      out.push(parseInt(clean.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      const code = clean.codePointAt(i) ?? 0
      if (code < 0x80 || (oneByte && code <= 0xff)) out.push(code)
      else {
        out.push(...Buffer.from(String.fromCodePoint(code)))
        if (code > 0xffff) i++
      }
    }
  }
  return new Uint8Array(out)
}

function decodeText(bytes: Uint8Array, charset: string | null): string {
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/** A part's body as bytes (base64, quoted-printable) or as the text it already is (7bit, 8bit). */
function partBody(body: string, encoding: string, charset: string | null): { bytes: Uint8Array | null; text: string } {
  const e = encoding.toLowerCase()
  if (e === 'base64') return { bytes: Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64'), text: '' }
  if (e === 'quoted-printable') return { bytes: qpBytes(body, charset), text: '' }
  return { bytes: null, text: body }
}

/**
 * A whole raw message: its headers, the best HTML and plain text bodies, and the attached files.
 * Multipart is walked to any depth; an attached message (message/rfc822) is listed as a file.
 */
export function parseMessage(raw: string, options: { inline?: boolean; files?: boolean } = {}): Parsed {
  const top = splitPart(raw)
  const out: Parsed = { headers: top.headers, html: null, text: null, files: [], inline: {}, ...(options.files ? { fileData: [] } : {}) }
  const walk = (part: { headers: Record<string, string>; body: string }, depth: number) => {
    const ct = part.headers['content-type'] ?? 'text/plain'
    const type = ct.split(';')[0].trim().toLowerCase()
    if (type.startsWith('multipart/') && depth < 20) {
      const boundary = headerParam(ct, 'boundary')
      if (!boundary) return
      const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const pieces = part.body.split(new RegExp(`^--${esc}(?:--)?[ \\t]*\\r?$`, 'm'))
      // pieces[0] is the preamble; the last one is the epilogue only when the closing boundary is
      // there (a cut message keeps its last part).
      const closed = new RegExp(`^--${esc}--`, 'm').test(part.body)
      // The line break before a boundary belongs to the boundary, not to the part.
      for (const piece of pieces.slice(1, closed ? -1 : undefined)) walk(splitPart(piece.replace(/^\r?\n/, '').replace(/\r?\n$/, '')), depth + 1)
      return
    }
    const disposition = part.headers['content-disposition'] ?? ''
    const rawName = headerParam(disposition, 'filename') ?? headerParam(ct, 'name')
    const body = partBody(part.body, part.headers['content-transfer-encoding'] ?? '7bit', headerParam(ct, 'charset'))
    const size = body.bytes ? body.bytes.length : Buffer.byteLength(body.text)
    const cid = (part.headers['content-id'] ?? '').replace(/^\s*<|>\s*$/g, '').trim()
    // Any type: some senders mark images application/octet-stream; the bytes decide later.
    if (options.inline && cid && body.bytes) out.inline[cid] = { type, base64: Buffer.from(body.bytes).toString('base64'), size: body.bytes.length }
    const attached = /^\s*attachment/i.test(disposition) || type === 'message/rfc822'
    if (rawName || attached) {
      out.files.push({ name: rawName ? decodeHeader(rawName) : type === 'message/rfc822' ? 'message.eml' : 'file', size, ...(cid ? { cid } : {}) })
      out.fileData?.push({ type, base64: Buffer.from(body.bytes ?? Buffer.from(body.text, 'utf8')).toString('base64') })
      return
    }
    if (type !== 'text/html' && type !== 'text/plain') return
    const text = body.bytes ? decodeText(body.bytes, headerParam(ct, 'charset')) : body.text
    if (type === 'text/html' && out.html === null) out.html = text
    if (type === 'text/plain' && out.text === null) out.text = text
  }
  walk(top, 0)
  return out
}
