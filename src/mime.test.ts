// Mail text in and out (src/mime.ts) and Gmail payload parsing, run by `orca plugin test .`.
import { assert, test } from 'orca/testing'
import * as M from './mime'
import { gmailBody, unescapeSnippet } from './providers'
import type { MailFull } from './protocol'

function mail(extra: Partial<MailFull> = {}): MailFull {
  return {
    accountId: 'gmail:me@x.com',
    id: 'm1',
    threadId: 't1',
    from: { name: 'Ann', email: 'ann@a.com' },
    subject: 'Plan',
    snippet: '',
    date: Date.UTC(2026, 11, 1, 9, 30),
    unread: false,
    attachments: false,
    to: [{ name: 'Me', email: 'me@x.com' }],
    cc: [],
    replyTo: [],
    html: null,
    text: 'Hello\nsee you',
    messageId: '<abc@a.com>',
    references: '<root@a.com>',
    files: [],
    ...extra
  }
}

test('addresses: names, quotes with commas, bare emails, encoded names', () => {
  assert.deepEqual(M.parseAddresses('"Doe, Jane" <jane@x.com>, bob@y.com; Al <al@z.it>'), [
    { name: 'Doe, Jane', email: 'jane@x.com' },
    { name: '', email: 'bob@y.com' },
    { name: 'Al', email: 'al@z.it' }
  ])
  assert.deepEqual(M.parseAddresses('=?UTF-8?B?w4lsaXNl?= <e@x.fr>'), [{ name: 'Élise', email: 'e@x.fr' }])
  assert.deepEqual(M.parseAddresses(''), [])
  assert.equal(M.formatPerson({ name: 'Doe, Jane', email: 'j@x.com' }), '"Doe, Jane" <j@x.com>')
  assert.equal(M.formatPerson({ name: '', email: 'j@x.com' }), 'j@x.com')
})

test('recipients typed in the composer: bad ones come apart', () => {
  const r = M.splitRecipients('ann@a.com, not-an-address, Bob <bob@b.io>')
  assert.deepEqual(r.people.map((p) => p.email), ['ann@a.com', 'bob@b.io'])
  assert.deepEqual(r.bad, ['not-an-address'])
})

test('headers: ASCII stays, the rest goes out as UTF-8 words and comes back the same', () => {
  assert.equal(M.encodeHeader('Hello'), 'Hello')
  const long = 'Réunion à 15h — très importante, on parle du budget de l’année prochaine ✅'
  const enc = M.encodeHeader(long)
  assert.match(enc, /^=\?UTF-8\?B\?/)
  for (const word of enc.split(' ')) assert.ok(word.length <= 75, `word too long: ${word.length}`)
  assert.equal(M.decodeHeader(enc), long)
  assert.equal(M.decodeHeader('=?iso-8859-1?Q?Caf=E9_cr=E8me?='), 'Café crème')
})

test('a raw message: headers, threading, UTF-8 body in base64', () => {
  const raw = M.buildRaw({
    from: { name: 'Souhaib', email: 'me@x.com' },
    to: [{ name: 'Ann', email: 'ann@a.com' }],
    cc: [],
    subject: 'Re: Plan ✅',
    text: 'Ciao\nà domani',
    inReplyTo: '<abc@a.com>',
    references: '<root@a.com>',
    date: new Date(Date.UTC(2026, 11, 2, 10, 0))
  })
  const [head, body] = raw.split('\r\n\r\n')
  assert.match(head, /^From: Souhaib <me@x\.com>\r\nTo: Ann <ann@a\.com>\r\nSubject: =\?UTF-8\?B\?/)
  assert.match(head, /\r\nIn-Reply-To: <abc@a\.com>\r\nReferences: <root@a\.com>\r\n <abc@a\.com>\r\n/)
  // A long thread keeps the first id and the last nine, one per folded line.
  const many = Array.from({ length: 40 }, (_, i) => `<id${i}@a.com>`).join(' ')
  const long = M.buildRaw({ from: { name: '', email: 'me@x.com' }, to: [], cc: [], subject: 's', text: '', inReplyTo: '<last@a.com>', references: many })
  const refs = /References: ([\s\S]*?)\r\n(?! )/.exec(long)?.[1] ?? ''
  assert.deepEqual(refs.split('\r\n ').length, 10)
  assert.ok(refs.startsWith('<id0@a.com>') && refs.endsWith('<last@a.com>'))
  for (const line of long.split('\r\n')) assert.ok(line.length <= 998)
  assert.ok(!/\r\nCc:/.test(head), 'no empty Cc')
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Ciao\r\nà domani')
  assert.equal(M.fromBase64Url(M.toBase64Url(raw)), raw)
})

test('reply: Reply-To wins, reply all adds the others once and never me', () => {
  const m = mail({
    to: [{ name: 'Me', email: 'ME@x.com' }, { name: 'Bob', email: 'bob@b.io' }],
    cc: [{ name: 'Ann again', email: 'ann@a.com' }, { name: 'Cy', email: 'cy@c.io' }]
  })
  assert.deepEqual(M.replyRecipients(m, 'me@x.com', false), { to: [{ name: 'Ann', email: 'ann@a.com' }], cc: [] })
  const all = M.replyRecipients(m, 'me@x.com', true)
  assert.deepEqual(all.to.map((p) => p.email), ['ann@a.com'])
  assert.deepEqual(all.cc.map((p) => p.email), ['bob@b.io', 'cy@c.io'])
  const withReplyTo = M.replyRecipients(mail({ replyTo: [{ name: '', email: 'list@l.org' }] }), 'me@x.com', false)
  assert.deepEqual(withReplyTo.to.map((p) => p.email), ['list@l.org'])
  // My own sent mail: the reply goes to its recipients.
  const mine = M.replyRecipients(mail({ from: { name: 'Me', email: 'me@x.com' }, to: [{ name: 'Z', email: 'z@z.io' }] }), 'me@x.com', false)
  assert.deepEqual(mine.to.map((p) => p.email), ['z@z.io'])
  assert.equal(M.replySubject('Plan'), 'Re: Plan')
  assert.equal(M.replySubject('RE: Plan'), 'RE: Plan')
})

