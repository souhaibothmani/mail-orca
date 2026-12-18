// Runs src/worker.ts's activate(orca) over a mock host, with fake Google and Microsoft behind fetch.
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { fromBase64Url, toBase64Url } from './mime'
import * as main from './worker'

// Notifications go through Orca's fallback in tests, also on a Mac with alerter installed.
main.useNotifyOptions({ alerter: null })

type Call = { method: string; url: string; body: unknown; auth?: string }

const idToken = (claims: object) => `x.${toBase64Url(JSON.stringify(claims))}.y`

/** A small Gmail + Outlook. Access tokens: "ga-N" / "ma-N"; refresh tokens: "gr" / "mr-N". */
function fakeMail(options: { gmailRevoked?: boolean } = {}) {
  const calls: Call[] = []
  /** A Gmail mail's text other than "Body of <id>" (e.g. a very long one). */
  const bodies = new Map<string, string>()
  /** Gmail's inbox in pages of one mail. */
  const paged = { on: false }
  let issued = 0
  const expired = new Set<string>()
  const gmail = [
    {
      id: 'g1',
      threadId: 'gt1',
      labelIds: ['INBOX', 'UNREAD'],
      snippet: 'Hi &amp; bye',
      internalDate: '3000',
      from: 'Ann <ann@a.com>',
      subject: 'Plan'
    },
    { id: 'g2', threadId: 'gt2', labelIds: ['INBOX'], snippet: 'old', internalDate: '1000', from: 'bob@b.io', subject: 'Old' },
    // The first message of g1's conversation, sent by me (not in the inbox).
    { id: 'g0', threadId: 'gt1', labelIds: ['SENT'], snippet: 'Can you send the plan?', internalDate: '2000', from: 'Me G <me@gmail.com>', subject: 'Plan' },
    // A draft reply in the same conversation: never shown in it.
    { id: 'gd', threadId: 'gt1', labelIds: ['DRAFT'], snippet: 'unsent', internalDate: '4000', from: 'Me G <me@gmail.com>', subject: 'Unsent' }
  ]
  const outlook = [
    {
      id: 'o1',
      conversationId: 'oc1',
      from: { emailAddress: { name: 'Cy', address: 'cy@c.io' } },
      subject: 'Hello',
      bodyPreview: 'preview',
      receivedDateTime: new Date(2000).toISOString(),
      isRead: false,
      hasAttachments: true
    }
  ]
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const raw = init?.body
    let body: Record<string, any> = {}
    if (raw instanceof URLSearchParams) {
      const form: Record<string, string> = {}
      raw.forEach((v, k) => (form[k] = v))
      body = form
    } else if (raw) body = JSON.parse(String(raw))
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
    calls.push({ method, url, body, auth })

    if (url === 'https://oauth2.googleapis.com/token') {
      if (body.grant_type === 'refresh_token' && options.gmailRevoked)
        return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400)
      issued += 1
      return json({
        access_token: `ga-${issued}`,
        expires_in: 3600,
        ...(body.grant_type === 'authorization_code'
          ? { refresh_token: 'gr', id_token: idToken({ email: 'Me@Gmail.com', name: 'Me G' }) }
          : {})
      })
    }
    if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
      issued += 1
      return json({
        access_token: `ma-${issued}`,
        refresh_token: `mr-${issued}`,
        expires_in: 3600,
        id_token: idToken({ preferred_username: 'me@outlook.com', name: 'Me O' })
      })
    }
    if (auth && expired.has(auth.slice(7))) return new Response('', { status: 401 })

    const G = 'https://gmail.googleapis.com/gmail/v1/users/me'
    if (url.startsWith(G)) {
      const path = url.slice(G.length)
      if (path.startsWith('/messages?maxResults=25&q=')) {
        // The mail search: by subject or sender in the fake mails.
        const q = decodeURIComponent(path.split('&q=')[1]).toLowerCase()
        if (q === 'gmail-down') return new Response('', { status: 503 })
        return json({ messages: gmail.filter((m) => `${m.subject} ${m.from}`.toLowerCase().includes(q)).map((m) => ({ id: m.id })) })
      }
      if (path.startsWith('/messages?maxResults=6&q=')) {
        const q = decodeURIComponent(path.split('&q=')[1]).toLowerCase()
        return json({ messages: q.startsWith('ruben') ? [{ id: 'g1' }] : [] })
      }
      if (path.startsWith('/messages?labelIds=SENT')) return json({ messages: [{ id: 'g2' }] })
      const th = /^\/threads\/([^?]+)\?/.exec(path)
      if (th)
        return json({
          messages: gmail
            .filter((m) => m.threadId === th[1])
            .map((m) => ({ id: m.id, threadId: m.threadId, labelIds: m.labelIds, snippet: m.snippet, internalDate: m.internalDate, payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }, { name: 'To', value: 'Me G <me@gmail.com>' }] } }))
        })
      if (path.startsWith('/messages?labelIds=INBOX&labelIds=UNREAD'))
        return json({
          messages: gmail.filter((m) => m.labelIds.includes('INBOX') && m.labelIds.includes('UNREAD')).map((m) => ({ id: m.id }))
        })
      if (path.startsWith('/messages?labelIds=INBOX')) {
        const rows = gmail.filter((m) => m.labelIds.includes('INBOX')).map((m) => ({ id: m.id, threadId: m.threadId }))
        // Paged (one mail per page) when a test asks: the page token is the index of the next mail.
        if (!paged.on) return json({ messages: rows })
        const at = Number(/pageToken=(\d+)/.exec(path)?.[1] ?? 0)
        return json({ messages: rows.slice(at, at + 1), ...(at + 1 < rows.length ? { nextPageToken: String(at + 1) } : {}) })
      }
      if (path === '/labels/INBOX') return json({ messagesUnread: gmail.filter((m) => m.labelIds.includes('UNREAD')).length })
      const one = /^\/messages\/([^/?]+)(\?format=(\w+).*)?$/.exec(path)
      if (one && method === 'GET') {
        const m = gmail.find((x) => x.id === one[1])
        if (!m) return new Response('', { status: 404 })
        const headers = [
          { name: 'From', value: m.from },
          { name: 'Subject', value: m.subject },
          { name: 'To', value: 'Me G <me@gmail.com>' },
          { name: 'Cc', value: 'Ruben Van Dam <ruben@boi.test>' },
          { name: 'Message-ID', value: `<${m.id}@a.com>` }
        ]
        // g0 (the start of g1's conversation) has a contract, and the same logo as g1 (a forward).
        if (one[3] === 'full' && m.id === 'g0')
          return json({
            id: m.id,
            threadId: m.threadId,
            labelIds: m.labelIds,
            payload: {
              mimeType: 'multipart/mixed',
              headers,
              parts: [
                { mimeType: 'text/plain', body: { data: toBase64Url(`Body of ${m.id}`) } },
                { mimeType: 'application/pdf', filename: 'contract.pdf', body: { attachmentId: 'att-pdf', size: 3 } },
                { mimeType: 'image/jpeg', filename: 'logo.jpg', body: { attachmentId: 'att-logo0', size: 4 } }
              ]
            }
          })
        if (one[3] === 'full' && m.id === 'g1')
          return json({
            id: m.id,
            threadId: m.threadId,
            labelIds: m.labelIds,
            payload: {
              mimeType: 'multipart/related',
              headers,
              parts: [
                { mimeType: 'text/plain', body: { data: toBase64Url(`Body of ${m.id}`) } },
                {
                  mimeType: 'image/jpeg',
                  filename: 'logo.jpg',
                  headers: [{ name: 'Content-ID', value: '<logo@boi>' }],
                  body: { attachmentId: 'att-logo', size: 4 }
                }
              ]
            }
          })
        return json({
          id: m.id,
          threadId: m.threadId,
          labelIds: m.labelIds,
          snippet: m.snippet,
          internalDate: m.internalDate,
          payload: { mimeType: 'text/plain', headers, body: { data: toBase64Url(bodies.get(m.id) ?? `Body of ${m.id}`) } }
        })
      }
      if (path === '/messages/g0/attachments/att-pdf') return json({ data: 'JVBE' }) // "%PD"
      if (path === '/messages/g1/attachments/att-logo') return json({ data: '_9j_4A' }) // ff d8 ff e0: a JPEG start, base64url as Gmail sends it
      const mod = /^\/messages\/([^/]+)\/modify$/.exec(path)
      if (mod) {
        const m = gmail.find((x) => x.id === mod[1])
        if (!m) return new Response('', { status: 404 })
        m.labelIds = m.labelIds.filter((l) => !(body.removeLabelIds ?? []).includes(l)).concat(body.addLabelIds ?? [])
        return json(m)
      }
      if (path === '/messages/send' || path === '/drafts') return json({ id: 'sent' })
    }

    const M = 'https://graph.microsoft.com/v1.0/me'
    if (url.startsWith(M)) {
      const path = url.slice(M.length)
      if (path.startsWith('/mailFolders/inbox/messages')) return json({ value: outlook })
      if (path.startsWith('/messages?$filter=')) {
        calls.at(-1)!.url = decodeURIComponent(url)
        return json({
          value: [
            { id: 'o1', conversationId: 'oc1', subject: 'Report', receivedDateTime: '2026-12-02T10:00:00Z', from: { emailAddress: { address: 'cfo@corp.test' } }, isDraft: false },
            { id: 'o-draft', conversationId: 'oc1', subject: 'Re: Report', receivedDateTime: '2026-12-03T10:00:00Z', isDraft: true },
            { id: 'o-junk', conversationId: 'oc1', subject: 'Report', receivedDateTime: '2026-12-03T11:00:00Z', parentFolderId: 'F-JUNK', isDraft: false }
          ]
        })
      }
      if (path.startsWith('/mailFolders/sentitems/messages'))
        return json({
          value: [{ id: 'os1', subject: 'Sent one', isRead: true, sentDateTime: '2026-12-01T10:00:00Z', from: { emailAddress: { address: 'me@outlook.com' } }, toRecipients: [{ emailAddress: { name: 'Bob', address: 'bob@b.io' } }] }]
        })
      if (path.startsWith('/messages?$search=')) {
        calls.at(-1)!.url = decodeURIComponent(url)
        if (url.includes('$select=id,')) {
          // The mail search: a mail in another folder, with all summary fields.
          const q = decodeURIComponent(url.split('$search=')[1].split('&')[0]).replace(/"/g, '').toLowerCase()
          return json({
            value: q.includes('plan')
              ? [
                  { id: 'o-arch', conversationId: 'c', parentFolderId: 'F-ARCHIVE', from: { emailAddress: { name: 'Ivy', address: 'ivy@north.test' } }, subject: 'Plan archived', bodyPreview: 'old', receivedDateTime: new Date(9000).toISOString(), isRead: true, hasAttachments: false },
                  { id: 'o-junk', conversationId: 'j', parentFolderId: 'F-JUNK', from: { emailAddress: { name: 'Spam', address: 'x@spam.test' } }, subject: 'Plan cheap', bodyPreview: 'x', receivedDateTime: new Date(9500).toISOString(), isRead: false, hasAttachments: false }
                ]
              : []
          })
        }
        return json({
          value: [{ from: { emailAddress: { name: 'Rubi Lane', address: 'rubi@lane.test' } }, toRecipients: [], ccRecipients: [] }]
        })
      }
      if (path.startsWith('/mailFolders/inbox?')) return json({ unreadItemCount: outlook.filter((m) => !m.isRead).length })
      if (path.startsWith('/mailFolders/deleteditems?')) return json({ id: 'F-TRASH' })
      if (path.startsWith('/mailFolders/junkemail?')) return json({ id: 'F-JUNK' })
      const one = /^\/messages\/([^/?]+)(\/(\w+))?/.exec(path)
      if (one) {
        const m = outlook.find((x) => x.id === one[1])
        if (!m) return new Response('', { status: 404 })
        if (!one[3] && method === 'GET')
          return json({
            ...m,
            toRecipients: [{ emailAddress: { address: 'me@outlook.com' } }],
            body: { contentType: 'html', content: '<p>Hi</p>' },
            // The attachment list comes in the same call when it is asked for.
            ...(url.includes('$expand=attachments(')
              ? {
                  attachments: [
                    { id: 'att-0', name: 'a.pdf', size: 10, isInline: false, contentType: 'application/pdf' },
                    { id: 'att-1', name: 'logo.png', size: 5, isInline: true, contentType: 'image/png' }
                  ]
                }
              : {})
          })
        if (!one[3] && method === 'PATCH') return json(Object.assign(m, body))
        if (one[3] === 'attachments' && url.includes('/attachments/att-0'))
          return json({ name: 'a.pdf', contentType: 'application/pdf', contentBytes: 'JVBERi0x' }) // %PDF-1
        if (one[3] === 'attachments' && url.includes('/attachments/att-1'))
          return json({ contentId: '<logo@o>', contentType: 'image/png', contentBytes: 'iVBORw0KGgo=' })
        if (one[3] === 'attachments')
          return json({
            value: [
              { id: 'att-0', name: 'a.pdf', size: 10, isInline: false },
              { id: 'att-1', name: 'logo.png', size: 5, isInline: true }
            ]
          })
        if (one[3] === 'move') {
          outlook.splice(outlook.indexOf(m), 1)
          return json({ id: 'moved' }, 201)
        }
        return new Response('', { status: 202 })
      }
      if (path === '/sendMail') return new Response('', { status: 202 })
      if (path === '/messages' && method === 'POST') return json({ id: 'draft' }, 201)
    }
    return new Response('', { status: 404 })
  }) as typeof fetch
  return { calls, gmail, outlook, expired, bodies, paged, realFetch: original, restore: () => (globalThis.fetch = original) }
}

