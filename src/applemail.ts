// Apple Mail on this Mac, as a mailbox: Mail keeps the sign-in (for Outlook.com too, with Apple's own
// Microsoft approval), and the worker drives it with JavaScript for Automation through `osascript`.
// Each action is one small script; it gets its input as JSON in argv and answers JSON.
import { INLINE_IMAGE_BYTES } from './images'
import { decodeHeader, htmlToText, parseAddresses, parseMessage, quote } from './mime'
import { fail } from './oauth'
import { THREAD_MAX, threadOrder } from './providers'
import type { MailApi } from './providers'
import type { MailFull, MailSummary, Person } from './protocol'

/** Runs one JXA script with a JSON input and answers its JSON output. Swapped in tests. */
export type Runner = (script: string, input: unknown, timeoutMs?: number) => Promise<unknown>

const PAGE_SIZE = 25
/** A list script reads mails' text for their preview this long; later rows show no preview. */
const SNIPPET_MS = 4_000
/** One script may take this long (a big Inbox); the worker answers the panel earlier anyway. */
const READ_MS = 45_000
/** A Sent list script is stopped after this: the worker stops waiting for it at 22 s anyway. */
const SENT_MS = 22_000
/** A search script is stopped after this: the worker stops waiting for it at 20 s anyway. */
const SEARCH_MS = 20_000
/** Sending waits longer: stopped early, Mail may still send it and the person would send twice. */
const SEND_MS = 60_000

/** Shared by every script: the account by its name in Mail, and its Inbox and Archive. */
const COMMON = `
const Mail = Application('Mail')
function account(name) {
  const found = Mail.accounts.whose({ name: name })()
  if (!found.length) throw new Error('NO_ACCOUNT')
  return found[0]
}
// Every name in one Apple event, not one event per mailbox (an account can have hundreds).
function box(acc, re) {
  const names = acc.mailboxes.name()
  for (let i = 0; i < names.length; i++) if (re.test(names[i])) return acc.mailboxes[i]
  return null
}
function inbox(acc) {
  const b = box(acc, /^inbox$/i)
  if (!b) throw new Error('NO_INBOX')
  return b
}
// The Sent folder by its usual names (Mail names it per account and language).
function sentBox(acc) {
  const b = box(acc, /^(sent|sent messages|sent items|sent mail|posta inviata|elementi inviati|inviati|gesendet|gesendete elemente|envoy[ée]s|[ée]l[ée]ments envoy[ée]s|enviados|elementos enviados|verzonden|verzonden items)$/i)
  if (b) return b
  // Another name (an IMAP account's own): Mail's own Sent, the part of this account.
  try {
    const all = Mail.sentMailbox.mailboxes()
    for (let i = 0; i < all.length; i++) if (all[i].account().name() === acc.name()) return all[i]
  } catch (e) {}
  throw new Error('NO_SENT')
}
// A mail of the Sent folder has an id "s:<id>"; any other is in the Inbox.
function message(acc, id) {
  const sent = String(id).startsWith('s:')
  const b = sent ? sentBox(acc) : inbox(acc)
  const m = b.messages.byId(Number(sent ? String(id).slice(2) : id))
  try { m.id() } catch (e) { throw new Error('NO_MESSAGE') }
  return m
}
`

const wrap = (body: string) => `${COMMON}
function run(argv) {
  const input = JSON.parse(argv[0])
  ${body}
}`

