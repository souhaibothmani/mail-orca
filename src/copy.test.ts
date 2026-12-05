// "Copy mail": the text (src/copy.ts) and clip.ts's file names, run by `orca plugin test .`.
import { assert, test } from 'orca/testing'
import * as C from './copy'
import { safeName } from './clip'

const at = new Date(2026, 11, 5, 11, 21).getTime()
const mail = {
  subject: 'Q1 plan',
  from: { name: 'Nora Vale', email: 'nora@acme.test' },
  to: [{ name: 'Sam Rivers', email: 'sam@example.com' }, { name: '', email: 'team@acme.test' }],
  cc: [] as { name: string; email: string }[],
  date: at,
  html: null as string | null,
  text: 'Hi Sam,\r\nthe numbers.\r\n' as string | null
}

test('copy text: headers, a blank line, then the body; Cc and Attachments only when there are any', () => {
  assert.equal(
    C.mailText(mail, []),
    'Subject: Q1 plan\nFrom: Nora Vale <nora@acme.test>\nTo: Sam Rivers <sam@example.com>, team@acme.test\nDate: Sat 5 Dec 2026, 11:21\n\nHi Sam,\nthe numbers.\n'
  )
  const withAll = C.mailText({ ...mail, subject: '', cc: [{ name: 'Ivo Brandt', email: 'ivo@acme.test' }] }, ['a.pdf', 'b.png'])
  assert.match(withAll, /^Subject: \(no subject\)\n/)
  assert.match(withAll, /\nCc: Ivo Brandt <ivo@acme.test>\nDate: .*\nAttachments: a\.pdf, b\.png\n\n/)
})

test('copy text: the plain part wins; else the HTML made text, never HTML', () => {
  assert.equal(C.bodyText({ html: '<p>html</p>', text: 'plain' }), 'plain')
  const fromHtml = C.bodyText({ html: '<style>p{}</style><p>Hi &amp; <b>bye</b></p><script>alert(1)</script><br>x', text: null })
  assert.equal(fromHtml, 'Hi & bye\n\nx')
  assert.equal(C.bodyText({ text: '  ', html: '<div onclick="x()">Hello</div>' }), 'Hello')
  assert.match(C.mailText({ ...mail, text: null, html: null }, []), /Date: [^\n]*\n$/)
})

test('copy date: weekday, day, month, year and the local time', () => {
  assert.equal(C.copyDate(new Date(2026, 0, 2, 9, 5).getTime()), 'Fri 2 Jan 2026, 09:05')
  assert.equal(C.copyDate(0), '')
})

test('files to copy: inline pictures of the body left out; at most 20 files and 100 MB', () => {
  const html = '<p>Hi</p><img src="cid:logo@acme">'
  const files = [
    { name: 'logo.png', size: 10, cid: 'logo@acme' },
    { name: 'photo.jpg', size: 10, cid: 'photo@acme' },
    { name: 'a.pdf', size: 20 }
  ]
  // A cid the HTML does not show is a real attachment; one it shows is not.
  assert.deepEqual(C.pickFiles(files, html), { take: [1, 2], skipped: [], inline: [0] })
  // The whole cid only: cid:1 in the HTML does not hide the file whose cid is 10.
  assert.equal(C.isInline({ name: 'x', size: 1, cid: '1' }, '<img src="cid:10">'), false)
  assert.equal(C.isInline({ name: 'x', size: 1, cid: '1' }, '<img src="cid:1">'), true)
  assert.equal(C.isInline({ name: 'x', size: 1, cid: 'a b' }, '<img src=cid:a%20b>'), true)
  // Without HTML nothing is inline.
  assert.deepEqual(C.pickFiles(files, null).inline, [])
  const limits = { maxFiles: 2, maxBytes: 100, perFile: 60 }
  const many = [
    { name: '1', size: 50 },
    { name: 'big', size: 70 },
    { name: '2', size: 40 },
    { name: '3', size: 5 },
    { name: '4', size: 1 }
  ]
  // 'big' is over one file's limit; after two files the rest go by name only.
  assert.deepEqual(C.pickFiles(many, null, limits), { take: [0, 2], skipped: [1, 3, 4], inline: [] })
  // Over the total: skipped, a smaller one after it still fits.
  assert.deepEqual(C.pickFiles([{ name: 'a', size: 80 }, { name: 'b', size: 30 }, { name: 'c', size: 20 }], null, { maxFiles: 9, maxBytes: 100, perFile: 100 }).take, [0, 2])
})

