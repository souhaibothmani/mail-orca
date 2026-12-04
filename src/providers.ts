// Gmail (Gmail API) and Outlook (Microsoft Graph) behind one shape, so the worker does not care.
import { INLINE_IMAGE_BYTES } from './images'
import { buildRaw, decodeHeader, fromBase64Url, htmlToText, parseAddresses, quote, toBase64Url } from './mime'
import { fail } from './oauth'
import type { MailFull, MailSummary, Person } from './protocol'

/** Calls the provider with a fresh access token; a 401 refreshes once and tries again. */
export type Http = <T>(method: string, url: string, body?: unknown, headers?: Record<string, string>, timeoutMs?: number) => Promise<T>

export type Page = { mails: MailSummary[]; next: string | null }

export type Reply = { mail: MailFull; all: boolean }

export type Send = { to: Person[]; cc: Person[]; subject: string; text: string; reply?: Reply }

export interface MailApi {
  /** First page (cursor null) or the next one. `known` lets Gmail skip mails it already has. */
  list(cursor: string | null, known: Map<string, MailSummary>): Promise<Page>
  unread(): Promise<number | null>
  get(id: string): Promise<MailFull>
  setRead(id: string, read: boolean): Promise<void>
  archive(id: string): Promise<void>
  send(mail: Send, draft: boolean): Promise<void>
  /** Mails the mailbox's own search finds for `query`, in every folder (newest first), at most `limit`. */
  searchMail(query: string, limit: number, known: Map<string, MailSummary>): Promise<MailSummary[]>
  /** People on the mails the mailbox's own search finds for `query` (from, to, cc). */
  searchPeople(query: string): Promise<Person[]>
  /**
   * The images inside a mail, by Content-ID (no < >), each at most `cap` bytes and all together
   * at most INLINE_IMAGE_BYTES; fetched together, once per mail, as a newsletter may hold many.
   */
  inlineImages(id: string, cap: number): Promise<Record<string, string>>
  /**
   * The `index`-th attached file of a mail (the order of `MailFull.files`) as base64, or null when
   * it is not there or bigger than `cap` bytes.
   */
  attachment(id: string, index: number, cap: number): Promise<{ name: string; type: string; base64: string } | null>
}

/** A Content-ID as compared: no angle brackets, no spaces. */
export const cidOf = (value: string | null | undefined) => (value ?? '').replace(/^\s*<|>\s*$/g, '').trim()

/** At most `n` calls at once: Gmail counts calls per second per user. */
async function pool<T, R>(items: T[], n: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await work(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run))
  return out
}

const PAGE_SIZE = 25

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
/** Gmail's snippet comes HTML-escaped. */
export const unescapeSnippet = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, k: string) => ENTITIES[k]).replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))

// ---------- Gmail ----------

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'

type GHeader = { name: string; value: string }
type GPart = {
  mimeType?: string
  filename?: string
  headers?: GHeader[]
  body?: { size?: number; data?: string; attachmentId?: string }
  parts?: GPart[]
}
type GMessage = {
  id: string
  threadId: string
  labelIds?: string[]
  snippet?: string
  internalDate?: string
  payload?: GPart
}

const header = (m: GMessage, name: string) =>
  m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null

function gmailSummary(accountId: string, m: GMessage): MailSummary {
  const from = parseAddresses(header(m, 'From'))[0] ?? { name: '', email: '' }
  return {
    accountId,
    id: m.id,
    threadId: m.threadId,
    from,
    subject: decodeHeader(header(m, 'Subject') ?? ''),
    snippet: unescapeSnippet(m.snippet ?? ''),
    date: Number(m.internalDate) || Date.parse(header(m, 'Date') ?? '') || 0,
    unread: (m.labelIds ?? []).includes('UNREAD'),
    attachments: m.payload?.mimeType === 'multipart/mixed'
  }
}

