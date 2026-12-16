// Pure helpers of the panel: which mails show, in what order, and how dates and mailboxes read.
// No DOM and no `orca` here, so the tests run them in Node.

/** @typedef {import('../src/protocol').InboxData} InboxData */
/** @typedef {import('../src/protocol').MailSummary} MailSummary */
/** @typedef {import('../src/protocol').Account} Account */

export const ALL = 'all'

/**
 * The rows of the chosen view, newest first: every mailbox for "all", else one.
 * @param {InboxData | null} data
 * @param {string} view
 * @returns {MailSummary[]}
 */
export function mailsOf(data, view) {
  if (!data) return []
  const boxes = view === ALL ? data.boxes : data.boxes.filter((b) => b.accountId === view)
  return boxes.flatMap((b) => b.mails).sort((a, b) => b.date - a.date)
}

/**
 * Unread in a view: the provider's count when it gave one, else the unread rows loaded.
 * @param {InboxData | null} data
 * @param {string} view
 */
export function unreadOf(data, view) {
  if (!data) return 0
  const boxes = view === ALL ? data.boxes : data.boxes.filter((b) => b.accountId === view)
  return boxes.reduce((n, b) => n + (b.unread ?? b.mails.filter((m) => m.unread).length), 0)
}

function pad(n) {
  return String(n).padStart(2, '0')
}

/**
 * A row's date: the time today, "Yesterday", the weekday within a week, else "3 Dec" (with the
 * year when it is not this year).
 */
export function dateLabel(ms, now = new Date()) {
  if (!ms) return ''
  const d = new Date(ms)
  const day = (x) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`
  if (day(d) === day(now)) return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (day(d) === day(yesterday)) return 'Yesterday'
  const week = new Date(now)
  week.setDate(now.getDate() - 6)
  week.setHours(0, 0, 0, 0)
  if (d >= week && d <= now) return d.toLocaleDateString(undefined, { weekday: 'short' })
  const opts = d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }
  return d.toLocaleDateString(undefined, opts)
}

/** The full date on the mail page. */
export function fullDate(ms) {
  return ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
}

const COLORS = ['#4772fa', '#e5484d', '#30a46c', '#f5a524', '#8e4ec6', '#12a594', '#d6409f', '#f76b15']

/** A stable colour per mailbox, so its rows are easy to tell apart in "All inboxes". */
export function colorOf(accountId) {
  let h = 0
  for (const ch of accountId) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return COLORS[h % COLORS.length]
}

/** "Gmail" / "Outlook" and the address, for the switcher. */
export function providerName(provider) {
  return provider === 'gmail' ? 'Gmail' : provider === 'applemail' ? 'Apple Mail' : provider === 'zoho' ? 'Zoho Mail' : 'Outlook'
}

/** Who a row shows: the sender's name, else the address before the @. */
export function senderName(p) {
  if (!p) return ''
  return p.name || (p.email ? p.email.split('@')[0] : '(no sender)')
}

/** File size for the attachment list. */
export function sizeLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The view kept from last time, when its mailbox still exists. */
export function validView(view, accounts) {
  return view === ALL || accounts.some((a) => a.id === view) ? view : ALL
}

/** The colours a mailbox's dot can take, for the picker. */
export const PALETTE = ['#4772fa', '#12a594', '#30a46c', '#8bc34a', '#f5a524', '#f76b15', '#e5484d', '#d6409f', '#8e4ec6', '#6e56cf', '#8d8d8d', '#e9e9e9']

/** Typed into To or Cc: what the suggestions look for, and where it starts. */
export const SUGGEST_FROM = 4

/**
 * The address being typed in a To or Cc field: the text after the last comma or semicolon before
 * the cursor. `start` is where it begins in the value.
 * @param {string} value
 * @param {number} caret
 */
export function tokenAt(value, caret) {
  const before = value.slice(0, caret)
  const cut = Math.max(before.lastIndexOf(','), before.lastIndexOf(';')) + 1
  const lead = before.slice(cut).match(/^\s*/)[0].length
  return { start: cut + lead, text: before.slice(cut + lead) }
}

/** A person as it goes in a To or Cc field. */
export function personText(p) {
  if (!p.name || p.name === p.email) return p.email
  const name = /[",;<>@()]/.test(p.name) ? `"${p.name.replace(/(["\\])/g, '\\$1')}"` : p.name
  return `${name} <${p.email}>`
}

/**
 * The field after picking a suggestion: the typed text becomes the person, then ", " so the next
 * one can be typed. Text after the cursor (the next addresses) stays.
 */
