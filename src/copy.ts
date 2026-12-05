// "Copy mail": the text put on the clipboard, and which attached files go with it. Pure, so the
// worker and the tests share it.
import { htmlToText } from './mime'
import type { MailFull, Person } from './protocol'

/** The files copied with a mail: at most this many, and this many bytes together. */
export const COPY_MAX_FILES = 20
export const COPY_MAX_BYTES = 100 * 1024 * 1024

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

/** An attribution line before a quoted reply: "On … wrote:", "Il … ha scritto:", and the like. */
const ATTRIBUTION =
  /^\s*(On .{4,200}wrote:|Il .{4,200}ha scritto:|Le .{4,200}a écrit ?:|Am .{4,200}schrieb .{1,100}:|El .{4,200}escribió:|Op .{4,200}schreef .{1,100}:)\s*$/i
/** Where a top-posted original starts (Outlook writes no ">" marks). */
const ORIGINAL = /^\s*-{2,}\s*(Original Message|Messaggio originale|Message d'origine|Ursprüngliche Nachricht|Mensaje original)\s*-{2,}\s*$/i
/** Outlook's line of underscores counts only when the original's header follows it. */
const UNDERSCORES = /^\s*_{10,}\s*$/
const HEADER_LINE = /^\s*\**\s*(From|Da|De|Von|Van|Från|Fra|Od)\s*:/i

/**
 * A reply's own words: the quoted history under it left out (it is already in the conversation,
 * message by message). Lines starting with ">", the "On … wrote:" line before them, and anything
 * after an "Original Message" line or a long line of underscores (Outlook) go.
 */
export function withoutQuote(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (ORIGINAL.test(line)) break
    if (UNDERSCORES.test(line)) {
      let j = i + 1
      while (j < lines.length && !lines[j].trim()) j++
      if (j < lines.length && HEADER_LINE.test(lines[j])) break
    }
    if (/^\s*>/.test(line)) continue
    // The attribution, also folded over two lines, when quoted lines follow.
    const nextQuoted = (j: number) => {
      while (j < lines.length && !lines[j].trim()) j++
      return j < lines.length && /^\s*>/.test(lines[j])
    }
    if (ATTRIBUTION.test(line) && nextQuoted(i + 1)) continue
    if (i + 1 < lines.length && ATTRIBUTION.test(`${line} ${lines[i + 1]}`) && nextQuoted(i + 2)) {
      i++
      continue
    }
    out.push(line)
  }
  const kept = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // Nothing of its own (a bare forward): the whole text stays.
  return kept || text.trim()
}

/** Where the quoted original starts in a reply's HTML: Outlook's, Gmail's and Apple Mail's markers. */
const QUOTE_HTML = /<div[^>]*\bid=["']?(divRplyFwdMsg|appendonsend)\b|<div[^>]*\bclass=["'][^"']*\bgmail_quote\b/i
/** Apple Mail's quoted parts: only they go (an answer may sit between two of them). */
const CITE_HTML = /<blockquote[^>]*\btype=["']?cite\b[^>]*>[\s\S]*?<\/blockquote>/gi

/** A reply's HTML without the quoted original under it (the HTML has no ">" lines to find). */
export function ownHtml(html: string): string {
  const m = QUOTE_HTML.exec(html)
  const cut = m && m.index > 0 ? html.slice(0, m.index) : html
  const own = cut.replace(CITE_HTML, '')
  return own.replace(/<[^>]*>|&nbsp;|\s/g, '') ? own : cut
}

/** Fw:, Fwd:, I: (Italian), WG:, TR:, RV:: a forward, whose quoted part is the point of it. */
export const isForward = (subject: string) => /^\s*(fw|fwd|i|wg|tr|rv|vs)\s*(\[\d+\])?\s*:/i.test(subject ?? '')

/** A message's own words in a conversation: its quoted history left out, unless it is a forward. */
export function ownText(mail: Pick<MailFull, 'subject' | 'html' | 'text'>): string {
  if (isForward(mail.subject)) return bodyText(mail)
  const text = (mail.text ?? '').replace(/\r\n?/g, '\n').trim()
  if (text) return withoutQuote(text)
  return mail.html ? withoutQuote(htmlToText(ownHtml(mail.html))) : ''
}

/** One message of a conversation to copy: the mail and the names of its attached files. */
export type ThreadPart = { mail: Pick<MailFull, 'subject' | 'from' | 'to' | 'cc' | 'date' | 'html' | 'text'>; files: string[] }

/**
 * A whole conversation as text, oldest first: a first line with the subject and the count, then
 * each message as `mailText` makes it (its quoted history left out), with a line between them.
 * One message alone is `mailText` itself.
 */
export function threadText(parts: ThreadPart[], missing = 0): string {
  if (parts.length === 1 && !missing) return mailText(parts[0].mail, parts[0].files)
  const first = parts[0]?.mail.subject || '(no subject)'
  const count = parts.length + missing
  const head = `Conversation: ${first} (${count} messages${missing ? `, ${missing} could not be read and ${missing > 1 ? 'are' : 'is'} left out` : ''})`
  const one = (p: ThreadPart) => mailText({ ...p.mail, text: ownText(p.mail), html: null }, p.files).trimEnd()
  return `${head}\n\n${parts.map(one).join('\n\n----------\n\n')}\n`
}