/** The best body of a Gmail payload (HTML over text) and the attached files. */
export function gmailBody(payload: GPart | undefined): { html: string | null; text: string | null; files: { name: string; size: number }[]; parts: GPart[] } {
  let html: string | null = null
  let text: string | null = null
  const files: { name: string; size: number }[] = []
  const parts: GPart[] = []
  const walk = (p: GPart | undefined) => {
    if (!p) return
    if (p.filename && p.body?.attachmentId) {
      files.push({ name: p.filename, size: p.body.size ?? 0 })
      parts.push(p)
      return
    }
    if (p.body?.data) {
      if (p.mimeType === 'text/html' && html === null) html = fromBase64Url(p.body.data)
      else if (p.mimeType === 'text/plain' && text === null) text = fromBase64Url(p.body.data)
    }
    for (const c of p.parts ?? []) walk(c)
  }
  walk(payload)
  return { html, text, files, parts }
}

export function gmail(accountId: string, me: Person, http: Http): MailApi {
  const meta = (id: string) =>
    http<GMessage>('GET', `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`)
  const modify = (id: string, body: { addLabelIds?: string[]; removeLabelIds?: string[] }) =>
    http('POST', `${GMAIL}/messages/${id}/modify`, body).then(() => undefined)

  return {
    async list(cursor, known) {
      const page = await http<{ messages?: { id: string }[]; nextPageToken?: string }>(
        'GET',
        `${GMAIL}/messages?labelIds=INBOX&maxResults=${PAGE_SIZE}${cursor ? `&pageToken=${encodeURIComponent(cursor)}` : ''}`
      )
      const ids = (page.messages ?? []).map((m) => m.id)
      // Unread state of mails already known costs one call for all of them, not one each.
      const unread = new Set<string>()
      if (ids.some((id) => known.has(id))) {
        const u = await http<{ messages?: { id: string }[] }>('GET', `${GMAIL}/messages?labelIds=INBOX&labelIds=UNREAD&maxResults=100`)
        for (const m of u.messages ?? []) unread.add(m.id)
      }
      const mails = await pool(ids, 8, async (id) => {
        const k = known.get(id)
        if (k) return { ...k, unread: unread.has(id) }
        return gmailSummary(accountId, await meta(id))
      })
      return { mails, next: page.nextPageToken ?? null }
    },
    async unread() {
      const label = await http<{ messagesUnread?: number }>('GET', `${GMAIL}/labels/INBOX`)
      return label.messagesUnread ?? null
    },
    async searchMail(query, limit, known) {
      // Gmail's own search syntax works too (from:, subject:, has:attachment).
      const hits = await http<{ messages?: { id: string }[] }>('GET', `${GMAIL}/messages?maxResults=${limit}&q=${encodeURIComponent(query)}`)
      const ids = (hits.messages ?? []).map((m) => m.id)
      // A mail already in the kept inbox needs no read; the others, one small read each.
      const rows = await pool(ids, 8, async (id) => known.get(id) ?? (await meta(id).then((m) => gmailSummary(accountId, m)).catch(() => null)))
      return rows.filter((m): m is MailSummary => m !== null)
    },
    async get(id) {
      const m = await http<GMessage>('GET', `${GMAIL}/messages/${id}?format=full`)
      const body = gmailBody(m.payload)
      return {
        ...gmailSummary(accountId, m),
        to: parseAddresses(header(m, 'To')),
        cc: parseAddresses(header(m, 'Cc')),
        replyTo: parseAddresses(header(m, 'Reply-To')),
        html: body.html,
        text: body.text,
        messageId: header(m, 'Message-ID') ?? header(m, 'Message-Id'),
        references: header(m, 'References'),
        files: body.files
      }
    },
    async attachment(id, index, cap) {
      const m = await http<GMessage>('GET', `${GMAIL}/messages/${id}?format=full`)
      const part = gmailBody(m.payload).parts[index]
      if (!part?.body?.attachmentId || (part.body.size ?? 0) > cap) return null
      const got = await http<{ data?: string }>('GET', `${GMAIL}/messages/${id}/attachments/${part.body.attachmentId}`, undefined, undefined, FILE_CALL_MS)
      if (!got.data) return null
      return { name: part.filename ?? 'file', type: part.mimeType ?? 'application/octet-stream', base64: got.data.replace(/-/g, '+').replace(/_/g, '/') }
    },
    setRead: (id, read) => modify(id, read ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] }),
    archive: (id) => modify(id, { removeLabelIds: ['INBOX'] }),
    async send(mail, draft) {
      const original = mail.reply?.mail
      const text = original ? `${mail.text}\n\n${quote(original, original.text ?? htmlToText(original.html ?? ''))}` : mail.text
      const raw = toBase64Url(
        buildRaw({
          from: me,
          to: mail.to,
          cc: mail.cc,
          subject: mail.subject,
          text,
          inReplyTo: original?.messageId,
          references: original?.references
        })
      )
      const message = original ? { raw, threadId: original.threadId } : { raw }
      if (draft) await http('POST', `${GMAIL}/drafts`, { message }, undefined, SEND_CALL_MS)
      else await http('POST', `${GMAIL}/messages/send`, message, undefined, SEND_CALL_MS)
    },
    async searchPeople(query) {
      // Gmail's own search, over every folder; then the From, To and Cc of a few hits.
      // A leading "-" would make Gmail exclude the word: search words only.
      const words = query.replace(/(^|\s)[-+]+/g, '$1').trim()
      if (!words) return []
      const hits = await http<{ messages?: { id: string }[] }>('GET', `${GMAIL}/messages?maxResults=6&q=${encodeURIComponent(words)}`)
      // A mail deleted between the search and the read is skipped, not the whole search.
      const heads = await pool((hits.messages ?? []).map((m) => m.id), 6, (id) =>
        http<GMessage>('GET', `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc`).catch(() => null)
      )
      return heads.flatMap((m) => (m ? ['From', 'To', 'Cc'].flatMap((h) => parseAddresses(header(m, h))) : []))
    },
    async inlineImages(id, cap) {
      const m = await http<GMessage>('GET', `${GMAIL}/messages/${id}?format=full`)
      const parts: { cid: string; part: GPart }[] = []
      const walk = (p: GPart | undefined) => {
        if (!p) return
        const pid = p.headers?.find((h) => h.name.toLowerCase() === 'content-id')?.value
        // Any type: some senders mark images application/octet-stream; the bytes decide later.
        if (pid && (p.body?.size ?? 0) <= cap) parts.push({ cid: cidOf(pid), part: p })
        for (const c of p.parts ?? []) walk(c)
      }
      walk(m.payload)
      // The first ones, up to the budget of one mail.
      let budget = INLINE_IMAGE_BYTES
      parts.splice(0, parts.length, ...parts.filter((x) => (budget -= x.part.body?.size ?? 0) >= 0))
      const out: Record<string, string> = {}
      await pool(parts, 4, async ({ cid, part }) => {
        let data = part.body?.data
        // A failure fails the whole read: the worker forgets it and tries again next time.
        if (!data && part.body?.attachmentId) data = (await http<{ data?: string }>('GET', `${GMAIL}/messages/${id}/attachments/${part.body.attachmentId}`)).data
        if (data) out[cid] = data.replace(/-/g, '+').replace(/_/g, '/')
      })
      return out
    }
  }
}

