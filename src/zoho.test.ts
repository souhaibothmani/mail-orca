// Zoho Mail: the provider's pure parts, then a whole sign-in and mailbox over a fake Zoho.
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { makeFlow, zohoRegionFrom } from './oauth'
import { parseJsonLongIds, zohoSearchKey, zohoSummary } from './providers'
import * as main from './worker'

main.useNotifyOptions({ alerter: null })

test('long ids stay exact; numbers inside strings are left alone', () => {
  const v = parseJsonLongIds('{"a":1796371255378014300,"b":[1796371255378014301, 12],"c":"x:1796371255378014300,","d":-1.5e3,"e":"\\"1234567890123456789"}') as Record<string, unknown>
  assert.equal(v.a, '1796371255378014300')
  assert.deepEqual(v.b, ['1796371255378014301', 12])
  assert.equal(v.c, 'x:1796371255378014300,')
  assert.equal(v.d, -1500)
  assert.equal(v.e, '"1234567890123456789')
})

test('search key: words become entire: terms, Zoho syntax passes as is', () => {
  assert.equal(zohoSearchKey('plan budget'), 'entire:plan::entire:budget')
  assert.equal(zohoSearchKey('"say: hi"'), 'entire:say::entire:hi')
  assert.equal(zohoSearchKey('sender:ann@a.com::has:attachment'), 'sender:ann@a.com::has:attachment')
  assert.equal(zohoSearchKey('  '), null)
})

test('a row: folder and message in the id, read state from both list and search forms', () => {
  const list = zohoSummary('zoho:me@z.eu', { messageId: '1796371255378014300', folderId: '11', status: '0', receivedTime: '1700', sender: 'Ann', fromAddress: 'ann@a.com', subject: 'A &amp; B', hasAttachment: '1' })
  assert.equal(list?.id, '11_1796371255378014300')
  assert.equal(list?.unread, true)
  assert.equal(list?.subject, 'A & B')
  assert.equal(list?.attachments, true)
  assert.equal(list?.date, 1700)
  assert.equal(zohoSummary('z', { messageId: '1', folderId: '2', status: 'read', receivedtime: 5 })?.unread, false)
  assert.equal(zohoSummary('z', { messageId: 'x', folderId: '2' }), null)
})

test('sign-in address: the app region, comma scopes, the fixed redirect; only known servers', () => {
  const flow = makeFlow('zoho', { clientId: 'zid', clientSecret: 's', region: 'zoho.com' }, 1)
  const u = new URL(flow.url)
  assert.equal(u.origin + u.pathname, 'https://accounts.zoho.com/oauth/v2/auth')
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:47913/')
  assert.equal(u.searchParams.get('scope'), 'ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.messages.ALL')
  assert.equal(u.searchParams.get('access_type'), 'offline')
  assert.equal(zohoRegionFrom('http://localhost:47913/?code=1&accounts-server=https%3A%2F%2Faccounts.zoho.eu', 'zoho.com'), 'zoho.eu')
  assert.equal(zohoRegionFrom('http://localhost:47913/?code=1', 'zoho.com'), 'zoho.com')
  assert.throws(() => zohoRegionFrom('http://localhost:47913/?code=1&accounts-server=https%3A%2F%2Faccounts.evil.com', 'zoho.com'), /unknown Zoho server/)
  assert.throws(() => makeFlow('zoho', { clientId: 'zid', region: 'evil.com' }, 1), /no region/)
})

const RAW = [
  'From: Ann <ann@a.com>',
  'To: me@z.eu',
  'Subject: Plan',
  'Message-ID: <m1@a.com>',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Hello there'
].join('\r\n')

type Call = { method: string; url: string; body: string; auth: string }

