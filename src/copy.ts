// "Copy mail": the text put on the clipboard, and which attached files go with it. Pure, so the
// worker and the tests share it.
import { htmlToText } from './mime'
import type { MailFull, Person } from './protocol'

/** The files copied with a mail: at most this many, and this many bytes together. */
export const COPY_MAX_FILES = 20
export const COPY_MAX_BYTES = 25 * 1024 * 1024

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n: number) => String(n).padStart(2, '0')

/** "Fri 5 Dec 2026, 11:21", in this computer's time zone; '' when unknown. */
export function copyDate(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** "Name <email>", or the address alone. */
export const personLine = (p: Person) => (p.name && p.name !== p.email ? `${p.name} <${p.email}>` : p.email)

/** An attached file as `MailFull.files` lists it; `cid` when the mail can show it inside its HTML. */
export type CopyFile = { name: string; size: number; cid?: string }

/** A file the HTML body shows by its Content-ID: a picture of the body, not an attachment. */
export function isInline(file: CopyFile, html: string | null): boolean {
  if (!file.cid || !html) return false
  const h = html.toLowerCase()
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // The whole cid, not the start of a longer one (cid:1 is not cid:10).
  const named = (cid: string) => new RegExp(`cid:${esc(cid)}(?=["'\\s)>&]|$)`).test(h)
  const cid = file.cid.toLowerCase()
  return named(cid) || named(encodeURIComponent(cid).toLowerCase())
}

/**
 * Which files go on the clipboard (`take`, indexes of `files`) and which only by name (`skipped`:
 * over a limit). Inline pictures of the body are in neither. In order: a file that does not fit
 * is skipped, a smaller one after it may still fit.
 */
export function pickFiles(
  files: CopyFile[],
  html: string | null,
  limits: { maxFiles: number; maxBytes: number; perFile: number } = { maxFiles: COPY_MAX_FILES, maxBytes: COPY_MAX_BYTES, perFile: COPY_MAX_BYTES }
): { take: number[]; skipped: number[]; inline: number[] } {
  const take: number[] = []
  const skipped: number[] = []
  const inline: number[] = []
  let bytes = 0
  files.forEach((f, i) => {
    if (isInline(f, html)) return inline.push(i)
    const size = Math.max(0, f.size || 0)
    if (take.length >= limits.maxFiles || size > limits.perFile || bytes + size > limits.maxBytes) return skipped.push(i)
    bytes += size
    take.push(i)
  })
  return { take, skipped, inline }
}

/** The body as plain text: the text part when there is one, else the HTML made text (never HTML). */
export function bodyText(mail: Pick<MailFull, 'html' | 'text'>): string {
  const text = (mail.text ?? '').replace(/\r\n?/g, '\n').trim()
  if (text) return text
  return mail.html ? htmlToText(mail.html) : ''
}

/**
 * The whole mail as text:
 *   Subject / From / To / Cc (when any) / Date / Attachments (when any), a blank line, the body.
 * `files`: the names to list (inline pictures of the body left out).
 */
export function mailText(mail: Pick<MailFull, 'subject' | 'from' | 'to' | 'cc' | 'date' | 'html' | 'text'>, files: string[]): string {
  const lines = [
    `Subject: ${mail.subject || '(no subject)'}`,
    `From: ${personLine(mail.from)}`,
    `To: ${mail.to.map(personLine).join(', ')}`
  ]
  if (mail.cc.length) lines.push(`Cc: ${mail.cc.map(personLine).join(', ')}`)
  lines.push(`Date: ${copyDate(mail.date)}`)
  if (files.length) lines.push(`Attachments: ${files.join(', ')}`)
  const body = bodyText(mail)
  return body ? `${lines.join('\n')}\n\n${body}\n` : `${lines.join('\n')}\n`
}

/**
 * A file name of at most 200 UTF-8 bytes and 170 characters, its extension kept: disks take 255
 * bytes, and clip.ts cuts at 180 characters (and may add " 2").
 */
export function fitName(name: string, max = 200, chars = 170): string {
  const bytes = (s: string) => Buffer.byteLength(s)
  if (bytes(name) <= max && name.length <= chars) return name
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ''
  const kept = [...name.slice(0, name.length - ext.length)]
  const fits = () => {
    const s = kept.join('') + ext
    return bytes(s) <= max && s.length <= chars
  }
  while (kept.length && !fits()) kept.pop()
  return kept.join('') + ext
}