export const SCRIPTS = {
  /** Whether Mail is open; asking does not start it (a timer must not reopen a Mail you quit). */
  running: `function run() { return JSON.stringify(Application('Mail').running()) }`,

  /** Mail's accounts: name and addresses, to pick one in the panel. */
  accounts: wrap(`
  return JSON.stringify(Mail.accounts().map((a) => ({ name: a.name(), emails: a.emailAddresses(), enabled: a.enabled() })))`),

  /**
   * A page of the Inbox, newest first. Ids, dates and read state come in three calls for the whole
   * Inbox; subject, sender and the first words of the text only for rows not known yet (the worker
   * has them for the others).
   */
  list: wrap(`
  const sent = input.folder === 'sent'
  const b = sent ? sentBox(account(input.account)) : inbox(account(input.account))
  const ids = b.messages.id()
  const dates = b.messages.dateReceived()
  const reads = b.messages.readStatus()
  const order = ids.map((id, i) => [id, dates[i] ? dates[i].getTime() : 0, reads[i]]).sort((x, y) => y[1] - x[1])
  const page = order.slice(input.offset, input.offset + input.size)
  const known = new Set(input.known)
  // A mail's text is the slow read (Mail may fetch it from the server): only for SNIPPET_MS.
  const until = Date.now() + ${SNIPPET_MS}
  const mails = page.map(([id, at, read]) => {
    const key = (sent ? 's:' : '') + String(id)
    if (known.has(key)) return { id: key, at: at, read: read, subject: null, sender: null, snippet: null }
    const m = b.messages.byId(id)
    let snippet = ''
    if (Date.now() < until) try { snippet = (m.content() || '').replace(/\\s+/g, ' ').trim().slice(0, 200) } catch (e) {}
    let to = null
    if (sent) {
      try {
        const names = m.toRecipients.name()
        to = m.toRecipients.address().map((a, i) => ({ name: String(names[i] || ''), email: String(a || '') }))
      } catch (e) { to = [] }
    }
    return { id: key, at: at, read: read, subject: m.subject() || '', sender: m.sender() || '', snippet: snippet, to: to }
  })
  const end = input.offset + input.size
  return JSON.stringify({ mails: mails, next: end < order.length ? String(end) : null, unread: sent ? null : b.unreadCount() })`),

  /** Inbox mails whose subject or sender holds the words, newest first (Mail's own filter). */
  search: wrap(`
  const b = inbox(account(input.account))
  // Every word in the subject or the sender, as the panel's own filter does.
  const one = (w) => ({ _or: [{ subject: { _contains: w } }, { sender: { _contains: w } }] })
  // One word: the plain condition (an _and of a single condition may not be taken by Mail).
  const found = b.messages.whose(input.words.length === 1 ? one(input.words[0]) : { _and: input.words.map(one) })
  // Ids and dates once (each read runs the filter again), then only the newest rows one by one.
  const ids = found.id()
  const dates = found.dateReceived()
  const top = ids.map((id, i) => [id, dates[i] ? dates[i].getTime() : 0]).sort((x, y) => y[1] - x[1]).slice(0, input.limit)
  const rows = top.map(([id, at]) => {
    const m = b.messages.byId(id)
    return { id: String(id), at: at, read: m.readStatus(), subject: m.subject() || '', sender: m.sender() || '', snippet: null }
  })
  return JSON.stringify(rows)`),

  /**
   * A conversation: Inbox and Sent mails whose subject holds the base subject (Mail has no thread
   * id to ask for); the worker keeps the ones whose subject, without Re:/Fwd:, is the same.
   */
  thread: wrap(`
  const acc = account(input.account)
  const out = []
  const boxes = [[inbox(acc), '']]
  try { boxes.push([sentBox(acc), 's:']) } catch (e) {}
  for (const [b, prefix] of boxes) {
    // A box Mail cannot search (a Sent folder still syncing) leaves the other one.
    let ids = []
    let dates = []
    let found = null
    try {
      found = b.messages.whose({ subject: { _contains: input.subject } })
      ids = found.id()
      dates = found.dateReceived()
    } catch (e) { continue }
    const top = ids.map((id, i) => [id, dates[i] ? dates[i].getTime() : 0]).sort((x, y) => y[1] - x[1]).slice(0, input.limit)
    for (const [id, at] of top) {
      const m = b.messages.byId(id)
      let to = []
      try {
        const names = m.toRecipients.name()
        to = m.toRecipients.address().map((a, i) => ({ name: String(names[i] || ''), email: String(a || '') }))
      } catch (e) {}
      out.push({ id: prefix + String(id), at: at, read: m.readStatus(), subject: m.subject() || '', sender: m.sender() || '', snippet: null, to: to })
    }
  }
  return JSON.stringify(out)`),

  /** One message: its raw source, parsed in the worker. */
  get: wrap(`
  const m = message(account(input.account), input.id)
  return JSON.stringify({ source: m.source(), read: m.readStatus(), at: m.dateReceived() ? m.dateReceived().getTime() : 0 })`),

  setRead: wrap(`
  message(account(input.account), input.id).readStatus = input.read
  return 'true'`),

  /** To the account's Archive folder, as Mail's Archive button does. */
  archive: wrap(`
  const acc = account(input.account)
  const target = box(acc, /^archiv(e|io|es)?$/i)
  if (!target) throw new Error('NO_ARCHIVE')
  Mail.move(message(acc, input.id), { to: target })
  return 'true'`),

  /**
   * Sends or saves a draft. A reply starts from Mail's own reply (it threads and quotes); its To
   * and Cc are set to what the panel had. The sender picks the account Mail sends from.
   */
  send: wrap(`
  const acc = account(input.account)
  let msg
  // Addresses already on the message: if Mail will not clear its own, ours are not added twice.
  const addresses = (list) => { try { return list().map((r) => String(r.address() || '').toLowerCase()) } catch (e) { return [] } }
  let keepTo = []
  let keepCc = []
  if (input.replyId) {
    const orig = message(acc, input.replyId)
    msg = orig.reply({ openingWindow: false, replyToAll: !!input.all })
    // The worker sends the whole text, quote included: Mail's own quote is empty without a window.
    msg.content = input.text
    // At most as many tries as there are recipients: a delete that does nothing cannot loop.
    try {
      for (let n = msg.toRecipients.length; n > 0 && msg.toRecipients.length; n--) Mail.delete(msg.toRecipients[0])
      for (let n = msg.ccRecipients.length; n > 0 && msg.ccRecipients.length; n--) Mail.delete(msg.ccRecipients[0])
    } catch (e) {}
    keepTo = addresses(msg.toRecipients)
    keepCc = addresses(msg.ccRecipients)
  } else {
    msg = Mail.OutgoingMessage({ subject: input.subject, content: input.text, visible: false })
    Mail.outgoingMessages.push(msg)
  }
  msg.subject = input.subject
  msg.sender = input.from
  for (const p of input.to) if (!keepTo.includes(p.email.toLowerCase())) msg.toRecipients.push(Mail.ToRecipient({ address: p.email, name: p.name || '' }))
  for (const p of input.cc) if (!keepCc.includes(p.email.toLowerCase())) msg.ccRecipients.push(Mail.CcRecipient({ address: p.email, name: p.name || '' }))
  if (input.draft) {
    msg.save()
    // Saved already; a message with no window may refuse to close, which is fine.
    try { msg.close() } catch (e) {}
  } else msg.send()
  return 'true'`)
}