test('quote and HTML to text for the quoted original', () => {
  const q = M.quote(mail(), 'Hello\n\nbye')
  assert.match(q, /^On .+, Ann <ann@a\.com> wrote:\n> Hello\n>\n> bye$/)
  assert.equal(M.htmlToText('<style>p{}</style><p>Hi &amp; <b>bye</b></p><br>x'), 'Hi & bye\n\nx')
})

test('Gmail payload: HTML over text, files listed, snippet unescaped', () => {
  const b64 = (s: string) => M.toBase64Url(s)
  const body = gmailBody({
    mimeType: 'multipart/mixed',
    parts: [
      {
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/plain', body: { data: b64('plain é') } },
          { mimeType: 'text/html', body: { data: b64('<p>html é</p>') } }
        ]
      },
      { mimeType: 'application/pdf', filename: 'offer.pdf', body: { attachmentId: 'a1', size: 2048 } }
    ]
  })
  assert.equal(body.html, '<p>html é</p>')
  assert.equal(body.text, 'plain é')
  assert.deepEqual(body.files, [{ name: 'offer.pdf', size: 2048 }])
  assert.equal(unescapeSnippet('Tom &amp; Jerry &#39;hi&#39; &lt;3 &#8364;'), "Tom & Jerry 'hi' <3 €")
})

test('a raw message: nested multipart, base64 and quoted-printable bodies, charsets, files', () => {
  const html = Buffer.from('<p>Ciao <b>Élise</b></p>').toString('base64')
  const raw = [
    'From: =?UTF-8?B?w4lsaXNl?= <e@x.fr>',
    'To: Me <me@outlook.com>, Bob <bob@b.io>',
    'Subject: =?UTF-8?Q?R=C3=A9union?=',
    'Message-ID: <m1@x.fr>',
    'Content-Type: multipart/mixed; boundary="outer"',
    '',
    'preamble',
    '--outer',
    'Content-Type: multipart/alternative;',
    ' boundary=inner',
    '',
    '--inner',
    'Content-Type: text/plain; charset=iso-8859-1',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Caf=E9 cr=E8me, soft=',
    ' break',
    '--inner',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    html,
    '--inner--',
    '--outer',
    'Content-Type: application/pdf; name="x.pdf"',
    "Content-Disposition: attachment; filename*=utf-8''offerta%20%C3%A9.pdf",
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('12345').toString('base64'),
    '--outer',
    'Content-Type: message/rfc822',
    '',
    'Subject: forwarded',
    '',
    'old',
    '--outer--',
    'epilogue'
  ].join('\r\n')
  const p = M.parseMessage(raw)
  assert.equal(p.headers['message-id'], '<m1@x.fr>')
  assert.equal(M.decodeHeader(p.headers.subject), 'Réunion')
  assert.deepEqual(M.parseAddresses(p.headers.from), [{ name: 'Élise', email: 'e@x.fr' }])
  assert.equal(p.text, 'Café crème, soft break')
  assert.equal(p.html, '<p>Ciao <b>Élise</b></p>')
  assert.deepEqual(p.inline, {})
  const rel = M.parseMessage('Content-Type: multipart/related; boundary=r\r\n\r\n--r\r\nContent-Type: text/html\r\n\r\n<img src="cid:logo@x">\r\n--r\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--r--', { inline: true })
  assert.deepEqual(rel.inline, { 'logo@x': { type: 'image/png', base64: 'iVBORw0KGgo=', size: 8 } })
  assert.deepEqual(p.files, [
    { name: 'offerta é.pdf', size: 5 },
    { name: 'message.eml', size: 'Subject: forwarded\r\n\r\nold'.length }
  ])
})

test('a raw message: a plain one, 8bit text already decoded, LF line ends', () => {
  const p = M.parseMessage('From: a@b.c\nSubject: Hi\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\nàèì\nbye\n')
  assert.equal(p.text, 'àèì\nbye\n')
  assert.equal(p.html, null)
  assert.deepEqual(p.files, [])
  assert.equal(M.headerParam('text/plain; charset="UTF-8"; format=flowed', 'charset'), 'UTF-8')
  assert.equal(M.headerParam('attachment; filename=a.txt', 'filename'), 'a.txt')
})

test('a raw message: a cut multipart keeps its last part; a part may have no headers; latin QP', () => {
  const cut = M.parseMessage('Content-Type: multipart/alternative; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nplain\r\n--b\r\nContent-Type: text/html\r\n\r\n<p>h</p>\r\n')
  assert.equal(cut.text, 'plain')
  assert.equal(cut.html, '<p>h</p>')
  const bare = M.parseMessage('Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n\r\nhello\r\n--b--')
  assert.equal(bare.text, 'hello')
  // Mail gives the source as text: an è already there in a latin-1 QP part stays è.
  const latin = M.parseMessage('Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaffè =E8')
  assert.equal(latin.text, 'caffè è')
})
