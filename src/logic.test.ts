// The panel's pure logic (panel/logic.js), run in Node by `orca plugin test .`.
import { assert, test } from 'orca/testing'
import * as L from '../panel/logic.js'
import type { InboxData, MailSummary } from './protocol'

function row(accountId: string, id: string, date: number, unread = false): MailSummary {
  return { accountId, id, threadId: id, from: { name: '', email: 'a@b.c' }, subject: id, snippet: '', date, unread, attachments: false }
}

const data: InboxData = {
  loadedAt: 1,
  boxes: [
    { accountId: 'gmail:a', mails: [row('gmail:a', 'g1', 300, true), row('gmail:a', 'g2', 100)], unread: 7, next: null, error: null },
    { accountId: 'outlook:b', mails: [row('outlook:b', 'o1', 200, true), row('outlook:b', 'o2', 50, true)], unread: null, next: 'x', error: null }
  ]
}

test('all inboxes: every mailbox, newest first; one mailbox: only its rows', () => {
  assert.deepEqual(L.mailsOf(data, L.ALL).map((m: MailSummary) => m.id), ['g1', 'o1', 'g2', 'o2'])
  assert.deepEqual(L.mailsOf(data, 'outlook:b').map((m: MailSummary) => m.id), ['o1', 'o2'])
  assert.deepEqual(L.mailsOf(null, L.ALL), [])
})

test('unread: the provider count when given, else the unread rows loaded', () => {
  assert.equal(L.unreadOf(data, 'gmail:a'), 7)
  assert.equal(L.unreadOf(data, 'outlook:b'), 2)
  assert.equal(L.unreadOf(data, L.ALL), 9)
})

test('dates read like a mail app', () => {
  const now = new Date(2026, 11, 2, 15, 0)
  assert.equal(L.dateLabel(new Date(2026, 11, 2, 9, 5).getTime(), now), '09:05')
  assert.equal(L.dateLabel(new Date(2026, 11, 1, 23, 0).getTime(), now), 'Yesterday')
  assert.match(L.dateLabel(new Date(2025, 0, 3).getTime(), now), /2025/)
  assert.equal(L.dateLabel(0, now), '')
})

test('a kept view whose mailbox is gone falls back to all inboxes', () => {
  const accounts = [{ id: 'gmail:a' }]
  assert.equal(L.validView('gmail:a', accounts), 'gmail:a')
  assert.equal(L.validView('outlook:gone', accounts), L.ALL)
  assert.equal(L.colorOf('gmail:a'), L.colorOf('gmail:a'))
  assert.equal(L.senderName({ name: '', email: 'ann@a.com' }), 'ann')
})

test('To and Cc: the address being typed, and picking a suggestion into the field', () => {
  assert.deepEqual(L.tokenAt('ann@a.com, rube', 15), { start: 11, text: 'rube' })
  assert.deepEqual(L.pickInto('ann@a.com, rube', 15, { name: 'Ruben', email: 'r@x.io' }), { value: 'ann@a.com, Ruben <r@x.io>, ', caret: 27 })
  // Typing in front of other addresses keeps them.
  assert.deepEqual(L.pickInto('rube, bob@b.io', 4, { name: '', email: 'r@x.io' }), { value: 'r@x.io, bob@b.io', caret: 8 })
  assert.equal(L.personText({ name: 'Doe, Jane', email: 'j@x.io' }), '"Doe, Jane" <j@x.io>')
  assert.deepEqual(L.emailsIn('Ann <ANN@a.com>; b@y.io'), ['ann@a.com', 'b@y.io'])
  assert.equal(L.SUGGEST_FROM, 4)
})

test('search: every word in sender, subject or first words, accents ignored; results once each, newest first', () => {
  const m = { ...row('gmail:a', 'g1', 300), from: { name: 'Rubén Van Dam', email: 'ruben@boi.test' }, subject: 'Q1 plan', snippet: 'numbers for Thursday' }
  assert.equal(L.matchesQuery(m, 'ruben q1'), true)
  assert.equal(L.matchesQuery(m, 'THURSDAY'), true)
  assert.equal(L.matchesQuery(m, 'boi.test'), true)
  assert.equal(L.matchesQuery(m, 'ruben friday'), false)
  assert.equal(L.matchesQuery(m, '  '), false)
  const a = row('gmail:a', 'x', 100)
  const b = row('outlook:b', 'y', 200)
  assert.deepEqual(L.searchResults([a], [b, a]).map((r: MailSummary) => r.id), ['y', 'x'])
})