function fakeZoho() {
  const calls: Call[] = []
  let issued = 0
  // Zoho's JSON: ids as long numbers in the search, strings in the list.
  const list = `{"status":{"code":200},"data":[{"messageId":"1796371255378014300","folderId":"11","status":"0","receivedTime":"3000","sender":"Ann","fromAddress":"ann@a.com","subject":"Plan","summary":"Hello there","hasAttachment":"0"}]}`
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const raw = init?.body
    const body = raw instanceof URLSearchParams ? raw.toString() : raw ? String(raw) : ''
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? ''
    calls.push({ method, url, body, auth })
    const ok = (text: string) => new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url === 'https://accounts.zoho.eu/oauth/v2/token') {
      issued += 1
      return ok(JSON.stringify({ access_token: `za-${issued}`, ...(body.includes('authorization_code') ? { refresh_token: 'zr' } : {}), api_domain: 'https://www.zohoapis.eu', expires_in: 3600 }))
    }
    if (!url.startsWith('https://mail.zoho.eu/api/')) return new Response('', { status: 500 })
    if (!auth.startsWith('Zoho-oauthtoken za-')) return new Response('{"data":{"errorCode":"INVALID_OAUTHTOKEN"}}', { status: 400 })
    const path = url.slice('https://mail.zoho.eu/api'.length)
    if (path === '/accounts') return ok('{"data":[{"accountId":7152762000000002002,"primaryEmailAddress":"me@z.eu","displayName":"Me Z","isDefaultAccount":true}]}')
    const base = '/accounts/7152762000000002002'
    if (path === `${base}/folders`) return ok('{"data":[{"folderId":"10","folderType":"Sent"},{"folderId":"11","folderType":"Inbox"}]}')
    if (path.startsWith(`${base}/messages/view?threadId=1796371255378014300&`))
      return ok('{"data":[{"messageId":1796371255378014300,"folderId":11,"threadId":1796371255378014300,"receivedTime":"3000","fromAddress":"ann@a.com","subject":"Plan"},{"messageId":1796371255378014299,"folderId":10,"threadId":1796371255378014300,"receivedTime":"2000","fromAddress":"me@z.eu","toAddress":"ann@a.com","subject":"Plan"},{"messageId":1796371255378019999,"folderId":11,"threadId":555,"receivedTime":"2500","fromAddress":"x@y.z","subject":"Other"}]}')
    if (path.startsWith(`${base}/messages/view?folderId=10&start=1`)) return ok('{"data":[{"messageId":"1796371255378014999","folderId":"10","status":"1","receivedTime":"4000","fromAddress":"me@z.eu","toAddress":"&quot;Bob&quot;&lt;bob@b.io&gt;","subject":"Sent"}]}')
    if (path.startsWith(`${base}/messages/view?folderId=11&status=unread`)) return ok(list)
    if (path.startsWith(`${base}/messages/view?folderId=11&start=1`)) return ok(list)
    if (path === `${base}/messages/1796371255378014300/originalmessage`) return ok(JSON.stringify({ data: { messageId: '1796371255378014300', content: RAW } }))
    if (path === `${base}/folders/11/messages/1796371255378014300/details`) return ok(list.replace('"data":[', '"data":').replace(/]}$/, '}'))
    if (path.startsWith(`${base}/messages/search?`)) return ok('{"data":[{"messageId":1796371255378014300,"folderId":11,"status":"unread","receivedtime":3000,"fromAddress":"ann@a.com","sender":"Doe, Ann","toAddress":"&quot;Bob&quot;&lt;bob@b.io&gt;","ccAddress":"Not Provided","subject":"Plan"}]}')
    if (path === `${base}/updatemessage` && method === 'PUT') return ok('{"status":{"code":200}}')
    if (path.startsWith(`${base}/messages`) && method === 'POST') return ok('{"status":{"code":200},"data":{}}')
    return new Response(`{"path":"${path}"}`, { status: 404 })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = original) }
}

let restore: (() => void) | null = null
afterEach(() => restore?.())