/** What Mail's errors mean for the person. */
export function explain(error: Error & { code?: string }): Error {
  const m = String(error.message)
  if (error.code === 'not_mac') return error
  if (/-1743|not authori[sz]ed|Not allowed/i.test(m))
    return fail('not_permitted', 'Orca may not control Mail yet. Allow it in System Settings → Privacy & Security → Automation → Orca → Mail.')
  if (/NO_ACCOUNT/.test(m)) return fail('not_permitted', 'Apple Mail has no account with this name any more. Remove the mailbox and add it again.')
  if (/NO_INBOX/.test(m)) return fail('action_failed', 'Apple Mail shows no Inbox for this account yet. Open Mail once and let it sync.')
  if (/NO_MESSAGE/.test(m)) return fail('conflict', 'This mail is no longer there.', 404)
  if (/NO_SENT/.test(m)) return fail('action_failed', 'Apple Mail shows no Sent folder for this account.')
  if (/NO_ARCHIVE/.test(m)) return fail('action_failed', 'This account has no Archive folder in Apple Mail.')
  if (/-1712|timed out/i.test(m)) return fail('unavailable', 'Apple Mail did not answer in time. Try again in a moment.')
  if (/TOO_BIG/.test(m)) return fail('action_failed', 'This mail is too big to open here. Open it in Apple Mail.')
  return fail('action_failed', `Apple Mail: ${m.replace(/^.*execution error:\s*/i, '').slice(0, 300)}`)
}

/**
 * The runner on a real Mac: `osascript -l JavaScript`, one at a time (Mail answers Apple events
 * one by one anyway, and a queue keeps a slow list from piling up).
 */
export function osascriptRunner(log: (m: string) => void): Runner {
  let queue: Promise<unknown> = Promise.resolve()
  return (script, input, timeoutMs = READ_MS) => {
    const run = queue.then(async () => {
      if (process.platform !== 'darwin') throw Object.assign(new Error('Apple Mail works only when Orca runs on a Mac.'), { code: 'not_mac' })
      const { execFile } = await import('node:child_process')
      return new Promise<unknown>((resolve, reject) => {
        execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, JSON.stringify(input)], { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
          if (err) {
            // err.message holds the whole command line, script included: never show it.
            const why = err.killed || err.signal ? 'timed out' : /maxBuffer/i.test(err.message) ? 'TOO_BIG' : String(stderr || 'osascript failed')
            log(`osascript: ${why.slice(0, 300)}`)
            reject(new Error(why))
            return
          }
          try {
            resolve(JSON.parse(String(stdout)))
          } catch {
            reject(new Error(`unreadable answer: ${String(stdout).slice(0, 200)}`))
          }
        })
      })
    })
    queue = run.catch(() => undefined)
    return run
  }
}