/** The kept people index, after the worker's delayed write. */
async function peopleOf(worker: Awaited<ReturnType<typeof mountWorker>>) {
  await new Promise((r) => setTimeout(r, 2100))
  return worker.host.data().storage.people
}

let restore: (() => void) | null = null
afterEach(() => restore?.())

/** Adds one Google and one Microsoft login app; answers their ids. */
async function addApps(worker: Awaited<ReturnType<typeof mountWorker>>) {
  await worker.request('app.save', { provider: 'gmail', label: 'Personal', clientId: 'gid', clientSecret: 'gsecret' })
  const st = await worker.request('app.save', { provider: 'outlook', label: 'Microsoft', clientId: 'mid' })
  const id = (p: string) => st.apps.find((a) => a.provider === p)?.id ?? ''
  return { gmail: id('gmail'), outlook: id('outlook') }
}

const appIdOf = async (worker: Awaited<ReturnType<typeof mountWorker>>, provider: string) =>
  (await worker.request('accounts.list')).apps.find((a) => a.provider === provider)?.id ?? ''

/** Connects one mailbox through the paste path (the address the browser lands on). */
async function connect(worker: Awaited<ReturnType<typeof mountWorker>>, provider: 'gmail' | 'outlook') {
  const { flowId, url } = await worker.request('account.start', { appId: await appIdOf(worker, provider) })
  const state = new URL(url).searchParams.get('state')
  const redirect = new URL(url).searchParams.get('redirect_uri')
  return worker.request('account.finish', { flowId, redirect: `${redirect}?state=${state}&code=c-${provider}` })
}

async function ready(options: { gmailRevoked?: boolean; keychain?: boolean } = {}) {
  const api = fakeMail(options)
  restore = api.restore
  const host = mockHost(options.keychain ? { results: { 'secrets.protection': { status: 'os-keyring' } } } : {})
  const worker = await mountWorker(main, { host })
  await addApps(worker)
  await connect(worker, 'gmail')
  await connect(worker, 'outlook')
  return { api, host, worker }
}

test('setup and sign-in: PKCE address, code exchange, refresh token kept in the keychain', async () => {
  const api = fakeMail()
  restore = api.restore
  const host = mockHost({ results: { 'secrets.protection': { status: 'os-keyring' } } })
  const worker = await mountWorker(main, { host })
  let st = await worker.request('accounts.list')
  assert.deepEqual(st.apps, [])
  await assert.rejects(worker.request('account.start', { appId: 'nope' }), /login app is gone/)
  await assert.rejects(worker.request('app.save', { provider: 'gmail', label: 'X', clientId: 'gid' }), /needs its client secret/)
  const ids = await addApps(worker)
  st = await worker.request('accounts.list')
  assert.deepEqual(
    st.apps.map((a) => [a.provider, a.label, a.clientId, a.hasSecret]),
    [
      ['gmail', 'Personal', 'gid', true],
      ['outlook', 'Microsoft', 'mid', true]
    ]
  )
  assert.equal(JSON.stringify(st).includes('gsecret'), false, 'the panel never sees the secret')
  assert.equal(host.data().secrets[`app.${ids.gmail}.secret`], 'gsecret')

  const { flowId, url } = await worker.request('account.start', { appId: ids.gmail })
  const u = new URL(url)
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(u.searchParams.get('access_type'), 'offline')
  assert.match(u.searchParams.get('scope') ?? '', /gmail\.modify/)
  assert.match(u.searchParams.get('redirect_uri') ?? '', /^http:\/\/127\.0\.0\.1:\d+\/$/)

  // An address from another sign-in is refused, and the flow stays open for the right one.
  await assert.rejects(
    worker.request('account.finish', { flowId, redirect: `${u.searchParams.get('redirect_uri')}?state=nope&code=x` }),
    /another sign-in/
  )
  st = await worker.request('account.finish', {
    flowId,
    redirect: `${u.searchParams.get('redirect_uri')}?state=${u.searchParams.get('state')}&code=abc`
  })
  assert.deepEqual(
    st.accounts.map((a) => [a.id, a.email, a.storedIn]),
    [['gmail:me@gmail.com', 'Me@Gmail.com', 'keychain']]
  )
  assert.equal(host.data().secrets['token.gmail:me@gmail.com'], 'gr')
  const exchange = api.calls.find((c) => c.url.includes('oauth2.googleapis.com'))?.body as Record<string, string>
  assert.equal(exchange.code, 'abc')
  assert.equal(exchange.client_secret, 'gsecret')
  assert.ok(exchange.code_verifier && exchange.code_verifier.length >= 43)
  await worker.deactivate()
})

test('all inboxes load together, are kept, and a young copy answers with no call', async () => {
  const { api, host, worker } = await ready()
  const data = await worker.request('inbox.load', { fresh: true })
  const byId = Object.fromEntries(data.boxes.map((b) => [b.accountId, b]))
  assert.deepEqual(
    byId['gmail:me@gmail.com'].mails.map((m) => [m.id, m.unread, m.snippet]),
    [
      ['g1', true, 'Hi & bye'],
      ['g2', false, 'old']
    ]
  )
  assert.equal(byId['gmail:me@gmail.com'].unread, 1)
  assert.deepEqual(
    byId['outlook:me@outlook.com'].mails.map((m) => [m.id, m.from.email, m.attachments]),
    [['o1', 'cy@c.io', true]]
  )
  await new Promise((r) => setTimeout(r, 0))
  assert.ok(host.data().storage.inbox, 'kept in storage')
  const before = api.calls.length
  await worker.request('inbox.load', {})
  assert.equal(api.calls.length, before)

  // A second reload asks Gmail only for mails it does not know yet.
  api.gmail.unshift({
    id: 'g0',
    threadId: 'gt0',
    labelIds: ['INBOX'],
    snippet: 'new',
    internalDate: '4000',
    from: 'z@z.io',
    subject: 'New'
  })
  const again = await worker.request('inbox.load', { fresh: true })
  const gets = api.calls
    .slice(before)
    .filter((c) => /\/messages\/g\d\?format=metadata/.test(c.url))
    .map((c) => c.url.match(/messages\/(g\d)/)?.[1])
  assert.deepEqual(gets, ['g0'])
  assert.deepEqual(
    again.boxes.find((b) => b.accountId.startsWith('gmail'))?.mails.map((m) => m.id),
    ['g0', 'g1', 'g2']
  )
  await worker.deactivate()
})

test('open marks read; archive and read state hit the right endpoints and tell the panels', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const g = await worker.request('mail.open', { accountId: 'gmail:me@gmail.com', id: 'g1' })
  assert.equal(g.mail.text, 'Body of g1')
  assert.equal(g.mail.unread, false)
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(api.calls.find((c) => c.url.endsWith('/messages/g1/modify'))?.body, { removeLabelIds: ['UNREAD'] })

  const o = await worker.request('mail.open', { accountId: 'outlook:me@outlook.com', id: 'o1' })
  assert.equal(o.mail.html, '<p>Hi</p>')
  assert.deepEqual(o.mail.files, [{ name: 'a.pdf', size: 10 }], 'inline images are not attachments')

  await worker.request('mail.archive', { accountId: 'gmail:me@gmail.com', id: 'g2' })
  assert.deepEqual(api.calls.find((c) => c.url.endsWith('/messages/g2/modify'))?.body, { removeLabelIds: ['INBOX'] })
  await worker.request('mail.archive', { accountId: 'outlook:me@outlook.com', id: 'o1' })
  assert.deepEqual(api.calls.find((c) => c.url.endsWith('/messages/o1/move'))?.body, { destinationId: 'archive' })
  assert.deepEqual(worker.posts.filter((p) => p.event === 'mail.changed' && (p.payload as { archived?: boolean }).archived).length, 2)

  const kept = await worker.request('inbox.load', {})
  assert.deepEqual(
    kept.boxes.flatMap((b) => b.mails.map((m) => m.id)),
    ['g1']
  )
  assert.equal(kept.boxes.find((b) => b.accountId.startsWith('gmail'))?.unread, 0)

  await worker.request('mail.setRead', { accountId: 'gmail:me@gmail.com', id: 'g1', read: false })
  assert.deepEqual(api.calls.at(-1)?.body, { addLabelIds: ['UNREAD'] })
  await worker.deactivate()
})