test('a Zoho mailbox: sign-in in another region, inbox, open, archive, reply, draft, search', async () => {
  const api = fakeZoho()
  restore = api.restore
  const worker = await mountWorker(main, { host: mockHost() })
  await assert.rejects(worker.request('app.save', { provider: 'zoho', label: 'Z', clientId: 'zid', clientSecret: 's' }), /region/)
  await assert.rejects(worker.request('app.save', { provider: 'zoho', label: 'Z', clientId: 'zid', region: 'zoho.com' }), /client secret/)
  let st = await worker.request('app.save', { provider: 'zoho', label: 'Z', clientId: 'zid', clientSecret: 's', region: 'zoho.com' })
  const app = st.apps[0]
  assert.deepEqual([app.provider, app.region, app.hasSecret], ['zoho', 'zoho.com', true])

  const { flowId, url } = await worker.request('account.start', { appId: app.id })
  const state = new URL(url).searchParams.get('state')
  // The app is in the US; the account lives in the EU, so the token comes from there.
  st = await worker.request('account.finish', { flowId, redirect: `http://localhost:47913/?state=${state}&code=zc&location=eu&accounts-server=https%3A%2F%2Faccounts.zoho.eu` })
  const acct = st.accounts[0]
  assert.deepEqual([acct.id, acct.region, acct.zohoAccountId, acct.name], ['zoho:me@z.eu', 'zoho.eu', '7152762000000002002', 'Me Z'])
  const exchange = api.calls.find((c) => c.url.endsWith('/oauth/v2/token'))
  assert.match(exchange?.body ?? '', /code_verifier=/)
  assert.match(exchange?.body ?? '', /client_secret=s/)

  const data = await worker.request('inbox.load', { fresh: true })
  const box = data.boxes.find((b) => b.accountId === acct.id)
  assert.deepEqual(box?.mails.map((m) => [m.id, m.unread, m.from.email]), [['11_1796371255378014300', true, 'ann@a.com']])
  assert.equal(box?.unread, 1)

  const ref = { accountId: acct.id, id: '11_1796371255378014300' }
  const { mail } = await worker.request('mail.open', ref)
  assert.equal(mail.text, 'Hello there')
  assert.equal(mail.messageId, '<m1@a.com>')
  await new Promise((r) => setTimeout(r, 20))
  // The id goes in exact, as a number.
  assert.ok(api.calls.some((c) => c.method === 'PUT' && c.body === '{"mode":"markAsRead","messageId":[1796371255378014300]}'))

  await worker.request('mail.archive', ref)
  assert.ok(api.calls.some((c) => c.method === 'PUT' && c.body === '{"mode":"archiveMails","messageId":[1796371255378014300]}'))

  await worker.request('mail.send', { accountId: acct.id, to: 'ann@a.com', cc: '', subject: 'Re: Plan', body: 'Yes', draft: false, reply: { id: ref.id, all: false } })
  const reply = api.calls.find((c) => c.method === 'POST' && c.url.endsWith('/messages/1796371255378014300'))
  const sent = JSON.parse(reply?.body ?? '{}')
  assert.equal(sent.action, 'reply')
  assert.equal(sent.toAddress, 'ann@a.com')
  assert.equal(sent.fromAddress, 'me@z.eu')
  assert.match(sent.content, /^Yes\n\n/)

  await worker.request('mail.send', { accountId: acct.id, to: '', cc: '', subject: 'Re: Plan', body: 'Later', draft: true, reply: { id: ref.id, all: false } })
  const draft = JSON.parse(api.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/7152762000000002002/messages')).pop()?.body ?? '{}')
  assert.deepEqual([draft.mode, draft.inReplyTo, draft.toAddress], ['draft', '<m1@a.com>', undefined])

  const found = await worker.request('mail.search', { query: 'plan', view: acct.id })
  assert.deepEqual(found.results.map((m) => [m.id, m.unread]), [['11_1796371255378014300', true]])
  assert.match(api.calls.filter((c) => c.url.includes('/messages/search?')).pop()?.url ?? '', /searchKey=entire%3Aplan&/)
  const people = await worker.request('people.suggest', { accountId: acct.id, query: 'bob', remote: true, exclude: [] })
  assert.ok(people.people.some((p) => p.email === 'bob@b.io'))
  // A name with a comma stays whole.
  const doe = await worker.request('people.suggest', { accountId: acct.id, query: 'doe', remote: true, exclude: [] })
  assert.ok(doe.people.some((p) => p.email === 'ann@a.com' && p.name === 'Doe, Ann'))
  const sentBox = await worker.request('sent.load', {})
  assert.deepEqual(sentBox.boxes[0].mails.map((m) => [m.id, m.to?.map((p) => p.email)]), [['10_1796371255378014999', ['bob@b.io']]])
  // Its conversation: this thread's rows only, oldest first (a row of another thread is left out).
  const conv = await worker.request('mail.thread', ref)
  assert.deepEqual(conv.mails.map((m) => m.id), ['10_1796371255378014299', '11_1796371255378014300'])
  assert.ok(api.calls.some((c) => c.url.includes('threadId=1796371255378014300&') && c.url.includes('includesent=true')))
  // Every mail call carried Zoho's own token word.
  assert.ok(api.calls.filter((c) => c.url.startsWith('https://mail.zoho.eu/')).every((c) => c.auth.startsWith('Zoho-oauthtoken ')))
})
