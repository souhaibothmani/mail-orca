// Gmail (Gmail API), Outlook (Microsoft Graph) and Zoho Mail behind one shape, so the worker does not care.
import { INLINE_IMAGE_BYTES } from './images'
import { buildRaw, decodeHeader, fromBase64Url, htmlToText, parseAddresses, parseMessage, quote, toBase64Url } from './mime'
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
  /** A page of the Sent folder, newest first; each row also has its `to`. */
  listSent(cursor: string | null): Promise<Page>
  /**
   * The conversation a mail is part of, oldest first, the mail itself included (from, to, date and
   * the first words of each; no bodies). At most THREAD_MAX, the newest kept.
   */
  thread(mail: MailFull): Promise<MailSummary[]>
  /**
   * One mail in full. `raw`, when given, is what the provider needs later for the mail's files and
   * images; the worker keeps it with the opened mail and passes it back, so the mail is not read again.
   */
  get(id: string): Promise<MailFull & { raw?: unknown }>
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
  inlineImages(id: string, cap: number, raw?: unknown): Promise<Record<string, string>>
  /**
   * The `index`-th attached file of a mail (the order of `MailFull.files`) as base64, or null when
   * it is not there or bigger than `cap` bytes.
   */
  attachment(id: string, index: number, cap: number, raw?: unknown): Promise<{ name: string; type: string; base64: string } | null>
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
/** Messages of one conversation, at most (the newest are kept). */
export const THREAD_MAX = 50