test('replies: Gmail quotes and threads the original; Outlook uses reply and createReplyAll', async () => {
  const { api, worker } = await ready()
  const prefill = await worker.request('mail.replyTo', { accountId: 'gmail:me@gmail.com', id: 'g1', all: false })
  assert.deepEqual(prefill, { to: 'Ann <ann@a.com>', cc: '', subject: 'Re: Plan' })

  await worker.request('mail.send', {
    accountId: 'gmail:me@gmail.com',
    to: prefill.to,
    cc: '',
    subject: prefill.subject,
    body: 'Sounds good',
    draft: false,
    reply: { id: 'g1', all: false }
  })
  const sent = api.calls.find((c) => c.url.endsWith('/messages/send'))?.body as { raw: string; threadId: string }
  assert.equal(sent.threadId, 'gt1')
  const raw = fromBase64Url(sent.raw)
  assert.match(raw, /\r\nIn-Reply-To: <g1@a\.com>\r\n/)
  const text = Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8')
  assert.match(text, /^Sounds good\r\n\r\nOn .+, Ann <ann@a\.com> wrote:\r\n> Body of g1$/)

  await worker.request('mail.send', { accountId: 'gmail:me@gmail.com', to: '', cc: '', subject: 'Idea', body: 'later', draft: true })
  assert.ok(
    api.calls.some((c) => c.url.endsWith('/drafts')),
    'Gmail draft'
  )

  await worker.request('mail.send', {
    accountId: 'outlook:me@outlook.com',
    to: 'cy@c.io',
    cc: '',
    subject: 'Re: Hello',
    body: 'Yes',
    draft: false,
    reply: { id: 'o1', all: false }
  })
  const reply = api.calls.find((c) => c.url.endsWith('/messages/o1/reply'))?.body as {
    comment: string
    message: { toRecipients: unknown[] }
  }
  assert.equal(reply.comment, 'Yes')
  assert.deepEqual(reply.message.toRecipients, [{ emailAddress: { address: 'cy@c.io' } }])
  await worker.request('mail.send', {
    accountId: 'outlook:me@outlook.com',
    to: 'cy@c.io',
    cc: '',
    subject: 'Re: Hello',
    body: 'Draft',
    draft: true,
    reply: { id: 'o1', all: true }
  })
  assert.ok(api.calls.some((c) => c.url.endsWith('/messages/o1/createReplyAll')))
  await worker.request('mail.send', {
    accountId: 'outlook:me@outlook.com',
    to: 'x@y.io',
    cc: '',
    subject: 'New',
    body: 'Text',
    draft: true
  })
  assert.deepEqual((api.calls.at(-1)?.body as { body: unknown }).body, { contentType: 'Text', content: 'Text' })
  assert.ok(api.calls.at(-1)?.url.endsWith('/me/messages'))

  await assert.rejects(
    worker.request('mail.send', { accountId: 'outlook:me@outlook.com', to: 'nope', cc: '', subject: 's', body: 'b', draft: false }),
    /Not an email address: nope/
  )
  await assert.rejects(
    worker.request('mail.send', { accountId: 'outlook:me@outlook.com', to: '', cc: '', subject: 's', body: 'b', draft: false }),
    /at least one recipient/
  )
  await worker.deactivate()
})