// ---------- Outlook (Microsoft Graph) ----------

const GRAPH = 'https://graph.microsoft.com/v1.0/me'

type GAddress = { emailAddress?: { name?: string; address?: string } }
type GraphMessage = {
  id: string
  conversationId?: string
  from?: GAddress
  sender?: GAddress
  toRecipients?: GAddress[]
  ccRecipients?: GAddress[]
  replyTo?: GAddress[]
  subject?: string
  bodyPreview?: string
  body?: { contentType?: string; content?: string }
  receivedDateTime?: string
  isRead?: boolean
  hasAttachments?: boolean
  internetMessageId?: string
}

const person = (a: GAddress | undefined): Person => ({ name: a?.emailAddress?.name ?? '', email: a?.emailAddress?.address ?? '' })
const recipients = (people: Person[]) => people.map((p) => ({ emailAddress: { address: p.email, ...(p.name ? { name: p.name } : {}) } }))

const SUMMARY_FIELDS = 'id,conversationId,from,sender,subject,bodyPreview,receivedDateTime,isRead,hasAttachments'

function outlookSummary(accountId: string, m: GraphMessage): MailSummary {
  return {
    accountId,
    id: m.id,
    threadId: m.conversationId ?? m.id,
    from: person(m.from ?? m.sender),
    subject: m.subject ?? '',
    snippet: m.bodyPreview ?? '',
    date: Date.parse(m.receivedDateTime ?? '') || 0,
    unread: m.isRead === false,
    attachments: m.hasAttachments === true
  }
}

/** Deleted Items and Junk per Outlook mailbox; kept here, as each request builds its own helper. */
const trashIds = new Map<string, Promise<Set<string>>>()