export function pickInto(value, caret, person) {
  const { start } = tokenAt(value, caret)
  const after = value.slice(caret).replace(/^[^,;]*/, '')
  const head = value.slice(0, start) + personText(person)
  const rest = after.replace(/^[,;]\s*/, '')
  const next = rest ? `${head}, ${rest}` : `${head}, `
  return { value: next, caret: head.length + 2 }
}

/** The addresses already in a field, so suggestions skip them. */
export function emailsIn(value) {
  return [...value.matchAll(/[^\s<>,;"]+@[^\s<>,;"]+/g)].map((m) => m[0].toLowerCase())
}

const fold = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

/**
 * Whether a row matches what is typed in the search: every word somewhere in the sender, the
 * subject or the first words (accents and case do not matter).
 * @param {MailSummary} m
 * @param {string} query
 */
export function matchesQuery(m, query) {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return false
  const text = fold(`${m.from?.name} ${m.from?.email} ${m.subject} ${m.snippet}`)
  return words.every((w) => text.includes(w))
}

/**
 * The search list: rows already loaded that match, and what the mailboxes' own search found,
 * once each, newest first.
 * @param {MailSummary[]} local
 * @param {MailSummary[]} remote
 */
export function searchResults(local, remote) {
  const seen = new Set()
  const out = []
  for (const m of [...local, ...remote]) {
    const key = `${m.accountId}\n${m.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(m)
  }
  return out.sort((a, b) => b.date - a.date)
}

// ---------- "To read": mails put aside to read later ----------
// Kept by the panel (keep.js), with enough of each mail to draw its row when it is not loaded.

/** At most this many: the oldest marks go first. */
export const TO_READ_MAX = 100
const clip = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')

/** @param {{ accountId: string, id: string }} m */
export const toReadKey = (m) => `${m.accountId}\n${m.id}`

/**
 * A mail as kept in the list: its row, unread (marking it makes it unread in the mailbox too).
 * @param {MailSummary} m
 */
export function toReadEntry(m, at = Date.now()) {
  return {
    accountId: m.accountId,
    id: m.id,
    threadId: typeof m.threadId === 'string' && m.threadId ? m.threadId : m.id,
    from: { name: clip(m.from?.name, 200), email: clip(m.from?.email, 200) },
    subject: clip(m.subject, 500),
    snippet: clip(m.snippet, 160),
    date: typeof m.date === 'number' ? m.date : 0,
    attachments: !!m.attachments,
    unread: true,
    at
  }
}

/** The list with this mail on top (once). */
export function markToRead(list, m, at = Date.now()) {
  const k = toReadKey(m)
  return [toReadEntry(m, at), ...list.filter((e) => toReadKey(e) !== k)].slice(0, TO_READ_MAX)
}

/** The list without this mail. */
export function unmarkToRead(list, m) {
  const k = toReadKey(m)
  return list.filter((e) => toReadKey(e) !== k)
}

/** Opening a mail clears its mark, and the mark of the other mails of its conversation. */
export function openedToRead(list, m) {
  const thread = typeof m.threadId === 'string' && m.threadId ? m.threadId : null
  return list.filter((e) => !(e.accountId === m.accountId && (e.id === m.id || (thread !== null && e.threadId === thread))))
}

/** The kept list as read back from storage: only well-formed entries, newest mark first. */
export function toReadBack(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const e of value) {
    if (!e || typeof e.accountId !== 'string' || typeof e.id !== 'string' || !e.accountId || !e.id) continue
    const k = toReadKey(e)
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ ...toReadEntry(e, typeof e.at === 'number' ? e.at : 0), unread: e.unread !== false })
  }
  return out.slice(0, TO_READ_MAX)
}

/**
 * A stored list that came in late, joined with the one made meanwhile: the marks made here win, a
 * mark taken away here (`dropped`, keys) stays away; newest mark first.
 */
export function toReadMerged(here, stored, dropped) {
  const mine = new Set(here.map(toReadKey))
  const back = toReadBack(stored).filter((e) => !dropped.has(toReadKey(e)) && !mine.has(toReadKey(e)))
  return toReadBack([...here, ...back].sort((a, b) => b.at - a.at))
}

/**
 * The marks of the mailboxes shown (`view`: all, or one), newest mark first; a mailbox no longer
 * connected has none.
 * @param {string[]} accountIds the connected mailboxes
 */
export function toReadOf(list, view, accountIds) {
  const ids = new Set(accountIds)
  return list.filter((e) => ids.has(e.accountId) && (view === ALL || e.accountId === view))
}