test('an expired access token is renewed once and the call tried again; Microsoft rotates its refresh token', async () => {
  const { api, host, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const used =
    api.calls
      .filter((c) => c.url.startsWith('https://graph'))
      .at(-1)
      ?.auth?.slice(7) ?? ''
  api.expired.add(used)
  const before = String(host.data().storage['token.outlook:me@outlook.com'])
  await worker.request('mail.setRead', { accountId: 'outlook:me@outlook.com', id: 'o1', read: true })
  const graph = api.calls.filter((c) => c.url.startsWith('https://graph'))
  assert.equal(graph.at(-1)?.method, 'PATCH')
  assert.notEqual(graph.at(-1)?.auth, `Bearer ${used}`)
  assert.notEqual(host.data().storage['token.outlook:me@outlook.com'], before, 'the newest refresh token is kept')
  await worker.deactivate()
})

test('a revoked mailbox keeps its rows with the reason; the others still load', async () => {
  const { worker } = await ready({ gmailRevoked: true })
  // The sign-in left a valid access token in memory; a new worker has only the refresh token.
  const host = worker.host
  await worker.deactivate()
  const fresh = await mountWorker(main, { host })
  const data = await fresh.request('inbox.load', { fresh: true })
  const g = data.boxes.find((b) => b.accountId.startsWith('gmail'))
  assert.match(g?.error ?? '', /access ended/)
  assert.equal(data.boxes.find((b) => b.accountId.startsWith('outlook'))?.error, null)
  await fresh.deactivate()
})

test('removing a mailbox forgets its token and its rows', async () => {
  const { host, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const st = await worker.request('account.remove', { accountId: 'gmail:me@gmail.com' })
  assert.deepEqual(
    st.accounts.map((a) => a.id),
    ['outlook:me@outlook.com']
  )
  assert.equal(host.data().storage['token.gmail:me@gmail.com'], undefined)
  const data = await worker.request('inbox.load', {})
  assert.deepEqual(
    data.boxes.map((b) => b.accountId),
    ['outlook:me@outlook.com']
  )
  await worker.deactivate()
})

test('the browser coming back to the local port finishes the sign-in by itself', async () => {
  const api = fakeMail()
  restore = api.restore
  const worker = await mountWorker(main, { host: mockHost() })
  const { flowId, url } = await worker.request('account.start', { appId: (await addApps(worker)).outlook })
  const u = new URL(url)
  const redirect = u.searchParams.get('redirect_uri') ?? ''
  assert.match(redirect, /^http:\/\/localhost:\d+\/$/)
  // What the browser does after "Allow": a GET on the redirect address, here on 127.0.0.1.
  const port = new URL(redirect).port
  const page = await api.realFetch(`http://127.0.0.1:${port}/?state=${u.searchParams.get('state')}&code=xyz`)
  assert.match(await page.text(), /Mailbox connected/)
  assert.deepEqual(worker.posts.find((p) => p.event === 'account.flow')?.payload, { flowId, ok: true })
  assert.deepEqual(
    (await worker.request('accounts.list')).accounts.map((a) => a.id),
    ['outlook:me@outlook.com']
  )
  // The port closes after the sign-in.
  await new Promise((r) => setTimeout(r, 700))
  await assert.rejects(api.realFetch(`http://127.0.0.1:${port}/?code=again`))
  await worker.deactivate()
})

test('the local port ignores requests of other sign-ins and odd addresses, and still takes the right one', async () => {
  const api = fakeMail()
  restore = api.restore
  const worker = await mountWorker(main, { host: mockHost() })
  const { url } = await worker.request('account.start', { appId: (await addApps(worker)).gmail })
  const u = new URL(url)
  const base = u.searchParams.get('redirect_uri') ?? ''
  const wrong = await api.realFetch(`${base}?error=access_denied&error_description=<b>x</b>`)
  assert.equal(wrong.status, 404)
  assert.equal(worker.posts.filter((p) => p.event === 'account.flow').length, 0, 'the panel hears nothing about it')
  // An odd address gets an answer, and the worker goes on.
  const odd = await api.realFetch(`${base}%zz?code=1`)
  assert.equal(odd.status, 404)
  const ok = await api.realFetch(`${base}?state=${u.searchParams.get('state')}&code=abc`)
  assert.match(await ok.text(), /Mailbox connected/)
  assert.equal((await worker.request('accounts.list')).accounts.length, 1)
  await worker.deactivate()
})

test('a mailbox removed while its token renews keeps no token', async () => {
  const { api, host, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const used =
    api.calls
      .filter((c) => c.url.startsWith('https://graph'))
      .at(-1)
      ?.auth?.slice(7) ?? ''
  api.expired.add(used)
  const pending = worker.request('mail.setRead', { accountId: 'outlook:me@outlook.com', id: 'o1', read: true }).catch((e: Error) => e)
  await worker.request('account.remove', { accountId: 'outlook:me@outlook.com' })
  await pending
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(host.data().storage['token.outlook:me@outlook.com'], undefined)
  await worker.deactivate()
})

test('several Google login apps: each mailbox signs in and renews through its own', async () => {
  const api = fakeMail()
  restore = api.restore
  const worker = await mountWorker(main, { host: mockHost() })
  await worker.request('app.save', { provider: 'gmail', label: 'Personal', clientId: 'gid-1', clientSecret: 's1' })
  let st = await worker.request('app.save', { provider: 'gmail', label: 'Acme Workspace', clientId: 'gid-2', clientSecret: 's2' })
  const acme = st.apps.find((a) => a.label === 'Acme Workspace')?.id ?? ''
  await assert.rejects(
    worker.request('app.save', { provider: 'gmail', label: 'Dup', clientId: 'gid-1', clientSecret: 'x' }),
    /already in the login app "Personal"/
  )

  const { flowId, url } = await worker.request('account.start', { appId: acme })
  const u = new URL(url)
  assert.equal(u.searchParams.get('client_id'), 'gid-2')
  st = await worker.request('account.finish', {
    flowId,
    redirect: `${u.searchParams.get('redirect_uri')}?state=${u.searchParams.get('state')}&code=c`
  })
  assert.equal(st.accounts[0].appId, acme)
  const exchange = api.calls.find((c) => c.url.includes('oauth2.googleapis.com'))?.body as Record<string, string>
  assert.deepEqual([exchange.client_id, exchange.client_secret], ['gid-2', 's2'])

  // A new worker has only the refresh token: the renewal uses the same app.
  const host = worker.host
  await worker.deactivate()
  const fresh = await mountWorker(main, { host })
  await fresh.request('inbox.load', { fresh: true })
  const renew = api.calls.filter((c) => c.url.includes('oauth2.googleapis.com')).at(-1)?.body as Record<string, string>
  assert.deepEqual([renew.grant_type, renew.client_id, renew.client_secret], ['refresh_token', 'gid-2', 's2'])

  // An app in use cannot go; renaming it keeps its id and secret.
  await assert.rejects(fresh.request('app.remove', { appId: acme }), /Remove its mailboxes first: Me@Gmail.com/)
  st = await fresh.request('app.save', { id: acme, provider: 'gmail', label: 'Acme', clientId: '' })
  assert.deepEqual(
    st.apps.find((a) => a.id === acme),
    { id: acme, provider: 'gmail', label: 'Acme', clientId: 'gid-2', hasSecret: true }
  )
  await fresh.request('account.remove', { accountId: st.accounts[0].id })
  st = await fresh.request('app.remove', { appId: acme })
  assert.deepEqual(
    st.apps.map((a) => a.label),
    ['Personal']
  )
  assert.equal(host.data().storage[`app.${acme}.secret`], undefined)
  await fresh.deactivate()
})

test('the single setup of 0.1 becomes two login apps, and its mailboxes keep working', async () => {
  const api = fakeMail()
  restore = api.restore
  const host = mockHost({
    storage: {
      setup: { googleClientId: 'old-gid', microsoftClientId: 'old-mid' },
      'google.secret': 'old-secret',
      accounts: [{ id: 'gmail:me@gmail.com', provider: 'gmail', email: 'me@gmail.com', name: 'Me', storedIn: 'storage' }],
      'token.gmail:me@gmail.com': 'gr'
    }
  })
  const worker = await mountWorker(main, { host })
  const st = await worker.request('accounts.list')
  assert.deepEqual(
    st.apps.map((a) => [a.id, a.label, a.clientId, a.hasSecret]),
    [
      ['google-1', 'Google', 'old-gid', true],
      ['microsoft-1', 'Microsoft', 'old-mid', true]
    ]
  )
  assert.equal(host.data().storage.setup, undefined)
  assert.equal(host.data().storage['google.secret'], undefined)
  assert.equal((host.data().storage.accounts as { appId: string }[])[0].appId, 'google-1', 'the 0.1 mailbox is tied to its app')

  // A second Google app, then a rename of the first: the 0.1 mailbox still renews with the old app.
  await worker.request('app.save', { provider: 'gmail', label: 'Acme', clientId: 'acme-gid', clientSecret: 'acme-s' })
  const renamed = await worker.request('app.save', { id: 'google-1', provider: 'gmail', label: 'Personal', clientId: '' })
  assert.deepEqual(
    renamed.apps.map((a) => a.label),
    ['Personal', 'Microsoft', 'Acme'],
    'an edit keeps the order'
  )
  await assert.rejects(worker.request('app.remove', { appId: 'google-1' }), /Remove its mailboxes first/)
  await assert.rejects(
    worker.request('app.save', { id: 'google-1', provider: 'gmail', label: 'P', clientId: 'other' }),
    /to change the client ID/
  )
  const data = await worker.request('inbox.load', { fresh: true })
  assert.equal(data.boxes[0].error, null)
  const renew = api.calls.find((c) => c.url.includes('oauth2.googleapis.com'))?.body as Record<string, string>
  assert.deepEqual([renew.client_id, renew.client_secret], ['old-gid', 'old-secret'])
  await worker.deactivate()
})

test('login apps: parallel saves keep both; an app removed during sign-in leaves no mailbox', async () => {
  const api = fakeMail()
  restore = api.restore
  const host = mockHost({ results: { 'secrets.protection': { status: 'os-keyring' } } })
  const worker = await mountWorker(main, { host })
  const [a, b] = await Promise.all([
    worker.request('app.save', { provider: 'gmail', label: 'One', clientId: 'g-1', clientSecret: 's-1' }),
    worker.request('app.save', { provider: 'gmail', label: 'Two', clientId: 'g-2', clientSecret: 's-2' })
  ])
  void a
  assert.deepEqual(b.apps.map((x) => x.label).sort(), ['One', 'Two'])
  const two = b.apps.find((x) => x.label === 'Two')?.id ?? ''
  assert.equal(host.data().secrets[`app.${two}.secret`], 's-2')

  const { flowId, url } = await worker.request('account.start', { appId: two })
  await worker.request('app.remove', { appId: two })
  const u = new URL(url)
  await assert.rejects(
    worker.request('account.finish', {
      flowId,
      redirect: `${u.searchParams.get('redirect_uri')}?state=${u.searchParams.get('state')}&code=c`
    }),
    /login app changed during sign-in/
  )
  assert.deepEqual((await worker.request('accounts.list')).accounts, [])
  assert.ok(
    worker.posts.some((p) => p.event === 'accounts.changed'),
    'other panels hear app changes'
  )
  await worker.deactivate()
})

test('To and Cc suggestions: people seen first, then the mailbox search; senders of the inbox count', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  // Ann wrote to the Gmail inbox: known at once, with no call.
  const before = api.calls.length
  let r = await worker.request('people.suggest', { accountId: 'gmail:me@gmail.com', query: 'ann', remote: false, exclude: [] })
  assert.deepEqual(r.people, [{ name: 'Ann', email: 'ann@a.com' }])
  assert.equal(api.calls.length, before)
  // Ruben is on no kept row: the Gmail search finds him on a mail's Cc.
  r = await worker.request('people.suggest', { accountId: 'gmail:me@gmail.com', query: 'rube', remote: false, exclude: [] })
  assert.deepEqual(r.people, [])
  r = await worker.request('people.suggest', { accountId: 'gmail:me@gmail.com', query: 'ruben', remote: true, exclude: [] })
  assert.deepEqual(r.people, [{ name: 'Ruben Van Dam', email: 'ruben@boi.test' }])
  // The other people on that mail (Ann, me) were found, not matched: they are not learnt from it.
  const kept = (await peopleOf(worker)) as Record<string, { count: number }>
  assert.equal(kept['me@gmail.com'], undefined, 'never my own mailbox')
  assert.equal(kept['ruben@boi.test']?.count, 0, 'a search hit is found, not seen')
  // Asked again within a minute: no new search. And he is known locally now.
  const after = api.calls.length
  await worker.request('people.suggest', { accountId: 'gmail:me@gmail.com', query: 'ruben', remote: true, exclude: [] })
  assert.equal(api.calls.length, after)
  r = await worker.request('people.suggest', {
    accountId: 'gmail:me@gmail.com',
    query: 'van d',
    remote: false,
    exclude: ['ruben@boi.test']
  })
  assert.deepEqual(r.people, [], 'an address already in the field is skipped')
  // Outlook asks Graph's $search, quotes taken out.
  r = await worker.request('people.suggest', { accountId: 'outlook:me@outlook.com', query: 'rubi"', remote: true, exclude: [] })
  assert.deepEqual(r.people, [{ name: 'Rubi Lane', email: 'rubi@lane.test' }])
  assert.ok(api.calls.some((c) => c.url.includes('$search="rubi "')))
  // People you write to are remembered.
  await worker.request('mail.send', {
    accountId: 'gmail:me@gmail.com',
    to: 'Zoe Quinn <zoe@q.io>',
    cc: '',
    subject: 's',
    body: 'b',
    draft: true
  })
  r = await worker.request('people.suggest', { accountId: 'outlook:me@outlook.com', query: 'zoe q', remote: false, exclude: [] })
  assert.deepEqual(r.people, [{ name: 'Zoe Quinn', email: 'zoe@q.io' }])
  await worker.deactivate()
})

test('a chosen mailbox colour is kept, survives a new sign-in, and goes with the mailbox', async () => {
  const { host, worker } = await ready()
  await assert.rejects(worker.request('account.color', { accountId: 'gmail:me@gmail.com', color: 'red' }), /#rrggbb/)
  await assert.rejects(worker.request('account.color', { accountId: 'gmail:nobody@x.io', color: '#ffffff' }), /no longer connected/)
  let st = await worker.request('account.color', { accountId: 'gmail:me@gmail.com', color: '#E5484D' })
  assert.equal(st.accounts.find((a) => a.id === 'gmail:me@gmail.com')?.color, '#e5484d')
  assert.ok(worker.posts.some((p) => p.event === 'accounts.changed'))
  await connect(worker, 'gmail')
  st = await worker.request('accounts.list')
  assert.equal(st.accounts.find((a) => a.id === 'gmail:me@gmail.com')?.color, '#e5484d', 'kept after signing in again')
  st = await worker.request('account.color', { accountId: 'gmail:me@gmail.com', color: null })
  assert.equal(st.accounts.find((a) => a.id === 'gmail:me@gmail.com')?.color, undefined)
  await worker.request('account.color', { accountId: 'outlook:me@outlook.com', color: '#30a46c' })
  await worker.request('account.remove', { accountId: 'outlook:me@outlook.com' })
  assert.deepEqual(host.data().storage.colors, {})
  await worker.deactivate()
})

test('Apple Mail: pick an account, read the inbox, open, archive, reply, and explain refusals', async () => {
  const { SCRIPTS } = await import('./applemail')
  // Every script is valid JavaScript (Mail itself runs them only on a Mac).
  for (const script of Object.values(SCRIPTS)) new Function(script)
  const name = (script: string) => Object.entries(SCRIPTS).find(([, s]) => s === script)?.[0]
  const runs: { script: string; input: Record<string, unknown> }[] = []
  let refuse: string | null = null
  const inbox = [
    { id: '11', at: 3000, read: false, subject: 'Contratto', sender: 'Ivy Chen <ivy@north.test>', snippet: 'Ciao, ecco il contratto' },
    { id: '10', at: 1000, read: true, subject: 'Old', sender: 'bob@b.io', snippet: 'old' }
  ]
  const raw = [
    'From: Ivy Chen <ivy@north.test>',
    'To: Me <me@outlook.com>',
    'Subject: Contratto',
    'Message-ID: <c1@north.test>',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Ciao</p>'
  ].join('\r\n')
  main.useAppleMailRunner(async (script, input) => {
    const i = input as Record<string, unknown>
    runs.push({ script: name(script) ?? '?', input: i })
    if (refuse) throw new Error(refuse)
    switch (name(script)) {
      case 'accounts':
        return [{ name: 'Outlook', emails: ['me@outlook.com'], enabled: true }]
      case 'list': {
        const known = new Set(i.known as string[])
        return {
          // Rows the worker knows come without subject, sender and text (Mail is not asked for them).
          mails: inbox.map((m) => (known.has(m.id) ? { ...m, subject: null, sender: null, snippet: null } : m)),
          next: null,
          unread: inbox.filter((m) => !m.read).length
        }
      }
      case 'get':
        if (i.id === '99') throw new Error('execution error: Error: NO_MESSAGE (-2700)')
        return { source: raw, read: false, at: 3000 }
      default:
        return true
    }
  })
  try {
    const worker = await mountWorker(main, { host: mockHost() })
    assert.deepEqual((await worker.request('applemail.accounts')).accounts, [
      { name: 'Outlook', emails: ['me@outlook.com'], enabled: true }
    ])
    await assert.rejects(worker.request('applemail.add', { name: 'Outlook', email: 'other@x.io' }), /not an address of Outlook/)
    const st = await worker.request('applemail.add', { name: 'Outlook', email: 'me@outlook.com' })
    assert.deepEqual(
      st.accounts.map((a) => [a.id, a.provider, a.mailAccount]),
      [['applemail:me@outlook.com', 'applemail', 'Outlook']]
    )

    const data = await worker.request('inbox.load', { fresh: true })
    const box = data.boxes[0]
    assert.deepEqual(
      box.mails.map((m) => [m.id, m.from.email, m.unread, m.snippet]),
      [
        ['11', 'ivy@north.test', true, 'Ciao, ecco il contratto'],
        ['10', 'bob@b.io', false, 'old']
      ]
    )
    assert.equal(box.unread, 1)
    assert.deepEqual(runs.find((r) => r.script === 'list')?.input, { account: 'Outlook', offset: 0, size: 25, known: [] })
    // A second reload passes the ids it knows: Mail skips their text, the kept snippet stays.
    const again = await worker.request('inbox.load', { fresh: true })
    assert.deepEqual(runs.filter((r) => r.script === 'list').at(-1)?.input.known, ['11', '10'])
    assert.equal(again.boxes[0].mails[0].snippet, 'Ciao, ecco il contratto')
    assert.deepEqual([again.boxes[0].mails[0].subject, again.boxes[0].mails[0].from.email], ['Contratto', 'ivy@north.test'])

    const opened = await worker.request('mail.open', { accountId: 'applemail:me@outlook.com', id: '11' })
    assert.equal(opened.mail.html, '<p>Ciao</p>')
    assert.equal(opened.mail.messageId, '<c1@north.test>')
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(runs.find((r) => r.script === 'setRead')?.input, { account: 'Outlook', id: '11', read: true })

    await worker.request('mail.archive', { accountId: 'applemail:me@outlook.com', id: '10' })
    assert.deepEqual(runs.at(-1), { script: 'archive', input: { account: 'Outlook', id: '10' } })

    await worker.request('mail.send', {
      accountId: 'applemail:me@outlook.com',
      to: 'Ivy <ivy@north.test>',
      cc: '',
      subject: 'Re: Contratto',
      body: 'Firmato',
      draft: false,
      reply: { id: '11', all: false }
    })
    const sent = runs.at(-1) as { script: string; input: Record<string, unknown> }
    assert.equal(sent.script, 'send')
    const { text, ...rest } = sent.input
    assert.deepEqual(rest, {
      account: 'Outlook',
      from: 'me@outlook.com',
      to: [{ name: 'Ivy', email: 'ivy@north.test' }],
      cc: [],
      subject: 'Re: Contratto',
      draft: false,
      replyId: '11',
      all: false
    })
    // The quote is written by the worker, as for Gmail: Mail's own is empty without a window.
    assert.match(String(text), /^Firmato\n\nOn .+, Ivy Chen <ivy@north\.test> wrote:\n> Ciao$/)

    // A mail gone in Mail leaves the rows; a refusal says where to allow Orca.
    await assert.rejects(
      worker.request('mail.open', { accountId: 'applemail:me@outlook.com', id: '99' }),
      (e: unknown) => (e as { code?: string }).code === 'conflict'
    )
    refuse = 'execution error: Error: Not authorized to send Apple events to Mail. (-1743)'
    await assert.rejects(worker.request('applemail.accounts'), /Privacy & Security → Automation/)
    await worker.deactivate()
  } finally {
    main.useAppleMailRunner(null)
  }
})

test('attachments: a file comes in pieces; a picture is told by its bytes; a wrong index is missing', async () => {
  const { worker } = await ready()
  const g = { accountId: 'gmail:me@gmail.com', id: 'g1' }
  const jpg = await worker.request('mail.file', { ...g, index: 0 })
  assert.deepEqual(jpg, { name: 'logo.jpg', type: 'image/jpeg', image: 'image/jpeg', size: 4, pieces: 1 })
  assert.equal((await worker.request('mail.filePiece', { ...g, index: 0, piece: 0 })).data, '/9j/4A')
  assert.equal((await worker.request('mail.filePiece', { ...g, index: 0, piece: 1 })).data, null)
  assert.deepEqual(await worker.request('mail.file', { ...g, index: 5 }), { missing: true })
  const pdf = await worker.request('mail.file', { accountId: 'outlook:me@outlook.com', id: 'o1', index: 0 })
  assert.deepEqual(pdf, { name: 'a.pdf', type: 'application/pdf', image: null, size: 6, pieces: 1 })
  await assert.rejects(worker.request('mail.file', { ...g, index: -1 }))
})

test('copy mail: the text with people, date and file names, and the files where files are copied', async () => {
  const { api, worker } = await ready()
  const copies: { text: string; files: { name: string; data: Uint8Array }[]; dir: string; textFile?: string }[] = []
  main.useClipboard({ files: true, copy: async (text, files, dir, options) => (copies.push({ text, files, dir, textFile: options?.textFile }), { files: files.length > 0 }) })
  try {
    const g = { accountId: 'gmail:me@gmail.com', id: 'g1' }
    // The whole conversation's files: g0's contract, and the logo once (g0 has the same one).
    assert.deepEqual(await worker.request('mail.copy', g), { files: 2, skipped: 0, textOnly: false })
    // g1 is the second message of its conversation: the whole of it is copied, g1 last.
    assert.match(copies[0].text, /^Conversation: Plan \(2 messages\)\n[\s\S]*\n\nSubject: Plan\nFrom: Ann <ann@a\.com>\nTo: Me G <me@gmail\.com>\nCc: Ruben Van Dam <ruben@boi\.test>\nDate: [^\n]*\nAttachments: logo\.jpg\n\nBody of g1\n$/)
    assert.match(copies[0].text, /Attachments: contract\.pdf, logo\.jpg\n\nBody of g0/)
    // In the conversation's order; the logo from the newest message that has it (g1).
    assert.deepEqual(copies[0].files.map((f) => f.name), ['contract.pdf', 'logo.jpg'])
    assert.deepEqual([...copies[0].files[1].data], [0xff, 0xd8, 0xff, 0xe0])
    assert.match(copies[0].dir, /mail-orca-copies$/)
    // With files, the text goes along as a file named after the subject (pasted in Orca it comes as files).
    assert.equal(copies[0].textFile, 'Plan.txt')
    // "Copy text": the text alone, no files.
    assert.deepEqual(await worker.request('mail.copy', { ...g, textOnly: true }), { files: 0, skipped: 0, textOnly: false })
    assert.deepEqual([copies.at(-1)?.files.length, copies.at(-1)?.textFile], [0, undefined])
    assert.match(copies.at(-1)?.text ?? '', /^Conversation: Plan/)
    copies.splice(1)
    // Outlook: the HTML body made text; its inline logo is not a file; the mail stays unread.
    const o = { accountId: 'outlook:me@outlook.com', id: 'o1' }
    assert.deepEqual(await worker.request('mail.copy', o), { files: 1, skipped: 0, textOnly: false })
    assert.match(copies[1].text, /^Subject: Hello\nFrom: Cy <cy@c\.io>\nTo: me@outlook\.com\nDate: [^\n]*\nAttachments: a\.pdf\n\nHi\n$/)
    assert.deepEqual(copies[1].files.map((f) => f.name), ['a.pdf'])
    assert.ok(!api.calls.some((c) => c.method === 'PATCH' || /\/modify$/.test(c.url)), 'copying marks nothing read')
    // Files not there in time go by name only; the text still goes.
    main.useTimings({ settle: 8_000, answer: 25_000, reload: 22_000, send: 20_000, search: 15_000, copyFiles: 0 })
    assert.deepEqual(await worker.request('mail.copy', o), { files: 0, skipped: 1, textOnly: false })
    assert.equal(copies[2].files.length, 0)
    main.useTimings(null)
    // Where files are not copied: no download at all, the text only, and the answer says so.
    main.useClipboard({ files: false, copy: async (text, files) => (copies.push({ text, files, dir: '' }), { files: false }) })
    const before = api.calls.length
    assert.deepEqual(await worker.request('mail.copy', g), { files: 0, skipped: 0, textOnly: true })
    assert.ok(!api.calls.slice(before).some((c) => c.url.includes('/attachments/')))
    // The same clipboard for a plain text copy.
    await worker.request('clipboard.copy', { text: 'prompt' })
    assert.equal(copies.at(-1)?.text, 'prompt')
    assert.equal(copies.at(-1)?.files.length, 0)
    // The files cannot be written (a full disk): the text still goes, and the answer says so.
    main.useClipboard({
      files: true,
      copy: async (text, files) => {
        if (files.length) throw new Error('ENOSPC')
        copies.push({ text, files, dir: '' })
        return { files: false }
      }
    })
    assert.deepEqual(await worker.request('mail.copy', o), { files: 0, skipped: 0, textOnly: true })
    assert.match(copies.at(-1)?.text ?? '', /^Subject: Hello\n/)
    // No clipboard at all: the panel hears why.
    main.useClipboard({ files: false, copy: async () => Promise.reject(Object.assign(new Error('No clipboard here.'), { code: 'unavailable' })) })
    await assert.rejects(worker.request('mail.copy', g), /No clipboard here/)
    await assert.rejects(worker.request('mail.copy', { ...g, id: 'nope' }))
  } finally {
    main.useClipboard(null)
    main.useTimings(null)
  }
  await worker.deactivate()
})

test('images of a mail: a web image downloaded once, and cid: images from Gmail and Outlook', async () => {
  const { api, worker } = await ready()
  const { useTransport } = await import('./images')
  const asked: string[] = []
  let busy = true
  useTransport(async (url) => {
    asked.push(url.href)
    const png = url.href.includes('banner') ? Object.assign(new Uint8Array(1_500_000), { 0: 0x89, 1: 0x50, 2: 0x4e, 3: 0x47 }) : new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const status = url.href.includes('busy') && busy ? 503 : 200
    return { status, location: null, length: png.length, drop: () => undefined, read: async () => png }
  })
  try {
    const [web] = await Promise.all([
      worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'https://img.test/logo.png' }),
      worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'https://img.test/logo.png' })
    ])
    assert.match(web.data ?? '', /^data:image\/png;base64,/)
    await worker.request('mail.image', { accountId: 'outlook:me@outlook.com', id: 'o1', src: 'https://img.test/logo.png' })
    assert.equal(asked.filter((u) => u === 'https://img.test/logo.png').length, 1, 'fetched once, also when asked twice at once')
    // A server error is not kept: the next ask tries again.
    assert.equal(
      (await worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'https://img.test/busy.png' })).data,
      null
    )
    busy = false
    assert.match(
      (await worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'https://img.test/busy.png' })).data ?? '',
      /^data:image\/png/
    )
    // A banner bigger than one answer comes in pieces that join into the whole image.
    const ref = { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'https://img.test/banner.png' }
    const big = await worker.request('mail.image', ref)
    assert.equal(big.data, null)
    assert.ok((big.pieces ?? 0) >= 3)
    let joined = ''
    for (let index = 0; index < (big.pieces ?? 0); index++) joined += (await worker.request('mail.imagePiece', { ...ref, index })).piece ?? ''
    assert.match(joined, /^data:image\/png;base64,/)
    assert.equal(Buffer.from(joined.split(',')[1], 'base64').length, 1_500_000)
    assert.equal((await worker.request('mail.imagePiece', { ...ref, index: 99 })).piece, null)
    const local = await worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'http://192.168.1.1/x.png' })
    assert.equal(local.data, null)
    const gcid = await worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'cid:logo@boi' })
    assert.match(gcid.data ?? '', /^data:image\/jpeg;base64,/)
    const ocid = await worker.request('mail.image', { accountId: 'outlook:me@outlook.com', id: 'o1', src: 'cid:logo@o' })
    assert.match(ocid.data ?? '', /^data:image\/png;base64,/)
    const none = await worker.request('mail.image', { accountId: 'gmail:me@gmail.com', id: 'g1', src: 'cid:nope' })
    assert.equal(none.data, null)
    assert.equal(
      api.calls.filter((c) => c.url.endsWith('/messages/g1?format=full')).length,
      1,
      'one read of the mail for all its cid: images'
    )
    // Graph: the list asks only base fields; contentId comes with each attachment.
    assert.ok(api.calls.some((c) => c.url.endsWith('/attachments?$select=id,isInline,size')))
  } finally {
    useTransport(null)
  }
  await worker.deactivate()
})

