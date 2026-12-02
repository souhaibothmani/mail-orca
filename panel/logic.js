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
  return provider === 'gmail' ? 'Gmail' : 'Outlook'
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