test('clip safeName: no path, no characters Finder refuses, never empty', () => {
  assert.equal(safeName('../../etc/passwd'), '_.._etc_passwd')
  assert.equal(safeName('a:b\\c/d.pdf'), 'a_b_c_d.pdf')
  assert.equal(safeName('...hidden'), 'hidden')
  assert.equal(safeName('line\nbreak.txt'), 'line_break.txt')
  assert.equal(safeName(''), 'file')
  assert.equal(safeName('   ', 'x'), 'x')
  assert.equal(safeName('n'.repeat(300)).length, 200)
  assert.equal(new TextEncoder().encode(safeName('é'.repeat(150) + '.docx')).length <= 200, true)
  assert.ok(safeName('é'.repeat(150) + '.docx').endsWith('.docx'))
})

test('copied file names fit a disk: at most 200 UTF-8 bytes, the extension kept', () => {
  assert.equal(C.fitName('a.pdf'), 'a.pdf')
  const long = C.fitName(`${'報'.repeat(120)}.pdf`)
  assert.ok(Buffer.byteLength(long) <= 200)
  assert.match(long, /^報+\.pdf$/)
  assert.ok(Buffer.byteLength(safeName(long)) <= 255)
  // A long ASCII name keeps its extension through clip.ts's cut too.
  assert.match(safeName(C.fitName(`${'a'.repeat(250)}.pdf`)), /^a+\.pdf$/)
})

test('a reply without its quoted history; a conversation oldest first, with a count', () => {
  const reply = 'Yes, Thursday works.\n\nOn Fri, 5 Dec 2026 at 11:21, Nora Vale <nora@acme.test> wrote:\n> Can we meet?\n> Nora'
  assert.equal(C.withoutQuote(reply), 'Yes, Thursday works.')
  const it = 'Va bene.\n\nIl giorno ven 5 dic 2026 alle 11:21 Nora\nVale <nora@acme.test> ha scritto:\n\n> Ci vediamo?'
  assert.equal(C.withoutQuote(it), 'Va bene.')
  assert.equal(C.withoutQuote('Ok\n\n-----Original Message-----\nFrom: x\nhello'), 'Ok')
  // Only quoted text: kept whole (a bare forward).
  assert.equal(C.withoutQuote('> only this'), '> only this')
  const a = { ...mail, subject: 'Q1 plan', text: 'First', html: null }
  const b = { ...mail, subject: 'Re: Q1 plan', text: 'Second\n\nOn Mon, X wrote:\n> First', html: null }
  const t = C.threadText([{ mail: a, files: [] }, { mail: b, files: ['x.pdf'] }], 1)
  assert.match(t, /^Conversation: Q1 plan \(3 messages, 1 could not be read and is left out\)\n\nSubject: Q1 plan\n/)
  assert.ok(t.indexOf('First') < t.indexOf('Second'))
  assert.ok(!t.includes('> First'))
  assert.match(t, /Attachments: x\.pdf/)
  // One message: exactly as before.
  assert.equal(C.threadText([{ mail: a, files: [] }]), C.mailText(a, []))
})

test('Apple Mail conversations: the subject without Re:/Fwd:/R:/I: marks, any case', async () => {
  const { baseSubject } = await import('./applemail')
  assert.equal(baseSubject('Re: R: Fwd: Contratto di Abbonamento'), 'contratto di abbonamento')
  assert.equal(baseSubject('RE[2]:  Q1   plan'), 'q1 plan')
  assert.equal(baseSubject('Riunione: lunedì'), 'riunione: lunedì')
})

test('conversation copy: Outlook and Gmail HTML replies lose their quoted original; forwards and signatures stay whole', () => {
  const outlook = '<div>Approved, go ahead.</div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>From:</b> Ann</div><div>Old text</div>'
  assert.equal(C.ownText({ subject: 'RE: Budget', html: outlook, text: null }).trim(), 'Approved, go ahead.')
  const gmailHtml = '<div>Sounds good</div><div class="gmail_quote"><div>On Mon wrote:</div><blockquote>old</blockquote></div>'
  assert.equal(C.ownText({ subject: 'Re: x', html: gmailHtml, text: null }).trim(), 'Sounds good')
  // A forward keeps what it forwards.
  assert.match(C.ownText({ subject: 'Fwd: Offer', html: null, text: 'See below\n\n-----Original Message-----\nFrom: x\nThe offer' }), /The offer/)
  // A line of underscores in a signature is not the start of an original.
  assert.match(C.withoutQuote('Thanks\n__________\nSam Rivers\nAcme'), /Sam Rivers/)
  assert.equal(C.withoutQuote('Ok\n\n________________________________\nFrom: Ann\nSent: Monday\nOld'), 'Ok')
})

test('Apple Mail HTML: only the cited parts go; an answer between two of them stays', () => {
  const html = '<div>See inline.</div><blockquote type="cite">Q1?</blockquote><div>Yes.</div><blockquote type="cite">Q2?</blockquote><div>No.</div>'
  const t = C.ownText({ subject: 'Re: q', html, text: null })
  assert.ok(t.includes('Yes.') && t.includes('No.') && !t.includes('Q1?'))
})