test('new mail notifies only for the mailboxes switched on, after a first baseline', async () => {
  const { api, host, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  // Off by default: a new mail in Gmail shows nothing.
  api.gmail.unshift({ id: 'g5', threadId: 'gt5', labelIds: ['INBOX', 'UNREAD'], snippet: 'first', internalDate: '5000', from: 'Zoe <zoe@q.io>', subject: 'Hello' })
  await worker.request('inbox.load', { fresh: true })
  assert.equal(host.callsOf('notifications.show').length, 0)

  let st = await worker.request('account.notify', { accountId: 'gmail:me@gmail.com', on: true })
  assert.equal(st.accounts.find((a) => a.id === 'gmail:me@gmail.com')?.notify, true)
  assert.equal(st.accounts.find((a) => a.id === 'outlook:me@outlook.com')?.notify, undefined)
  api.gmail.unshift({ id: 'g6', threadId: 'gt6', labelIds: ['INBOX', 'UNREAD'], snippet: 'are you free?', internalDate: '6000', from: 'Ivy Chen <ivy@north.test>', subject: 'Call' })
  // Outlook is off: its new mail stays quiet.
  api.outlook.unshift({ id: 'o9', conversationId: 'oc9', from: { emailAddress: { name: 'Bo', address: 'bo@b.io' } }, subject: 'Quiet', bodyPreview: 'x', receivedDateTime: new Date(7000).toISOString(), isRead: false, hasAttachments: false })
  await worker.request('inbox.load', { fresh: true })
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(host.callsOf('notifications.show'), [{ title: 'Mail', body: 'Ivy Chen · Call\nare you free?' }])
  assert.deepEqual((await worker.request('notify.pending')).target, { accountId: 'gmail:me@gmail.com', id: 'g6' })

  // Read mail and mail already seen are not news; muting stops it.
  await worker.request('inbox.load', { fresh: true })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(host.callsOf('notifications.show').length, 1)
  // The status bar counts unread mail of the mailboxes with the bell on (Gmail: g1, g5, g6).
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), { id: 'unread', text: '✉ 3', visible: true, tooltip: '3 unread in the mailboxes with the bell on' })
  st = await worker.request('account.notify', { accountId: 'gmail:me@gmail.com', on: false })
  assert.equal(st.accounts.find((a) => a.id === 'gmail:me@gmail.com')?.notify, undefined)
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), { id: 'unread', visible: false })
  await worker.deactivate()
})

