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