export function outlook(accountId: string, http: Http): MailApi {
  const msg = (id: string) => `${GRAPH}/messages/${encodeURIComponent(id)}`
  /** The ids of Deleted Items and Junk, read once per mailbox (a failure is tried again later). */
  const trashFolders = () => {
    let ids = trashIds.get(accountId)
    if (!ids) {
      ids = Promise.all(
        ['deleteditems', 'junkemail'].map((f) => http<{ id?: string }>('GET', `${GRAPH}/mailFolders/${f}?$select=id`).then((x) => x.id ?? '').catch(() => ''))
      ).then((found) => {
        if (found.some((id) => !id)) trashIds.delete(accountId)
        return new Set(found.filter(Boolean))
      })
      trashIds.set(accountId, ids)
    }
    return ids
  }
  return {
    async list(cursor) {
      // The next page is a whole URL Graph gives; only Graph's own host is followed.
      const url =
        cursor && cursor.startsWith('https://graph.microsoft.com/')
          ? cursor
          : `${GRAPH}/mailFolders/inbox/messages?$top=${PAGE_SIZE}&$select=${SUMMARY_FIELDS}&$orderby=receivedDateTime%20desc`
      const page = await http<{ value?: GraphMessage[]; '@odata.nextLink'?: string }>('GET', url)
      return { mails: (page.value ?? []).map((m) => outlookSummary(accountId, m)), next: page['@odata.nextLink'] ?? null }
    },
    async unread() {
      const box = await http<{ unreadItemCount?: number }>('GET', `${GRAPH}/mailFolders/inbox?$select=unreadItemCount`)
      return box.unreadItemCount ?? null
    },
    async searchMail(query, limit) {
      // Graph's search over every folder; a quote would end the search string, so none go in.
      const q = encodeURIComponent(`"${query.replace(/["\\]/g, ' ')}"`)
      const [page, skip] = await Promise.all([
        http<{ value?: (GraphMessage & { parentFolderId?: string })[] }>('GET', `${GRAPH}/messages?$search=${q}&$top=${limit}&$select=${SUMMARY_FIELDS},parentFolderId`),
        trashFolders()
      ])
      // Deleted Items and Junk stay out, as Gmail's search leaves out Trash and Spam.
      return (page.value ?? []).filter((m) => !m.parentFolderId || !skip.has(m.parentFolderId)).map((m) => outlookSummary(accountId, m))
    },
    async get(id) {
      const m = await http<GraphMessage>(
        'GET',
        `${msg(id)}?$select=${SUMMARY_FIELDS},toRecipients,ccRecipients,replyTo,body,internetMessageId`,
        undefined,
        { Prefer: 'outlook.body-content-type="html"' }
      )
      let files: { name: string; size: number }[] = []
      if (m.hasAttachments) {
        const a = await http<{ value?: { name?: string; size?: number; isInline?: boolean }[] }>(
          'GET',
          `${msg(id)}/attachments?$select=name,size,isInline`
        )
        files = (a.value ?? []).filter((f) => !f.isInline).map((f) => ({ name: f.name ?? 'file', size: f.size ?? 0 }))
      }
      const html = m.body?.contentType?.toLowerCase() === 'html' ? (m.body.content ?? '') : null
      return {
        ...outlookSummary(accountId, m),
        to: (m.toRecipients ?? []).map(person),
        cc: (m.ccRecipients ?? []).map(person),
        replyTo: (m.replyTo ?? []).map(person),
        html,
        text: html === null ? (m.body?.content ?? '') : null,
        messageId: m.internetMessageId ?? null,
        references: null,
        files
      }
    },
    setRead: (id, read) => http('PATCH', msg(id), { isRead: read }).then(() => undefined),
    // `archive` is a well-known folder name in Graph: the mailbox's own Archive.
    archive: (id) => http('POST', `${msg(id)}/move`, { destinationId: 'archive' }).then(() => undefined),
    async send(mail, draft) {
      const message = { subject: mail.subject, toRecipients: recipients(mail.to), ccRecipients: recipients(mail.cc) }
      if (mail.reply) {
        // Graph writes the quoted original itself and keeps the thread; `comment` is the new text.
        const verb = mail.reply.all ? (draft ? 'createReplyAll' : 'replyAll') : draft ? 'createReply' : 'reply'
        await http('POST', `${msg(mail.reply.mail.id)}/${verb}`, { message, comment: mail.text }, undefined, SEND_CALL_MS)
        return
      }
      const full = { ...message, body: { contentType: 'Text', content: mail.text } }
      if (draft) await http('POST', `${GRAPH}/messages`, full, undefined, SEND_CALL_MS)
      else await http('POST', `${GRAPH}/sendMail`, { message: full, saveToSentItems: true }, undefined, SEND_CALL_MS)
    },
    async searchPeople(query) {
      // Graph's mail search, one call; a quote would end the search string, so none go in.
      const q = encodeURIComponent(`"${query.replace(/["\\]/g, ' ')}"`)
      const page = await http<{ value?: GraphMessage[] }>('GET', `${GRAPH}/messages?$search=${q}&$top=15&$select=from,toRecipients,ccRecipients`)
      return (page.value ?? []).flatMap((m) => [person(m.from), ...(m.toRecipients ?? []).map(person), ...(m.ccRecipients ?? []).map(person)])
    },
    async attachment(id, index, cap) {
      // The same list and order as `get` (not inline), then the one file read whole.
      const list = await http<{ value?: { id: string; isInline?: boolean; size?: number }[] }>('GET', `${msg(id)}/attachments?$select=id,isInline,size`)
      const file = (list.value ?? []).filter((f) => !f.isInline)[index]
      if (!file || (file.size ?? 0) > cap * 1.4 + 4096) return null
      const one = await http<{ name?: string; contentType?: string; contentBytes?: string }>('GET', `${msg(id)}/attachments/${encodeURIComponent(file.id)}`, undefined, undefined, FILE_CALL_MS)
      if (!one.contentBytes) return null
      return { name: one.name ?? 'file', type: one.contentType ?? 'application/octet-stream', base64: one.contentBytes }
    },
    async inlineImages(id, cap) {
      // contentId and contentBytes belong to fileAttachment: the list selects base fields only,
      // then each small inline attachment is read whole.
      const list = await http<{ value?: { id: string; isInline?: boolean; size?: number }[] }>(
        'GET',
        `${msg(id)}/attachments?$select=id,isInline,size`
      )
      let budget = INLINE_IMAGE_BYTES * 1.4
      const small = (list.value ?? []).filter((a) => a.isInline && (a.size ?? 0) <= cap * 1.4 + 2048 && (budget -= a.size ?? 0) >= 0)
      const out: Record<string, string> = {}
      await pool(small, 4, async (a) => {
        const one = await http<{ contentId?: string; contentBytes?: string }>('GET', `${msg(id)}/attachments/${encodeURIComponent(a.id)}`).catch(() => null)
        if (one?.contentId && one.contentBytes) out[cidOf(one.contentId)] = one.contentBytes
      })
      return out
    }
  }
}