test('news after a failed reload still notifies; a copy older than 15 minutes is only a baseline', async () => {
  const { api, host, worker } = await ready()
  await worker.request('account.notify', { accountId: 'gmail:me@gmail.com', on: true })
  await worker.request('inbox.load', { fresh: true })
  // A reload that fails for Gmail keeps the old rows; the next one finds the new mail.
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    String(input).startsWith('https://gmail.googleapis.com') ? new Response('', { status: 503 }) : real(input, init)) as typeof fetch
  await worker.request('inbox.load', { fresh: true })
  globalThis.fetch = real
  api.gmail.unshift({ id: 'g7', threadId: 'gt7', labelIds: ['INBOX', 'UNREAD'], snippet: 'after the outage', internalDate: '7000', from: 'Ann <ann@a.com>', subject: 'Back' })
  await worker.request('inbox.load', { fresh: true })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(host.callsOf('notifications.show').length, 1)
  await worker.deactivate()

  // A new worker with a kept copy from long ago: no replay of what came meanwhile.
  const kept = host.data().storage.inbox as { loadedAt: number }
  const later = await mountWorker(main, { host: mockHost({ storage: { ...(host.data().storage as Record<string, never>), inbox: { ...kept, loadedAt: 1 } as never } }) })
  api.gmail.unshift({ id: 'g8', threadId: 'gt8', labelIds: ['INBOX', 'UNREAD'], snippet: 'old news', internalDate: '8000', from: 'Bo <bo@b.io>', subject: 'Old' })
  await later.request('inbox.load', { fresh: true })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(later.host.callsOf('notifications.show').length, 0)
  await later.deactivate()
})

test('a slow archive answers early and finishes behind; a slow failure is told to the panels', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  main.useTimings({ settle: 50, answer: 25_000, reload: 22_000, send: 20_000, search: 15_000 })
  const real = globalThis.fetch
  let fails = false
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (String(input).endsWith('/modify')) {
      await new Promise((r) => setTimeout(r, 200))
      if (fails) return new Response('', { status: 500 })
    }
    return real(input, init)
  }) as typeof fetch
  try {
    const started = Date.now()
    assert.deepEqual(await worker.request('mail.archive', { accountId: 'gmail:me@gmail.com', id: 'g2' }), { ok: true })
    assert.ok(Date.now() - started < 180, 'answered before the server did')
    await new Promise((r) => setTimeout(r, 300))
    assert.ok(worker.posts.some((p) => p.event === 'mail.changed' && (p.payload as { id: string }).id === 'g2'), 'done behind')
    assert.ok(!api.gmail.find((m) => m.id === 'g2')?.labelIds.includes('INBOX'))

    fails = true
    assert.deepEqual(await worker.request('mail.setRead', { accountId: 'gmail:me@gmail.com', id: 'g1', read: true }), { ok: true })
    await new Promise((r) => setTimeout(r, 300))
    const failed = worker.posts.find((p) => p.event === 'mail.failed')?.payload as { id: string; action: string } | undefined
    assert.deepEqual([failed?.id, failed?.action], ['g1', 'read'])

    // A quick failure still answers as an error, as before.
    globalThis.fetch = (async () => new Response('', { status: 500 })) as typeof fetch
    await assert.rejects(worker.request('mail.archive', { accountId: 'gmail:me@gmail.com', id: 'g1' }), /500/)
  } finally {
    globalThis.fetch = real
    main.useTimings(null)
  }
  await worker.deactivate()
})

test('slow server: a send answers "pending" then "sent" (or gives the mail back), an open says try again', async () => {
  const { worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  main.useTimings({ settle: 50, answer: 50, reload: 50, send: 50, search: 50 })
  const real = globalThis.fetch
  let fail = false
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const u = String(input)
    if (u.includes('gmail.googleapis.com') && !u.includes('/labels/') && !u.includes('labelIds')) {
      await new Promise((r) => setTimeout(r, 200))
      if (fail) return new Response('', { status: 500 })
    }
    return real(input, init)
  }) as typeof fetch
  try {
    const sent = await worker.request('mail.send', { accountId: 'gmail:me@gmail.com', to: 'zoe@q.io', cc: '', subject: 's', body: 'b', draft: false }, { panel: 'p1' })
    assert.equal(sent.pending, true)
    assert.match(sent.sendId ?? '', /^[0-9a-f]{12}$/)
    await new Promise((r) => setTimeout(r, 400))
    const done = worker.posts.find((p) => p.event === 'mail.sent')
    assert.deepEqual(done?.payload, { accountId: 'gmail:me@gmail.com', draft: false, sendId: sent.sendId })
    assert.ok(done?.panel, 'only to the panel that sent')

    fail = true
    const out = { accountId: 'gmail:me@gmail.com', to: 'zoe@q.io', cc: '', subject: 'again', body: 'b', draft: false }
    const second = await worker.request('mail.send', out, { panel: 'p1' })
    assert.equal(second.pending, true)
    await new Promise((r) => setTimeout(r, 400))
    const failed = worker.posts.find((p) => p.event === 'mail.failed')?.payload as { action: string; outgoing: unknown; sendId: string; maybeSent: boolean }
    assert.equal(failed.action, 'send')
    assert.equal(failed.sendId, second.sendId, 'its own sendId')
    assert.equal(failed.maybeSent, false, 'a 500 answer: not sent')
    assert.deepEqual(failed.outgoing, out, 'the mail comes back to the panel')

    // The connection breaks: the mail may have gone out, and the answer says so.
    main.useTimings(null)
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/messages/send')) throw new Error('socket hang up')
      return real(input, init)
    }) as typeof fetch
    await assert.rejects(worker.request('mail.send', out), /^Error: Maybe sent: .*Check Sent before you send it again\.$/)
    // A failure before the send call (here: the original of a reply cannot be read) is a sure "not sent".
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      if (/\/messages\/g1\?format=full/.test(String(input))) throw new Error('socket hang up')
      return real(input, init)
    }) as typeof fetch
    await assert.rejects(worker.request('mail.send', { ...out, reply: { id: 'g1', all: false } }), (e: unknown) => !/Maybe sent/.test((e as Error).message))
    main.useTimings({ settle: 50, answer: 50, reload: 50, send: 50, search: 50 })
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const u = String(input)
      if (u.includes('gmail.googleapis.com') && !u.includes('/labels/') && !u.includes('labelIds')) await new Promise((r) => setTimeout(r, 200))
      return real(input, init)
    }) as typeof fetch

    fail = false
    await assert.rejects(worker.request('mail.open', { accountId: 'gmail:me@gmail.com', id: 'g1' }), /slow right now/)
    // A reload that takes too long answers with the copy; the new one follows by inbox.reloaded.
    const before = worker.posts.filter((p) => p.event === 'inbox.reloaded').length
    const copy = await worker.request('inbox.load', { fresh: true })
    assert.ok(copy.boxes.length > 0)
    await new Promise((r) => setTimeout(r, 600))
    assert.ok(worker.posts.filter((p) => p.event === 'inbox.reloaded').length > before)
  } finally {
    globalThis.fetch = real
    main.useTimings(null)
  }
  await worker.deactivate()
})

test('search across mailboxes: each mailbox searches every folder, newest first; a failing one is listed', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const before = api.calls.length
  const r = await worker.request('mail.search', { query: 'plan', view: 'all' })
  // Junk (and Deleted Items) stay out, as Gmail leaves out Spam and Trash.
  assert.deepEqual(r.results.map((m) => [m.accountId, m.id]), [
    ['outlook:me@outlook.com', 'o-arch'],
    ['gmail:me@gmail.com', 'g1'],
    // Sent mail is found too (g0, the start of g1's conversation).
    ['gmail:me@gmail.com', 'g0']
  ])
  assert.deepEqual(r.failed, [])
  // g1 is in the kept inbox: no extra read for it.
  assert.ok(!api.calls.slice(before).some((c) => /\/messages\/g1\?format=metadata/.test(c.url)))
  const one = await worker.request('mail.search', { query: 'plan', view: 'gmail:me@gmail.com' })
  assert.deepEqual(one.results.map((m) => m.id), ['g1', 'g0'])
  const down = await worker.request('mail.search', { query: 'gmail-down', view: 'all' })
  assert.deepEqual(down.failed, ['Me@Gmail.com'])
  assert.deepEqual((await worker.request('mail.search', { query: 'p', view: 'all' })).results, [], 'one letter: nothing asked')
  // The Deleted Items and Junk ids are read once, not at every search.
  await worker.request('mail.search', { query: 'plan', view: 'all' })
  // At most once: an earlier test (a conversation read) may have read them already, as the ids are
  // kept per mailbox for the whole worker.
  assert.ok(api.calls.filter((c) => c.url.includes('/mailFolders/junkemail')).length <= 1)
  await worker.deactivate()
})

