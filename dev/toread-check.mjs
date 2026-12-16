// "To read": mark a mail from its row or from the open mail, see it on top of the inbox (and out
// of its place in the list), unread in the mailbox; it stays across a reload, the bookmark takes
// it out, and opening it (row, notification) clears the mark. Archived, gone or mailbox removed:
// it leaves the list. Headless Chromium against dev/mock.js. Serve the repo, then:
//   PORT=8790 CHROME=/path/to/chrome-headless-shell node dev/toread-check.mjs
// Needs playwright-core next to it (npm i playwright-core); not a repo dependency.
import { chromium } from 'playwright-core'
const U = `http://127.0.0.1:${process.env.PORT || 8790}/dev/harness.html`
const b = await chromium.launch({ executablePath: process.env.CHROME })
const p = await b.newPage({ viewport: { width: 380, height: 760 } })
const errors = []
let checks = 0
let failed = 0
const check = (ok, m) => {
  checks++
  if (!ok) {
    failed++
    console.log('FAIL', m)
  }
}
p.on('pageerror', (e) => errors.push(String(e)))
const settle = () => p.waitForTimeout(400)
const reload = async () => {
  await p.reload()
  await p.waitForSelector('.mail')
  await settle()
}
/** The To read rows' subjects, and the subjects of the other rows. */
const marked = () => p.$$eval('.mail.to-read .subject', (els) => els.map((e) => e.textContent))
const inbox = () => p.$$eval('.mail:not(.to-read) .subject', (els) => els.map((e) => e.textContent))
const reads = () => p.evaluate(() => window.__reads || [])
const row = (subject, cls = ':not(.to-read)') => p.locator(`.mail${cls}`, { hasText: subject })

await p.goto(U)
await p.evaluate(() => sessionStorage.clear())
await reload()
check((await p.locator('.section-head').count()) === 0, 'To read section shown with no marks')

// 1. From a row: on top, unread there and in the mailbox, out of its place.
await row('Build #412 passed').hover()
await row('Build #412 passed').locator('[aria-label="Mark to read"]').click()
await settle()
check(JSON.stringify(await marked()) === '["Build #412 passed"]', 'row not in To read: ' + (await marked()))
check(!(await inbox()).includes('Build #412 passed'), 'marked row still in its place')
check((await p.locator('.mail.to-read.unread').count()) === 1, 'marked row not unread')
check((await reads()).some((r) => r.id === 'g2' && r.read === false), 'not marked unread in the mailbox')
check((await p.textContent('.section-head:not(.plain)')).includes('To read'), 'no To read header')

// 2. It stays across a reload; folding hides the rows and stays folded.
await reload()
check(JSON.stringify(await marked()) === '["Build #412 passed"]', 'mark lost on reload')
await p.click('[data-k="to-read-head"]')
check((await marked()).length === 0, 'folded section still shows rows')
await reload()
check((await marked()).length === 0, 'fold lost on reload')
await p.click('[data-k="to-read-head"]')
check((await marked()).length === 1, 'unfold did not show the row')

// 3. The bookmark takes it out: back in its place, no mailbox call.
const before = (await reads()).length
await row('Build #412 passed', '.to-read').locator('.to-read-pin').click()
await settle()
check((await marked()).length === 0 && (await p.locator('.section-head').count()) === 0, 'bookmark did not take it out')
check((await inbox()).includes('Build #412 passed'), 'not back in its place')
check((await reads()).length === before, 'taking out called the mailbox')

// 4. From the open mail: back to the list, in To read, unread in the mailbox.
await row('Your booking is confirmed').click()
await p.waitForSelector('h1.subject')
await p.waitForSelector('.mail-text, .mail-html')
await p.click('[aria-label="Mark to read: keep it in To read, unread"]')
await p.waitForSelector('.mail.to-read')
await settle()
check(JSON.stringify(await marked()) === '["Your booking is confirmed"]', 'open mail not in To read: ' + (await marked()))
check((await reads()).some((r) => r.id === 'o2' && r.read === false), 'open mail not marked unread')

// 5. Opening it from To read clears the mark.
await row('Your booking is confirmed', '.to-read').click()
await p.waitForSelector('h1.subject')
await settle()
await p.click('button.back')
await settle()
check((await marked()).length === 0, 'opening did not clear the mark')

// 6. A notification that opens it clears it too.
await row('Re: logo files').hover()
await row('Re: logo files').locator('[aria-label="Mark to read"]').click()
await settle()
await p.evaluate(() => window.__emit('notify.open', { target: { accountId: 'gmail:sam.rivers@example.com', id: 'g3' } }))
await p.waitForSelector('h1.subject')
await settle()
await p.click('button.back')
await settle()
check((await marked()).length === 0, 'notification open did not clear the mark')

// 7. Archived elsewhere: it leaves the list.
await row('Build #412 passed').hover()
await row('Build #412 passed').locator('[aria-label="Mark to read"]').click()
await settle()
await p.evaluate(() => window.__emit('mail.changed', { accountId: 'gmail:sam.rivers@example.com', id: 'g2', archived: true }))
await settle()
check((await marked()).length === 0, 'archived mail still in To read')

// 8. Not loaded (an older page, another folder): drawn from what was kept. Gone: opens to the list, no error.
await row('Contract review').hover()
await row('Contract review').locator('[aria-label="Mark to read"]').click()
await settle()
await p.evaluate(() => {
  const box = window.__mock.data.boxes[1]
  box.mails = box.mails.filter((m) => m.id !== 'o1')
  window.__mock.data.loadedAt = 5
})
await p.click('[aria-label="Refresh"]')
await settle()
check(JSON.stringify(await marked()) === '["Contract review — next steps"]', 'kept row not drawn when not loaded')
await row('Contract review', '.to-read').click()
await p.waitForSelector('.mail')
await settle()
check((await marked()).length === 0, 'gone mail still in To read')
check((await p.locator('.banner.error').count()) === 0, 'gone mail showed an error')

// 9. A mailbox removed: its marks go.
await row('Q1 plan').hover()
await row('Q1 plan').locator('[aria-label="Mark to read"]').click()
await settle()
await row('Your booking is confirmed').hover()
await row('Your booking is confirmed').locator('[aria-label="Mark to read"]').click()
await settle()
check((await marked()).length === 2, 'two marks expected')
await p.evaluate(() => {
  window.__mock.state.accounts = window.__mock.state.accounts.filter((a) => !a.id.startsWith('outlook:'))
  window.__emit('accounts.changed', { at: Date.now() })
})
await settle()
check(JSON.stringify(await marked()) === '["Q1 plan: numbers for Thursday"]', 'removed mailbox kept its mark: ' + (await marked()))
await reload()
check(JSON.stringify(await marked()) === '["Q1 plan: numbers for Thursday"]', 'removed mailbox mark back after reload')

// 10. Slow storage: a mail archived before the stored marks come in does not come back with them.
await p.evaluate(() => sessionStorage.setItem('mock.keptDelay', '3500'))
await p.reload()
await p.waitForSelector('.mail')
check((await marked()).length === 0, 'marks shown before the slow storage answered')
await p.evaluate(() => window.__emit('mail.changed', { accountId: 'gmail:sam.rivers@example.com', id: 'g1', archived: true }))
await p.waitForTimeout(4500)
check((await marked()).length === 0, 'archived mark came back with the late storage: ' + (await marked()))
await reload()
check((await marked()).length === 0, 'archived mark back after reload')

check(errors.length === 0, 'page errors: ' + errors.join(' | '))
console.log(`${checks - failed}/${checks} checks passed`)
await b.close()
process.exit(failed ? 1 : 0)