/**
 * Longest wait for one call to Google or Microsoft. A request usually needs a token renewal and
 * the call (24 s at most); requests that may chain more answer early instead (worker: within,
 * settle), as Orca ends a panel request after 30 s.
 */
export const CALL_MS = 12_000
/** A whole attached file (up to 15 MB) may take longer than one usual call. */
export const FILE_CALL_MS = 25_000

/**
 * A send waits longer: cut short, it may still have gone out, and the person would send it twice.
 * The worker answers the panel at 20 s anyway ("pending") and lets this finish.
 */
export const SEND_CALL_MS = 60_000

/** One HTTP call to a provider, with the errors the panel understands. */
export async function call<T>(
  token: string,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  timeoutMs = CALL_MS
): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    throw fail('unavailable', `Cannot reach the mail server: ${(error as Error).message}`)
  }
  if (response.status === 401) throw fail('expired', 'The mail server refused the token (401).', 401)
  if (response.status === 429) throw fail('rate_limited', 'Too many calls to the mail server. Wait a minute, then try again.', 429)
  if (response.status === 404) throw fail('conflict', 'This mail is no longer there.', 404)
  if (!response.ok) {
    const text = (await response.text().catch(() => '')).slice(0, 300)
    throw fail('action_failed', `The mail server answered ${response.status}${text ? `: ${text}` : ''}`, response.status)
  }
  const text = await response.text()
  return (text ? JSON.parse(text) : null) as T
}
