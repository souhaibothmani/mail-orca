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