test('Apple Mail search: every word, and only the newest of searches typed quickly runs', async () => {
  const { SCRIPTS } = await import('./applemail')
  const asked: { words: string[] }[] = []
  let release: () => void = () => undefined
  main.useAppleMailRunner(async (script, input) => {
    const i = input as Record<string, unknown>
    if (script === SCRIPTS.accounts) return [{ name: 'Outlook', emails: ['me@outlook.com'], enabled: true }]
    if (script === SCRIPTS.list) return { mails: [], next: null, unread: 0 }
    if (script === SCRIPTS.search) {
      asked.push({ words: i.words as string[] })
      await new Promise<void>((r) => (release = r))
      return [{ id: '7', at: 5, read: true, subject: 'Invoice March', sender: 'Bo <bo@b.io>', snippet: null }]
    }
    return true
  })
  try {
    const worker = await mountWorker(main, { host: mockHost() })
    await worker.request('applemail.add', { name: 'Outlook', email: 'me@outlook.com' })
    const first = worker.request('mail.search', { query: 'inv', view: 'all' })
    await new Promise((r) => setTimeout(r, 20))
    const second = worker.request('mail.search', { query: 'invo', view: 'all' })
    const third = worker.request('mail.search', { query: 'invoice march', view: 'all' })
    await new Promise((r) => setTimeout(r, 20))
    release()
    await first
    await new Promise((r) => setTimeout(r, 20))
    release()
    const [b, c] = await Promise.all([second, third])
    assert.deepEqual(asked.map((a) => a.words), [['inv'], ['invoice', 'march']], 'the middle search never ran')
    assert.deepEqual(b.results, [])
    assert.deepEqual(c.results.map((m) => [m.id, m.subject, m.from.email]), [['7', 'Invoice March', 'bo@b.io']])
    await worker.deactivate()
  } finally {
    main.useAppleMailRunner(null)
  }
})

test('opened mails are kept: a second open, a reply and the files read nothing again', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const g = { accountId: 'gmail:me@gmail.com', id: 'g1' }
  const fulls = () => api.calls.filter((c) => c.url.includes('/messages/g1?format=full')).length
  await worker.request('mail.open', g)
  await worker.request('mail.open', g)
  await worker.request('mail.replyTo', { ...g, all: false })
  assert.equal(((await worker.request('mail.file', { ...g, index: 0 })) as { name?: string }).name, 'logo.jpg')
  assert.match((await worker.request('mail.image', { ...g, src: 'cid:logo@boi' })).data ?? '', /^data:image\/jpeg/)
  assert.equal(fulls(), 1, 'one read of the mail for open, open again, reply, file and image')

  // Outlook: the attachment list comes with the open; the file needs no second list.
  const o = { accountId: 'outlook:me@outlook.com', id: 'o1' }
  assert.deepEqual((await worker.request('mail.open', o)).mail.files, [{ name: 'a.pdf', size: 10 }])
  assert.ok(api.calls.some((c) => c.url.includes('/messages/o1?') && c.url.includes('$expand=attachments(')))
  assert.equal(((await worker.request('mail.file', { ...o, index: 0 })) as { name?: string }).name, 'a.pdf')
  assert.equal(api.calls.filter((c) => c.url.includes('/attachments?')).length, 0, 'no separate attachment list')
  await worker.deactivate()
})

test('a kept mail follows its read state, and goes when archived', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const g = { accountId: 'gmail:me@gmail.com', id: 'g1' }
  const fulls = () => api.calls.filter((c) => c.url.includes('/messages/g1?format=full')).length
  const marks = () => api.calls.filter((c) => c.url.endsWith('/messages/g1/modify') && JSON.stringify(c.body).includes('removeLabelIds":["UNREAD')).length
  await worker.request('mail.open', g)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(marks(), 1)
  // Marked unread again: the next open (from the kept copy) marks it read again.
  await worker.request('mail.setRead', { ...g, read: false })
  const again = await worker.request('mail.open', g)
  assert.equal(again.mail.unread, false)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(marks(), 2)
  assert.equal(fulls(), 1)
  // Archived: the kept copy goes, and an open reads the mail again.
  await worker.request('mail.archive', g)
  await worker.request('mail.open', g)
  assert.equal(fulls(), 2)
  await worker.deactivate()
})

test('a body over one answer comes in pieces', async () => {
  const { api, worker } = await ready()
  const long = 'Long line of text. '.repeat(40_000)
  api.bodies.set('g2', long)
  const g = { accountId: 'gmail:me@gmail.com', id: 'g2' }
  const opened = await worker.request('mail.open', g)
  assert.equal(opened.mail.text, '')
  assert.deepEqual(opened.body, { field: 'text', pieces: Math.ceil(long.length / 250_000) })
  let joined = ''
  for (let index = 0; index < (opened.body?.pieces ?? 0); index++) joined += (await worker.request('mail.bodyPiece', { ...g, field: 'text', index })).piece ?? ''
  assert.equal(joined, long)
  assert.equal((await worker.request('mail.bodyPiece', { ...g, field: 'text', index: 99 })).piece, null)
  await worker.deactivate()
})

test('unread mails are read ahead without being marked read; the open then reads nothing', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const before = api.calls.length
  assert.deepEqual(
    await worker.request('mail.prefetch', {
      mails: [
        { accountId: 'gmail:me@gmail.com', id: 'g1' },
        { accountId: 'outlook:me@outlook.com', id: 'o1' }
      ]
    }),
    { ok: true }
  )
  await new Promise((r) => setTimeout(r, 50))
  const ahead = api.calls.slice(before)
  assert.ok(ahead.some((c) => c.url.includes('/messages/g1?format=full')))
  assert.ok(ahead.some((c) => c.url.includes('/messages/o1?')))
  assert.ok(!ahead.some((c) => c.method !== 'GET'), 'nothing marked read')
  const count = api.calls.length
  await worker.request('mail.open', { accountId: 'gmail:me@gmail.com', id: 'g1' })
  assert.ok(!api.calls.slice(count).some((c) => c.method === 'GET' && c.url.includes('/messages/g1')), 'opened from the copy read ahead')
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(api.calls.slice(count).some((c) => c.url.endsWith('/messages/g1/modify')), 'the open still marks it read')
  await worker.deactivate()
})

test('read ahead stops at "too many calls"', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const real = globalThis.fetch
  let full = 0
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (!String(input).includes('format=full')) return real(input, init)
    full += 1
    return new Response('', { status: 429 })
  }) as typeof fetch
  try {
    api.gmail.unshift({ id: 'g3', threadId: 'gt3', labelIds: ['INBOX', 'UNREAD'], snippet: 'x', internalDate: '4000', from: 'z@z.io', subject: 'X' })
    api.gmail.unshift({ id: 'g4', threadId: 'gt4', labelIds: ['INBOX', 'UNREAD'], snippet: 'y', internalDate: '5000', from: 'z@z.io', subject: 'Y' })
    const mails = ['g1', 'g2', 'g3', 'g4'].map((id) => ({ accountId: 'gmail:me@gmail.com', id }))
    await worker.request('mail.prefetch', { mails })
    await new Promise((r) => setTimeout(r, 50))
    // Two at once: both get 429, and the other two are not asked.
    assert.equal(full, 2)
    await worker.request('mail.prefetch', { mails })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(full, 2, 'paused after the 429')
  } finally {
    globalThis.fetch = real
  }
  await worker.deactivate()
})

test('the panel gets only "unchanged" when it already has the copy', async () => {
  const { worker } = await ready()
  const data = await worker.request('inbox.load', { fresh: true })
  assert.deepEqual(await worker.request('inbox.load', { since: data.loadedAt }), { boxes: [], loadedAt: data.loadedAt, unchanged: true })
  const whole = await worker.request('inbox.load', { since: data.loadedAt - 1 })
  assert.equal(whole.unchanged, undefined)
  assert.equal(whole.boxes.length, 2)
  // A reload makes a new copy: it is sent whole.
  await new Promise((r) => setTimeout(r, 2))
  const fresh = await worker.request('inbox.load', { fresh: true, since: data.loadedAt })
  assert.equal(fresh.unchanged, undefined)
  assert.ok(fresh.boxes.length > 0)
  await worker.deactivate()
})

test('a mail archived while it is read is not kept; a removed mailbox leaves no kept mails', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (String(input).includes('/messages/g1?format=full')) await new Promise((r) => setTimeout(r, 100))
    return real(input, init)
  }) as typeof fetch
  const g = { accountId: 'gmail:me@gmail.com', id: 'g1' }
  const fulls = () => api.calls.filter((c) => c.url.includes('/messages/g1?format=full')).length
  try {
    const open = worker.request('mail.open', g)
    await new Promise((r) => setTimeout(r, 10))
    await worker.request('mail.archive', g)
    await open
  } finally {
    globalThis.fetch = real
  }
  await worker.request('mail.open', g)
  assert.equal(fulls(), 2, 'read again: the first read was not kept')

  const o = { accountId: 'outlook:me@outlook.com', id: 'o1' }
  await worker.request('mail.open', o)
  await worker.request('account.remove', { accountId: o.accountId })
  await connect(worker, 'outlook')
  const gets = () => api.calls.filter((c) => c.url.includes('/messages/o1?')).length
  const was = gets()
  await worker.request('mail.open', o)
  assert.equal(gets(), was + 1, 'read again after the mailbox came back')
  await worker.deactivate()
})

test('the kept inbox is written at most every 2 s, and the last change when the worker stops', async () => {
  const { host, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  await new Promise((r) => setTimeout(r, 10))
  const ids = () => ((host.data().storage.inbox as { boxes: { mails: { id: string }[] }[] }).boxes.flatMap((b) => b.mails.map((m) => m.id)))
  assert.ok(ids().includes('g2'))
  await worker.request('mail.archive', { accountId: 'gmail:me@gmail.com', id: 'g2' })
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(ids().includes('g2'), 'not written again at once')
  await worker.deactivate()
  assert.ok(!ids().includes('g2'), 'written when the worker stops')
})

test('older mail: only the mailbox that grew comes back, its kept rows are not read again', async () => {
  const { api, worker } = await ready()
  // The reload the sign-in started ends first: it reads the whole inbox.
  await worker.request('inbox.load', { fresh: true })
  api.paged.on = true
  const first = await worker.request('inbox.load', { fresh: true })
  const gmailBox = first.boxes.find((b) => b.accountId === 'gmail:me@gmail.com')
  assert.deepEqual(gmailBox?.mails.map((m) => m.id), ['g1'])
  assert.equal(gmailBox?.next, '1')
  const before = api.calls.length
  const more = await worker.request('inbox.more', { accountId: 'gmail:me@gmail.com' })
  assert.equal(more.only, 'gmail:me@gmail.com')
  assert.deepEqual(more.boxes.map((b) => b.accountId), ['gmail:me@gmail.com'])
  assert.deepEqual(more.boxes[0].mails.map((m) => m.id), ['g1', 'g2'])
  assert.equal(more.boxes[0].next, null)
  assert.ok(!api.calls.slice(before).some((c) => /\/messages\/g1\?/.test(c.url)), 'the kept row is not read again')
  await worker.deactivate()
})

test('older mail: no cap at 200 rows; when the rows fill an answer, "full" and no more reads', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  const add = (n: number, subject: (i: number) => string) => {
    for (let i = 0; i < n; i++)
      api.gmail.push({ id: `old${api.gmail.length}`, threadId: `ot${api.gmail.length}`, labelIds: ['INBOX'], snippet: 's', internalDate: String(900 - api.gmail.length), from: 'old@o.io', subject: subject(i) })
  }
  // 230 small rows, then big ones: the answer fills up before the mailbox ends.
  add(230, (i) => `Old ${i}`)
  add(200, () => 'B'.repeat(4000))
  api.paged.on = true
  await worker.request('inbox.load', { fresh: true })
  const id = 'gmail:me@gmail.com'
  let box: any
  for (let i = 0; i < 500; i++) {
    box = (await worker.request('inbox.more', { accountId: id })).boxes[0]
    if (!box.next || box.full) break
  }
  assert.equal(box.full, true)
  assert.ok(box.mails.length > 232, 'every page joins the rows, past 200')
  assert.ok(box.next, 'more mail is still there')
  assert.ok(box.mails.length < 432)
  const before = api.calls.length
  const again = (await worker.request('inbox.more', { accountId: id })).boxes[0]
  assert.equal(again.full, true)
  assert.equal(api.calls.length, before, 'a full mailbox reads nothing')
  const load = await worker.request('inbox.load', {})
  assert.ok(Buffer.from(JSON.stringify(load)).length < 1024 * 1024, 'the inbox still fits in one answer')
  await worker.deactivate()
})

