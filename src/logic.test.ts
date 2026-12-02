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