test('To read: a mark goes on top once, unread, with its row kept', () => {
  const a = row('gmail:a', 'g1', 300)
  let list = L.markToRead([], a, 10)
  list = L.markToRead(list, row('outlook:b', 'o1', 200), 20)
  list = L.markToRead(list, a, 30)
  assert.deepEqual(list.map((e: MailSummary) => e.id), ['g1', 'o1'])
  assert.equal(list[0].unread, true)
  assert.equal(list[0].subject, 'g1')
  assert.equal(list[0].at, 30)
  assert.deepEqual(L.unmarkToRead(list, a).map((e: MailSummary) => e.id), ['o1'])
  const many = Array.from({ length: L.TO_READ_MAX + 5 }, (_, i) => row('gmail:a', `x${i}`, i))
  assert.equal(many.reduce((l: unknown[], m) => L.markToRead(l, m), []).length, L.TO_READ_MAX)
})

test('To read: opening a mail clears its mark and its conversation, not other mailboxes', () => {
  const t1 = { ...row('gmail:a', 'g1', 300), threadId: 'T' }
  const t2 = { ...row('gmail:a', 'g2', 400), threadId: 'T' }
  const other = { ...row('outlook:b', 'g1', 100), threadId: 'T' }
  const list = [t1, other, row('gmail:a', 'g3', 50)].reduce((l: unknown[], m) => L.markToRead(l, m), [])
  assert.deepEqual(L.openedToRead(list, t2).map((e: MailSummary) => `${e.accountId}/${e.id}`), ['gmail:a/g3', 'outlook:b/g1'])
  assert.deepEqual(L.openedToRead(list, { accountId: 'gmail:a', id: 'g3', threadId: '' }).length, 2)
})

test('To read: a stored list is checked; only connected mailboxes, of the view', () => {
  const back = L.toReadBack([
    { accountId: 'gmail:a', id: 'g1', subject: 7, at: 5, unread: false },
    { accountId: 'gmail:a', id: 'g1' },
    { id: 'x' },
    null,
    { accountId: 'gone:c', id: 'c1' },
    { accountId: 'outlook:b', id: 'o1', from: { name: 'Nora Vale', email: 'nora@acme.test' } }
  ])
  assert.deepEqual(back.map((e: MailSummary) => e.id), ['g1', 'c1', 'o1'])
  assert.equal(back[0].subject, '')
  assert.equal(back[0].unread, false)
  assert.equal(back[0].threadId, 'g1')
  assert.deepEqual(L.toReadBack('nope'), [])
  const ids = ['gmail:a', 'outlook:b']
  assert.deepEqual(L.toReadOf(back, L.ALL, ids).map((e: MailSummary) => e.id), ['g1', 'o1'])
  assert.deepEqual(L.toReadOf(back, 'outlook:b', ids).map((e: MailSummary) => e.id), ['o1'])
})

test('To read: a late stored list joins the marks made here; a mark taken away stays away', () => {
  const here = L.markToRead([], row('gmail:a', 'new', 1), 50)
  const stored = [
    { ...L.toReadEntry(row('gmail:a', 'old', 1), 40) },
    { ...L.toReadEntry(row('gmail:a', 'gone', 1), 60) },
    { ...L.toReadEntry(row('gmail:a', 'new', 1), 10), subject: 'stale' }
  ]
  const out = L.toReadMerged(here, stored, new Set([L.toReadKey({ accountId: 'gmail:a', id: 'gone' })]))
  assert.deepEqual(out.map((e: MailSummary) => e.id), ['new', 'old'])
  assert.equal(out[0].subject, 'new')
  assert.deepEqual(L.toReadMerged([], undefined, new Set()), [])
})