test('older mail, slow server: the answer gives up, a second ask joins the same read, the page joins and the panels hear it', async () => {
  const { api, worker } = await ready()
  await worker.request('inbox.load', { fresh: true })
  api.paged.on = true
  await worker.request('inbox.load', { fresh: true })
  main.useTimings({ settle: 50, answer: 50, reload: 22_000, send: 20_000, search: 15_000 })
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (/labelIds=INBOX&maxResults=\d+&pageToken=1/.test(String(input))) await new Promise((r) => setTimeout(r, 200))
    return real(input, init)
  }) as typeof fetch
  try {
    const id = 'gmail:me@gmail.com'
    const pages = () => api.calls.filter((c) => c.url.includes('pageToken=1')).length
    await assert.rejects(worker.request('inbox.more', { accountId: id }), /slow/)
    await assert.rejects(worker.request('inbox.more', { accountId: id }), /slow/)
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(pages(), 1, 'the second ask read nothing again')
    assert.ok(worker.posts.some((p) => p.event === 'inbox.grew' && (p.payload as { accountId: string }).accountId === id))
    const load = await worker.request('inbox.load', {})
    assert.deepEqual(load.boxes.find((b) => b.accountId === id)?.mails.map((m) => m.id), ['g1', 'g2'])
  } finally {
    globalThis.fetch = real
    main.useTimings(null)
  }
  await worker.deactivate()
})

test('Apple Mail list: a row with no preview yet is not passed as known, so it gets one', async () => {
  const { appleMail } = await import('./applemail')
  let known: unknown = null
  const api = appleMail('applemail:me@x.io', 'Me', { name: 'Me', email: 'me@x.io' }, async (_script, input) => {
    known = (input as { known: string[] }).known
    return { mails: [], next: null, unread: 0 }
  })
  const row = (id: string, snippet: string) => ({ accountId: 'applemail:me@x.io', id, threadId: id, from: { name: '', email: '' }, subject: 's', snippet, date: 1, unread: false, attachments: false })
  await api.list(null, new Map([['1', row('1', 'text')], ['2', row('2', '')]]))
  assert.deepEqual(known, ['1'])
})

test('Sent: each mailbox’s Sent folder with who it went to; kept a minute; read again after a send', async () => {
  const { api, worker } = await ready()
  const first = await worker.request('sent.load', {})
  const byId = Object.fromEntries(first.boxes.map((b) => [b.accountId, b]))
  assert.deepEqual(
    byId['gmail:me@gmail.com'].mails.map((m) => [m.id, m.to?.map((p) => p.email)]),
    [['g2', ['me@gmail.com']]]
  )
  assert.deepEqual(
    byId['outlook:me@outlook.com'].mails.map((m) => [m.id, m.to?.[0]?.name, m.date]),
    [['os1', 'Bob', Date.parse('2026-12-01T10:00:00Z')]]
  )
  const sentCalls = () => api.calls.filter((c) => c.url.includes('labelIds=SENT') || c.url.includes('/mailFolders/sentitems/')).length
  const n = sentCalls()
  await worker.request('sent.load', {})
  assert.equal(sentCalls(), n, 'kept for a minute')
  await worker.request('mail.send', { accountId: 'outlook:me@outlook.com', to: 'bob@b.io', cc: '', subject: 'Hi', body: 'x', draft: false })
  await worker.request('sent.load', {})
  assert.equal(sentCalls(), n + 1, 'only the mailbox that sent reads again')
  await worker.request('sent.load', { fresh: true })
  assert.equal(sentCalls(), n + 3)
  const more = await worker.request('sent.more', { accountId: 'gmail:me@gmail.com' })
  assert.equal(more.only, 'gmail:me@gmail.com')
})

test('Apple Mail Sent: ids "s:…", who it went to, open by that id, the next page by offset', async () => {
  const { SCRIPTS } = await import('./applemail')
  const runs: { script: string; input: Record<string, unknown> }[] = []
  const raw = ['From: Me <me@outlook.com>', 'To: Bo <bo@b.io>', 'Subject: Offer', 'Content-Type: text/plain', '', 'Hi Bo'].join('\r\n')
  main.useAppleMailRunner(async (script, input) => {
    const i = input as Record<string, unknown>
    const name = Object.entries(SCRIPTS).find(([, s]) => s === script)?.[0] ?? '?'
    runs.push({ script: name, input: i })
    if (name === 'accounts') return [{ name: 'Outlook', emails: ['me@outlook.com'], enabled: true }]
    if (name === 'list' && i.folder === 'sent')
      return {
        mails: [{ id: 's:5', at: 9000, read: true, subject: 'Offer', sender: 'Me <me@outlook.com>', snippet: 'Hi Bo', to: [{ name: 'Bo', email: 'bo@b.io' }, { name: '', email: '' }] }],
        next: '25',
        unread: null
      }
    if (name === 'list') return { mails: [], next: null, unread: 0 }
    if (name === 'get') return { source: raw, read: true, at: 9000 }
    return true
  })
  try {
    const worker = await mountWorker(main, { host: mockHost() })
    await worker.request('applemail.add', { name: 'Outlook', email: 'me@outlook.com' })
    const sent = await worker.request('sent.load', {})
    const row = sent.boxes[0].mails[0]
    assert.deepEqual([row.id, row.unread, row.to], ['s:5', false, [{ name: 'Bo', email: 'bo@b.io' }]])
    const opened = await worker.request('mail.open', { accountId: 'applemail:me@outlook.com', id: 's:5' })
    assert.equal(opened.mail.text, 'Hi Bo')
    assert.equal(runs.find((r) => r.script === 'get')?.input.id, 's:5')
    await worker.request('sent.more', { accountId: 'applemail:me@outlook.com' })
    assert.equal(runs.filter((r) => r.script === 'list' && r.input.folder === 'sent').pop()?.input.offset, 25)
  } finally {
    main.useAppleMailRunner(null)
  }
})

test('a conversation: its messages oldest first; Copy mail copies all of it, each without the quoted history', async () => {
  const { worker } = await ready()
  const g = { accountId: 'gmail:me@gmail.com', id: 'g1' }
  const t = await worker.request('mail.thread', g)
  assert.deepEqual(t.mails.map((m) => [m.id, m.from.email]), [['g0', 'me@gmail.com'], ['g1', 'ann@a.com']])
  // Rows only: no body goes to the panel with them.
  assert.ok(!('html' in t.mails[0]) && !('text' in t.mails[0]))
  // A mail alone (no other message in its thread) is its own conversation.
  assert.deepEqual((await worker.request('mail.thread', { accountId: 'gmail:me@gmail.com', id: 'g2' })).mails.map((m) => m.id), ['g2'])
  const copies: { text: string }[] = []
  main.useClipboard({ files: false, copy: async (text) => (copies.push({ text }), { files: false }) })
  try {
    await worker.request('mail.copy', g)
    const text = copies[0].text
    assert.match(text, /^Conversation: Plan \(2 messages\)\n\nSubject: Plan\nFrom: Me G <me@gmail\.com>/)
    assert.ok(text.indexOf('Body of g0') < text.indexOf('Body of g1'))
    assert.match(text, /\n----------\n/)
  } finally {
    main.useClipboard(null)
  }
  await worker.deactivate()
})

test('Outlook conversation: by conversationId, oldest first, without drafts, Junk or Deleted Items', async () => {
  const { api, worker } = await ready()
  const t = await worker.request('mail.thread', { accountId: 'outlook:me@outlook.com', id: 'o1' })
  assert.deepEqual(t.mails.map((m) => m.id), ['o1'])
  assert.ok(api.calls.some((c) => c.url.includes("$filter=conversationId eq '") && c.url.includes('isDraft')))
  await worker.deactivate()
})

test('Apple Mail copy: the files of an older message in the conversation, its source read once for all of them', async () => {
  const { SCRIPTS } = await import('./applemail')
  const name = (script: string) => Object.entries(SCRIPTS).find(([, s]) => s === script)?.[0]
  const runs: { script: string; input: Record<string, unknown> }[] = []
  const source = (subject: string, files: string[]) =>
    [
      'From: Ann <ann@a.com>',
      'To: Me <me@outlook.com>',
      `Subject: ${subject}`,
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      `Body of ${subject}`,
      ...files.flatMap((f) => ['--b', `Content-Type: application/pdf; name="${f}"`, `Content-Disposition: attachment; filename="${f}"`, 'Content-Transfer-Encoding: base64', '', 'JVBERg==']),
      '--b--'
    ].join('\r\n')
  main.useAppleMailRunner(async (script, input) => {
    const i = input as Record<string, unknown>
    runs.push({ script: name(script) ?? '?', input: i })
    switch (name(script)) {
      case 'accounts':
        return [{ name: 'Outlook', emails: ['me@outlook.com'], enabled: true }]
      case 'list':
        return { mails: [], next: null, unread: 0 }
      case 'thread':
        return [
          { id: '1', at: 1000, read: true, subject: 'Offer', sender: 'Ann <ann@a.com>', snippet: null, to: [] },
          { id: '2', at: 2000, read: true, subject: 'Re: Offer', sender: 'Ann <ann@a.com>', snippet: null, to: [] }
        ]
      case 'get':
        return i.id === '1' ? { source: source('Offer', ['a.pdf', 'b.pdf']), read: true, at: 1000 } : { source: source('Re: Offer', []), read: true, at: 2000 }
      default:
        return true
    }
  })
  const copies: { files: string[]; textFile?: string }[] = []
  main.useClipboard({ files: true, copy: async (_text, files, _dir, options) => (copies.push({ files: files.map((f) => f.name), textFile: options?.textFile }), { files: true }) })
  try {
    const worker = await mountWorker(main, { host: mockHost() })
    await worker.request('applemail.add', { name: 'Outlook', email: 'me@outlook.com' })
    const r = await worker.request('mail.copy', { accountId: 'applemail:me@outlook.com', id: '2' })
    assert.deepEqual(r, { files: 2, skipped: 0, textOnly: false })
    assert.deepEqual(copies[0], { files: ['a.pdf', 'b.pdf'], textFile: 'Offer.txt' })
    // Message 1: once for the conversation's text, once for its two files (not once per file).
    assert.ok(runs.filter((x) => x.script === 'get' && x.input.id === '1').length <= 2)
    await worker.deactivate()
  } finally {
    main.useAppleMailRunner(null)
    main.useClipboard(null)
  }
})