export async function mailRunning(runner: Runner): Promise<boolean> {
  try {
    return (await runner(SCRIPTS.running, {})) === true
  } catch {
    return false
  }
}

export type MailAccountInfo = { name: string; emails: string[]; enabled: boolean }

export async function listMailAccounts(runner: Runner): Promise<MailAccountInfo[]> {
  try {
    return (await runner(SCRIPTS.accounts, {})) as MailAccountInfo[]
  } catch (e) {
    throw explain(e as Error)
  }
}

/** The search running for each Apple Mail mailbox, and the newest one asked. */
const searches = new Map<string, { running: Promise<unknown> | null; latest: number }>()

/** A subject without its Re:/Fwd:/R:/I:/AW:/WG: marks, as written (for Mail's own search). */
export function subjectCore(subject: string): string {
  let s = (subject ?? '').trim()
  for (let i = 0; i < 10; i++) {
    const next = s.replace(/^\s*(re|fw|fwd|r|i|aw|wg|sv|vs|rif|tr)\s*(\[\d+\])?\s*:\s*/i, '')
    if (next === s) break
    s = next
  }
  return s.trim()
}

/** The same in one spacing and lower case: equal for a whole conversation. */
export const baseSubject = (subject: string) => subjectCore(subject).replace(/\s+/g, ' ').toLowerCase()

/** subject, sender and snippet are null for a row the worker already knows (list only). */
type Row = { id: string; at: number; read: boolean; subject: string | null; sender: string | null; snippet: string | null; to?: Person[] | null }