/** A conversation: oldest first, each message once, the newest THREAD_MAX. */
export function threadOrder(rows: MailSummary[]): MailSummary[] {
  const seen = new Set<string>()
  const one = rows.filter((m) => !seen.has(m.id) && seen.add(m.id))
  return one.sort((a, b) => a.date - b.date).slice(-THREAD_MAX)
}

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
  const to = header(m, 'To')
  return {
    ...(to !== null ? { to: parseAddresses(to) } : {}),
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
export function gmailBody(payload: GPart | undefined): { html: string | null; text: string | null; files: MailFull['files']; parts: GPart[] } {
  let html: string | null = null
  let text: string | null = null
  const files: MailFull['files'] = []
  const parts: GPart[] = []
  const walk = (p: GPart | undefined) => {
    if (!p) return
    if (p.filename && p.body?.attachmentId) {
      const cid = cidOf(p.headers?.find((h) => h.name.toLowerCase() === 'content-id')?.value)
      files.push({ name: p.filename, size: p.body.size ?? 0, ...(cid ? { cid } : {}) })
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

/** What a Gmail mail keeps for its files and images: the parts only, not the text. */
type GmailRaw = { files: GPart[]; inline: { cid: string; size: number; data?: string; attachmentId?: string }[] }

const isGmailRaw = (v: unknown): v is GmailRaw => !!v && Array.isArray((v as GmailRaw).files) && Array.isArray((v as GmailRaw).inline)

function gmailRaw(payload: GPart | undefined, parts = gmailBody(payload).parts): GmailRaw {
  const files = parts.map((p) => ({ filename: p.filename, mimeType: p.mimeType, body: { size: p.body?.size, attachmentId: p.body?.attachmentId } }))
  const inline: GmailRaw['inline'] = []
  const walk = (p: GPart | undefined) => {
    if (!p) return
    const pid = p.headers?.find((h) => h.name.toLowerCase() === 'content-id')?.value
    // Any type: some senders mark images application/octet-stream; the bytes decide later.
    if (pid) inline.push({ cid: cidOf(pid), size: p.body?.size ?? 0, data: p.body?.data, attachmentId: p.body?.attachmentId })
    for (const c of p.parts ?? []) walk(c)
  }
  walk(payload)
  return { files, inline }
}

export function gmail(accountId: string, me: Person, http: Http): MailApi {
  // `fields`: only what a row needs, so each answer is small.
  const meta = (id: string) =>
    http<GMessage>(
      'GET',
      `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&fields=id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers)`
    )
  /** The parts of a mail for its files and images: the kept ones, else one read of the mail. */
  const rawOf = async (id: string, raw: unknown) =>
    isGmailRaw(raw) ? raw : gmailRaw((await http<GMessage>('GET', `${GMAIL}/messages/${id}?format=full`)).payload)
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
    async thread(mail) {
      const t = await http<{ messages?: GMessage[] }>(
        'GET',
        `${GMAIL}/threads/${encodeURIComponent(mail.threadId)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date&fields=messages(id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers))`
      )
      // Trash, spam and drafts stay out, as in Gmail's own conversation view (a draft was never sent).
      const rows = (t.messages ?? []).filter((m) => !(m.labelIds ?? []).some((l) => l === 'TRASH' || l === 'SPAM' || l === 'DRAFT')).map((m) => gmailSummary(accountId, m))
      return threadOrder(rows)
    },
    async listSent(cursor) {
      const page = await http<{ messages?: { id: string }[]; nextPageToken?: string }>(
        'GET',
        `${GMAIL}/messages?labelIds=SENT&maxResults=${PAGE_SIZE}${cursor ? `&pageToken=${encodeURIComponent(cursor)}` : ''}`
      )
      const mails = await pool((page.messages ?? []).map((m) => m.id), 8, async (id) =>
        http<GMessage>(
          'GET',
          `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date&fields=id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers)`
        )
          .then((m) => gmailSummary(accountId, m))
          // A mail deleted between the list and the read is skipped, not the whole page.
          .catch(() => null)
      )
      return { mails: mails.filter((m): m is MailSummary => m !== null), next: page.nextPageToken ?? null }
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
        files: body.files,
        raw: gmailRaw(m.payload, body.parts)
      }
    },
    async attachment(id, index, cap, raw) {
      const part = (await rawOf(id, raw)).files[index]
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
        http<GMessage>('GET', `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&fields=payload(headers)`).catch(
          () => null
        )
      )
      return heads.flatMap((m) => (m ? ['From', 'To', 'Cc'].flatMap((h) => parseAddresses(header(m, h))) : []))
    },
    async inlineImages(id, cap, raw) {
      // The first ones, up to the budget of one mail.
      let budget = INLINE_IMAGE_BYTES
      const parts = (await rawOf(id, raw)).inline.filter((x) => x.size <= cap && (budget -= x.size) >= 0)
      const out: Record<string, string> = {}
      await pool(parts, 4, async ({ cid, data, attachmentId }) => {
        // A failure fails the whole read: the worker forgets it and tries again next time.
        if (!data && attachmentId) data = (await http<{ data?: string }>('GET', `${GMAIL}/messages/${id}/attachments/${attachmentId}`)).data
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
  sentDateTime?: string
  isRead?: boolean
  hasAttachments?: boolean
  internetMessageId?: string
  attachments?: GraphFile[]
}

/** An attachment as listed: no bytes. Kept with an opened mail, so its files need no second list. */
type GraphFile = { id: string; name?: string; size?: number; isInline?: boolean; contentType?: string }

const isGraphFiles = (v: unknown): v is GraphFile[] => Array.isArray(v)

const person = (a: GAddress | undefined): Person => ({ name: a?.emailAddress?.name ?? '', email: a?.emailAddress?.address ?? '' })
const recipients = (people: Person[]) => people.map((p) => ({ emailAddress: { address: p.email, ...(p.name ? { name: p.name } : {}) } }))

const SUMMARY_FIELDS = 'id,conversationId,from,sender,subject,bodyPreview,receivedDateTime,isRead,hasAttachments'
const FILE_FIELDS = 'id,name,size,isInline,contentType'

function outlookSummary(accountId: string, m: GraphMessage): MailSummary {
  return {
    ...(m.toRecipients ? { to: m.toRecipients.map(person) } : {}),
    accountId,
    id: m.id,
    threadId: m.conversationId ?? m.id,
    from: person(m.from ?? m.sender),
    subject: m.subject ?? '',
    snippet: m.bodyPreview ?? '',
    date: Date.parse(m.receivedDateTime ?? m.sentDateTime ?? '') || 0,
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
  /** A mail's attachments as listed: the kept list, else one call. */
  const filesOf = async (id: string, raw: unknown) =>
    isGraphFiles(raw) ? raw : ((await http<{ value?: GraphFile[] }>('GET', `${msg(id)}/attachments?$select=id,isInline,size`)).value ?? [])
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
    async thread(mail) {
      // Graph cannot sort a conversationId filter on the server: the order is made here. One page
      // (THREAD_MAX): a longer conversation shows THREAD_MAX of its messages, not always the newest.
      const cid = mail.threadId.replace(/'/g, "''")
      const [page, skip] = await Promise.all([
        http<{ value?: (GraphMessage & { parentFolderId?: string; isDraft?: boolean })[] }>(
          'GET',
          `${GRAPH}/messages?$filter=${encodeURIComponent(`conversationId eq '${cid}'`)}&$top=${THREAD_MAX}&$select=${SUMMARY_FIELDS},toRecipients,sentDateTime,parentFolderId,isDraft`
        ),
        trashFolders()
      ])
      // Deleted Items, Junk and drafts (never sent) stay out.
      return threadOrder((page.value ?? []).filter((m) => m.isDraft !== true && (!m.parentFolderId || !skip.has(m.parentFolderId))).map((m) => outlookSummary(accountId, m)))
    },
    async listSent(cursor) {
      const url =
        cursor && cursor.startsWith('https://graph.microsoft.com/')
          ? cursor
          : `${GRAPH}/mailFolders/sentitems/messages?$top=${PAGE_SIZE}&$select=${SUMMARY_FIELDS},toRecipients,sentDateTime&$orderby=sentDateTime%20desc`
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
      // The attachment list comes in the same call (no bytes): one call per mail, not two.
      const m = await http<GraphMessage>(
        'GET',
        `${msg(id)}?$select=${SUMMARY_FIELDS},toRecipients,ccRecipients,replyTo,body,internetMessageId&$expand=attachments($select=${FILE_FIELDS})`,
        undefined,
        { Prefer: 'outlook.body-content-type="html"' }
      )
      const listed = m.attachments ?? []
      const files = m.hasAttachments ? listed.filter((f) => !f.isInline).map((f) => ({ name: f.name ?? 'file', size: f.size ?? 0 })) : []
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
        files,
        raw: listed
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
    async attachment(id, index, cap, raw) {
      // The same list and order as `get` (not inline), then the one file read whole.
      const file = (await filesOf(id, raw)).filter((f) => !f.isInline)[index]
      if (!file || (file.size ?? 0) > cap * 1.4 + 4096) return null
      const one = await http<{ name?: string; contentType?: string; contentBytes?: string }>('GET', `${msg(id)}/attachments/${encodeURIComponent(file.id)}`, undefined, undefined, FILE_CALL_MS)
      if (!one.contentBytes) return null
      return { name: one.name ?? 'file', type: one.contentType ?? 'application/octet-stream', base64: one.contentBytes }
    },
    async inlineImages(id, cap, raw) {
      // contentId and contentBytes belong to fileAttachment: the list selects base fields only,
      // then each small inline attachment is read whole.
      let budget = INLINE_IMAGE_BYTES * 1.4
      const small = (await filesOf(id, raw)).filter((a) => a.isInline && (a.size ?? 0) <= cap * 1.4 + 2048 && (budget -= a.size ?? 0) >= 0)
      const out: Record<string, string> = {}
      await pool(small, 4, async (a) => {
        const one = await http<{ contentId?: string; contentBytes?: string }>('GET', `${msg(id)}/attachments/${encodeURIComponent(a.id)}`).catch(() => null)
        if (one?.contentId && one.contentBytes) out[cidOf(one.contentId)] = one.contentBytes
      })
      return out
    }
  }
}

// ---------- Zoho Mail ----------

/** Zoho Mail's API host, from its data centre (zoho.eu → https://mail.zoho.eu). */
export const zohoMailHost = (region: string) => `https://mail.${region}`

/** Whether a URL is Zoho Mail's API: its own token header, and ids too long for a JS number. */
export const isZohoMail = (url: string) => /^https:\/\/mail\.zoho(?:cloud)?\.[a-z.]+\/api\//.test(url)

/**
 * JSON with every whole number of 16 digits or more (outside strings) read as a string: Zoho's
 * message ids are longer than a JS number keeps exact (1796371255378014300).
 */
export function parseJsonLongIds(text: string): unknown {
  let out = ''
  let from = 0
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      continue
    }
    if ((c >= '0' && c <= '9') || c === '-') {
      let j = i + 1
      while (j < text.length && /[0-9.eE+-]/.test(text[j])) j++
      const num = text.slice(i, j)
      if (/^-?\d{16,}$/.test(num)) {
        out += `${text.slice(from, i)}"${num}"`
        from = j
      }
      i = j - 1
    }
  }
  return JSON.parse(out + text.slice(from))
}

type ZEnvelope<T> = { status?: { code?: number; description?: string }; data?: T }
type ZMail = {
  messageId?: string | number
  folderId?: string | number
  threadId?: string | number
  subject?: string
  sender?: string
  fromAddress?: string
  toAddress?: string
  ccAddress?: string
  summary?: string
  receivedTime?: string | number
  receivedtime?: string | number
  status?: string | number
  hasAttachment?: string | number | boolean
}

/** A row id: folder and message, as Zoho reads a mail by both (`<folderId>_<messageId>`). */
const zohoIds = (id: string) => {
  const m = /^(\d+)_(\d+)$/.exec(id)
  if (!m) throw fail('conflict', 'This mail is no longer there.', 404)
  return { folder: m[1], message: m[2] }
}

/** Zoho's addresses come HTML-escaped ("&lt;a@b.c&gt;"); "Not Provided" is none. */
const zohoPeople = (value: string | undefined) =>
  parseAddresses(unescapeSnippet(value ?? '')).filter((p) => p.email.includes('@'))

export function zohoSummary(accountId: string, m: ZMail): MailSummary | null {
  const message = String(m.messageId ?? '')
  const folder = String(m.folderId ?? '')
  if (!/^\d+$/.test(message) || !/^\d+$/.test(folder)) return null
  const email = unescapeSnippet(m.fromAddress ?? '').trim()
  const name = unescapeSnippet(m.sender ?? '').trim()
  return {
    accountId,
    id: `${folder}_${message}`,
    threadId: m.threadId ? String(m.threadId) : message,
    from: { name: name === email ? '' : name, email },
    subject: unescapeSnippet(m.subject ?? ''),
    snippet: unescapeSnippet(m.summary ?? ''),
    date: Number(m.receivedTime ?? m.receivedtime) || 0,
    // The list says "0" (unread) or "1"; the search says "unread" or "read".
    unread: m.status === '0' || m.status === 0 || m.status === 'unread',
    attachments: m.hasAttachment === '1' || m.hasAttachment === 1 || m.hasAttachment === true || m.hasAttachment === 'true'
  }
}

/** The search words as Zoho's search key: its own syntax (sender:, subject:, has:…) passes as is. */
export function zohoSearchKey(query: string): string | null {
  const q = query.trim()
  if (/(^|::|\s)(entire|content|sender|to|cc|subject|fileName|fileContent|has|in|label|fromDate|toDate|inclspamtrash):\S/i.test(q)) return q
  // Every word, anywhere in the mail ("::" is Zoho's AND); quotes and colons would change the meaning.
  const words = q.replace(/["':]+/g, ' ').split(/\s+/).filter(Boolean)
  return words.length ? words.map((w) => `entire:${w}`).join('::') : null
}

/** Each Zoho mailbox's Inbox folder id, read once (a failure is tried again later). */
const zohoFolders = new Map<string, Promise<{ inbox: string; sent: string | null }>>()
/** The last raw message read, per mailbox: opening, its images and its files read it once. */
const zohoRaw = new Map<string, { id: string; at: number; raw: Promise<string> }>()
const RAW_KEPT_MS = 2 * 60_000

export function zoho(accountId: string, zohoAccountId: string, region: string, me: Person, http: Http): MailApi {
  const base = `${zohoMailHost(region)}/api/accounts/${encodeURIComponent(zohoAccountId)}`
  const data = async <T>(method: string, url: string, body?: unknown, timeoutMs?: number) =>
    (await http<ZEnvelope<T>>(method, url, body, undefined, timeoutMs))?.data
  const folders = () => {
    let ids = zohoFolders.get(accountId)
    if (!ids) {
      ids = data<{ folderId?: string | number; folderType?: string }[]>('GET', `${base}/folders`).then((list) => {
        const of = (type: string) => (list ?? []).find((f) => f.folderType === type)?.folderId
        const found = of('Inbox')
        if (!found) throw fail('action_failed', 'Zoho Mail did not name an Inbox folder.')
        const sent = of('Sent')
        return { inbox: String(found), sent: sent ? String(sent) : null }
      })
      ids.catch(() => zohoFolders.delete(accountId))
      zohoFolders.set(accountId, ids)
    }
    return ids
  }
  const inbox = () => folders().then((f) => f.inbox)
  /** A change to one mail: the id goes in as a number, as Zoho reads it (a string would round it). */
  const update = (mode: string, id: string) =>
    http('PUT', `${base}/updatemessage`, `{"mode":${JSON.stringify(mode)},"messageId":[${zohoIds(id).message}]}`).then(() => undefined)
  /** The mail's whole source: text, HTML, files and images, as Apple Mail gives it. */
  const raw = (id: string): Promise<string> => {
    const kept = zohoRaw.get(accountId)
    if (kept && kept.id === id && Date.now() - kept.at < RAW_KEPT_MS) return kept.raw
    const { message } = zohoIds(id)
    const got = data<{ content?: string }>('GET', `${base}/messages/${message}/originalmessage`, undefined, FILE_CALL_MS).then((d) => {
      if (typeof d?.content !== 'string') throw fail('action_failed', 'Zoho Mail gave no source for this mail.')
      return d.content
    })
    got.catch(() => {
      if (zohoRaw.get(accountId)?.raw === got) zohoRaw.delete(accountId)
    })
    zohoRaw.set(accountId, { id, at: Date.now(), raw: got })
    return got
  }
  const search = async (key: string, limit: number) => {
    // Without receivedTime Zoho leaves out the last two minutes.
    const url = `${base}/messages/search?searchKey=${encodeURIComponent(key)}&start=1&limit=${limit}&receivedTime=${Date.now() + 60_000}`
    return (await data<ZMail[]>('GET', url)) ?? []
  }
  return {
    async list(cursor) {
      const folder = await inbox()
      const start = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 1
      const rows = (await data<ZMail[]>('GET', `${base}/messages/view?folderId=${folder}&start=${start}&limit=${PAGE_SIZE}`)) ?? []
      const mails = rows.map((m) => zohoSummary(accountId, m)).filter((m): m is MailSummary => m !== null)
      return { mails, next: rows.length >= PAGE_SIZE ? String(start + PAGE_SIZE) : null }
    },
    async thread(mail) {
      // Zoho groups a conversation under a threadId (it may be the first message's own id).
      if (!/^\d+$/.test(mail.threadId)) return [mail]
      // Sent replies and the recipients come only when asked for.
      const rows = (await data<ZMail[]>('GET', `${base}/messages/view?threadId=${mail.threadId}&start=1&limit=${THREAD_MAX}&includesent=true&includeto=true`)) ?? []
      // Only this conversation's rows, whatever Zoho answers for a threadId it does not know.
      const ours = rows.filter((m) => String(m.threadId ?? '') === mail.threadId || String(m.messageId ?? '') === mail.threadId)
      const list = ours.flatMap((m) => {
        const row = zohoSummary(accountId, m)
        return row ? [{ ...row, to: zohoPeople(m.toAddress) }] : []
      })
      return threadOrder(list.some((m) => m.id === mail.id) ? list : [...list, mail])
    },
    async listSent(cursor) {
      const folder = (await folders()).sent
      if (!folder) throw fail('action_failed', 'Zoho Mail did not name a Sent folder.')
      const start = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 1
      const rows = (await data<ZMail[]>('GET', `${base}/messages/view?folderId=${folder}&start=${start}&limit=${PAGE_SIZE}`)) ?? []
      // Who it went to: only here, not on Inbox rows (they are kept and sent to the panel often).
      const mails = rows.flatMap((m) => {
        const row = zohoSummary(accountId, m)
        return row ? [{ ...row, to: zohoPeople(m.toAddress) }] : []
      })
      return { mails, next: rows.length >= PAGE_SIZE ? String(start + PAGE_SIZE) : null }
    },
    async unread() {
      // Zoho's folders carry no count: the unread mails themselves, up to 200.
      const folder = await inbox()
      const rows = await data<ZMail[]>('GET', `${base}/messages/view?folderId=${folder}&status=unread&start=1&limit=200`)
      return rows ? rows.length : null
    },
    async get(id) {
      const { folder, message } = zohoIds(id)
      const [source, details] = await Promise.all([raw(id), data<ZMail>('GET', `${base}/folders/${folder}/messages/${message}/details`)])
      const p = parseMessage(source)
      const h = p.headers
      const summary = details ? zohoSummary(accountId, { ...details, folderId: folder, messageId: message }) : null
      const full: MailFull & { raw: string } = {
        accountId,
        id,
        threadId: summary?.threadId ?? message,
        from: parseAddresses(h.from)[0] ?? summary?.from ?? { name: '', email: '' },
        subject: decodeHeader(h.subject ?? '') || (summary?.subject ?? ''),
        snippet: summary?.snippet ?? '',
        date: summary?.date || Date.parse(h.date ?? '') || 0,
        unread: summary?.unread ?? false,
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
        raw: source
      }
      return full
    },
    setRead: (id, read) => update(read ? 'markAsRead' : 'markAsUnread', id),
    // Zoho's own Archive: the mail leaves the Inbox list and stays findable.
    archive: (id) => update('archiveMails', id),
    async send(mail, draft) {
      const original = mail.reply?.mail
      // The quote is written here, as for Gmail.
      const text = original ? `${mail.text}\n\n${quote(original, original.text ?? htmlToText(original.html ?? ''))}` : mail.text
      const body: Record<string, string> = { fromAddress: me.email, subject: mail.subject, content: text, mailFormat: 'plaintext' }
      if (mail.to.length) body.toAddress = mail.to.map((p) => p.email).join(',')
      if (mail.cc.length) body.ccAddress = mail.cc.map((p) => p.email).join(',')
      if (draft) {
        // A reply's draft names the mail it answers, so it stays in the thread when sent.
        if (original?.messageId) {
          body.inReplyTo = original.messageId.trim()
          body.refHeader = `${original.references ?? ''} ${original.messageId}`.trim().replace(/\s+/g, ' ')
        }
        await http('POST', `${base}/messages`, { ...body, mode: 'draft' }, undefined, SEND_CALL_MS)
      } else if (original) {
        await http('POST', `${base}/messages/${zohoIds(original.id).message}`, { ...body, action: 'reply' }, undefined, SEND_CALL_MS)
      } else {
        await http('POST', `${base}/messages`, body, undefined, SEND_CALL_MS)
      }
    },
    async searchMail(query, limit, known) {
      const key = zohoSearchKey(query)
      if (!key) return []
      // Spam and Trash stay out unless the search asks (inclspamtrash:true).
      const rows = await search(key, limit)
      return rows.map((m) => zohoSummary(accountId, m)).flatMap((m) => (m ? [known.get(m.id) ?? m] : []))
    },
    async searchPeople(query) {
      const key = zohoSearchKey(query.replace(/(^|\s)[-+]+/g, '$1'))
      if (!key) return []
      const rows = await search(key, 10)
      return rows.flatMap((m) => [...zohoPeople(m.sender && m.fromAddress ? `"${unescapeSnippet(m.sender).replace(/["\\]/g, '')}" <${m.fromAddress}>` : m.fromAddress), ...zohoPeople(m.toAddress), ...zohoPeople(m.ccAddress)])
    },
    async attachment(id, index, cap, kept) {
      const p = parseMessage(typeof kept === 'string' ? kept : await raw(id), { files: true })
      const file = p.files[index]
      const bytes = p.fileData?.[index]
      if (!file || !bytes || file.size > cap) return null
      return { name: file.name, type: bytes.type, base64: bytes.base64 }
    },
    async inlineImages(id, cap, kept) {
      const out: Record<string, string> = {}
      let budget = INLINE_IMAGE_BYTES
      for (const [cid, img] of Object.entries(parseMessage(typeof kept === 'string' ? kept : await raw(id), { inline: true }).inline)) if (img.size <= cap && (budget -= img.size) >= 0) out[cid] = img.base64
      return out
    }
  }
}

/**
 * Longest wait for one call to Google, Microsoft or Zoho. A request usually needs a token renewal and
 * the call (24 s at most); requests that may chain more answer early instead (worker: within,
 * settle), as Orca ends a panel request after 30 s.
 */
export const CALL_MS = 12_000
/** A whole attached file (up to 100 MB) may take longer than one usual call. */
export const FILE_CALL_MS = 120_000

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
        // Zoho Mail wants its own word in front of the token.
        Authorization: `${isZohoMail(url) ? 'Zoho-oauthtoken' : 'Bearer'} ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers
      },
      // A string is JSON already written (Zoho's long ids go in as numbers).
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    throw fail('unavailable', `Cannot reach the mail server: ${(error as Error).message}`)
  }
  // Zoho may say a token is bad with another status: its error code tells.
  if (response.status === 401 || (isZohoMail(url) && !response.ok && /INVALID_OAUTHTOKEN/.test(await response.clone().text().catch(() => '')))) throw fail('expired', 'The mail server refused the token (401).', 401)
  if (response.status === 429) throw fail('rate_limited', 'Too many calls to the mail server. Wait a minute, then try again.', 429)
  if (response.status === 404) throw fail('conflict', 'This mail is no longer there.', 404)
  if (!response.ok) {
    const text = (await response.text().catch(() => '')).slice(0, 300)
    throw fail('action_failed', `The mail server answered ${response.status}${text ? `: ${text}` : ''}`, response.status)
  }
  const text = await response.text()
  if (!text) return null as T
  return (isZohoMail(url) ? parseJsonLongIds(text) : JSON.parse(text)) as T
}