/** One Apple Mail account as a mailbox. `account` is its name in Mail; `me` its address. */
export function appleMail(accountId: string, account: string, me: Person, runner: Runner): MailApi {
  let lastUnread: number | null = null
  /** The list call on its way: the unread count it brings is ready only when it ends. */
  let listing: Promise<unknown> | null = null
  const call = async <T>(script: string, input: object, timeoutMs?: number): Promise<T> => {
    try {
      return (await runner(script, { account, ...input }, timeoutMs)) as T
    } catch (e) {
      throw explain(e as Error)
    }
  }
  /** A mail's source: the one kept by the worker, else read from Mail. */
  const sourceOf = async (id: string, raw: unknown) => (typeof raw === 'string' ? raw : (await call<{ source: string }>(SCRIPTS.get, { id })).source)
  return {
    async list(cursor, known) {
      const offset = cursor ? Number(cursor) || 0 : 0
      const asked = call<{ mails: Row[]; next: string | null; unread: number }>(SCRIPTS.list, {
        offset,
        size: PAGE_SIZE,
        // A row with no preview yet (its text took too long) is read again, so it gets one.
        known: [...known].filter(([, m]) => m.snippet).map(([id]) => id)
      })
      listing = asked
      const page = await asked
      const mails: MailSummary[] = page.mails.map((r) => {
        const k = known.get(r.id)
        return {
          accountId,
          id: r.id,
          threadId: r.id,
          from: r.sender === null && k ? k.from : (parseAddresses(r.sender ?? '')[0] ?? { name: '', email: '' }),
          subject: r.subject === null && k ? k.subject : decodeHeader(r.subject ?? ''),
          snippet: r.snippet ?? k?.snippet ?? '',
          date: r.at,
          unread: !r.read,
          attachments: k?.attachments ?? false
        }
      })
      lastUnread = page.unread
      return { mails, next: page.next }
    },
    async thread(mail) {
      const base = baseSubject(mail.subject)
      // Too short to tell conversations apart ("Hi", no subject): the mail alone.
      if (base.length < 4) return [mail]
      const rows = await call<Row[]>(SCRIPTS.thread, { subject: subjectCore(mail.subject), limit: THREAD_MAX }, SEARCH_MS)
      const same = rows
        .filter((r) => baseSubject(decodeHeader(r.subject ?? '')) === base)
        .map(
          (r): MailSummary => ({
            accountId,
            id: r.id,
            threadId: mail.threadId,
            from: parseAddresses(r.sender ?? '')[0] ?? { name: '', email: '' },
            subject: decodeHeader(r.subject ?? ''),
            snippet: '',
            date: r.at,
            unread: !r.read,
            attachments: false,
            to: (r.to ?? []).filter((p) => p.email)
          })
        )
      return threadOrder(same.some((m) => m.id === mail.id) ? same : [...same, mail])
    },
    async listSent(cursor) {
      // Within the time the worker waits for it, so the one-at-a-time queue to Mail is not held longer.
      const page = await call<{ mails: Row[]; next: string | null }>(SCRIPTS.list, { folder: 'sent', offset: cursor ? Number(cursor) || 0 : 0, size: PAGE_SIZE, known: [] }, SENT_MS)
      return {
        mails: page.mails.map((r) => ({
          accountId,
          id: r.id,
          threadId: r.id,
          from: parseAddresses(r.sender ?? '')[0] ?? { name: '', email: '' },
          subject: decodeHeader(r.subject ?? ''),
          snippet: r.snippet ?? '',
          date: r.at,
          unread: false,
          attachments: false,
          to: (r.to ?? []).filter((p) => p.email)
        })),
        next: page.next
      }
    },
    // The list call counts them; no second trip to Mail. The worker asks both at once: wait for it.
    async unread() {
      await listing?.catch(() => undefined)
      return lastUnread
    },
    async get(id) {
      const r = await call<{ source: string; read: boolean; at: number }>(SCRIPTS.get, { id })
      const p = parseMessage(r.source)
      const h = p.headers
      const from = parseAddresses(h.from)[0] ?? { name: '', email: '' }
      const full: MailFull & { raw: string } = {
        accountId,
        id,
        threadId: id,
        from,
        subject: decodeHeader(h.subject ?? ''),
        snippet: '',
        date: Date.parse(h.date ?? '') || r.at,
        unread: !r.read,
        attachments: p.files.length > 0,
        to: parseAddresses(h.to),
        cc: parseAddresses(h.cc),
        replyTo: parseAddresses(h['reply-to']),
        html: p.html,
        text: p.html === null ? (p.text ?? '') : p.text,
        messageId: h['message-id'] ?? null,
        references: h.references ?? null,
        files: p.files,
        // The source: the worker keeps it for a few mails, for their files and images.
        raw: r.source
      }
      return full
    },
    setRead: (id, read) => call(SCRIPTS.setRead, { id, read }).then(() => undefined),
    archive: (id) => call(SCRIPTS.archive, { id }).then(() => undefined),
    async send(mail, draft) {
      const from = me.name ? `${me.name} <${me.email}>` : me.email
      const original = mail.reply?.mail
      // The quote is written here, as for Gmail; Mail's reply keeps the thread headers.
      const text = original ? `${mail.text}\n\n${quote(original, original.text ?? htmlToText(original.html ?? ''))}` : mail.text
      await call(SCRIPTS.send, {
        from,
        to: mail.to,
        cc: mail.cc,
        subject: mail.subject,
        text,
        draft,
        replyId: mail.reply?.mail.id ?? null,
        all: mail.reply?.all ?? false
      }, SEND_MS)
    },
    async searchMail(query, limit, known) {
      // One search at a time for this account, and only the newest: Mail answers one script at
      // a time, and older searches would hold up opening, archiving or sending.
      // Kept per mailbox, not per call: each request builds its own helper.
      let st = searches.get(accountId)
      if (!st) searches.set(accountId, (st = { running: null, latest: 0 }))
      const mine = ++st.latest
      while (st.running) await st.running.catch(() => undefined)
      if (mine !== st.latest) return []
      const words = query.split(/\s+/).filter(Boolean).slice(0, 8)
      const asked = call<Row[]>(SCRIPTS.search, { words, limit }, SEARCH_MS)
      st.running = asked
      let rows: Row[]
      try {
        rows = await asked
      } finally {
        if (st.running === asked) st.running = null
      }
      return rows.map((r) => {
        const k = known.get(r.id)
        return {
          accountId,
          id: r.id,
          threadId: r.id,
          from: parseAddresses(r.sender ?? '')[0] ?? { name: '', email: '' },
          subject: decodeHeader(r.subject ?? ''),
          snippet: k?.snippet ?? '',
          date: r.at,
          unread: !r.read,
          attachments: k?.attachments ?? false
        }
      })
    },
    // Mail's own search over AppleScript is slow; the people already seen are enough here.
    searchPeople: async () => [],
    async attachment(id, index, cap, raw) {
      const p = parseMessage(await sourceOf(id, raw), { files: true })
      const file = p.files[index]
      const data = p.fileData?.[index]
      if (!file || !data || file.size > cap) return null
      return { name: file.name, type: data.type, base64: data.base64 }
    },
    async inlineImages(id, cap, raw) {
      const out: Record<string, string> = {}
      let budget = INLINE_IMAGE_BYTES
      for (const [cid, img] of Object.entries(parseMessage(await sourceOf(id, raw), { inline: true }).inline)) if (img.size <= cap && (budget -= img.size) >= 0) out[cid] = img.base64
      return out
    }
  }
}
