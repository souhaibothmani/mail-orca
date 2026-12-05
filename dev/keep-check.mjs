// The panel comes back where it was (panel/keep.js): open mail, composer text, mailbox view, a send
// that may be out ("Send anyway"), sends still on their way, and
// the home screen when the kept mail or mailbox is gone. Headless Chromium against dev/mock.js,
// whose storage lives in sessionStorage so it outlives a reload. Serve the repo, then:
//   PORT=8773 CHROME=/path/to/chrome-headless-shell node dev/keep-check.mjs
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
// Before each load: note whether an inbox row was ever drawn (the inbox flashing before the kept screen).
await p.addInitScript(() => {
  window.__rows = false
  new MutationObserver(() => {
    if (document.querySelector('.mail[data-k]')) window.__rows = true
  }).observe(document, { childList: true, subtree: true })
})
const kept = () => p.evaluate(() => JSON.parse(sessionStorage.getItem('mock.panel.kept') || 'null'))
const reload = async () => {
  await p.reload()
  await p.waitForSelector('#root > *')
}
const settle = () => p.waitForTimeout(400)

await p.goto(U)
await p.evaluate(() => sessionStorage.clear())
await reload()
await p.waitForSelector('.mail')

// 1. An open mail comes back, without the inbox first.
await p.click('text=Q1 plan')
await p.waitForSelector('h1.subject')
await settle()
await reload()
await p.waitForSelector('h1.subject')
check((await p.textContent('h1.subject')) === 'Q1 plan: numbers for Thursday', 'mail not back: ' + (await p.textContent('h1.subject')))
check(!(await p.evaluate(() => window.__rows)), 'inbox drawn before the kept mail')
await p.waitForSelector('.files')
check((await p.locator('.skeleton').count()) === 0, 'mail body still loading')

// 2. A reply being written comes back with its text; Cancel then goes back to the mail.
await p.click('text=Reply')
await p.waitForSelector('[data-k="c-body"]')
await p.fill('[data-k="c-body"]', 'Two notes on tab 2, see below.')
await reload()
await p.waitForSelector('[data-k="c-body"]')
check((await p.inputValue('[data-k="c-body"]')) === 'Two notes on tab 2, see below.', 'reply text not back')
check((await p.textContent('h1.flat')) === 'Reply', 'not a reply after reload')
check((await p.inputValue('[data-k="c-subject"]')) === 'Re: Q1 plan: numbers for Thursday', 'reply subject not back')
await p.click('text=Cancel')
await p.waitForSelector('h1.subject')
await settle()
check(!(await kept())['mail.compose'], 'discarded reply still kept')

// 3. A new mail: To and text come back; once sent, nothing is kept and the inbox shows.
await p.click('.back')
await p.click('[aria-label="New mail"]')
await p.fill('[data-k="c-to"]', 'ivy@north.test')
await p.fill('[data-k="c-subject"]', 'Lunch on Friday')
await p.fill('[data-k="c-body"]', 'Free at one?')
await reload()
await p.waitForSelector('[data-k="c-body"]')
check((await p.inputValue('[data-k="c-to"]')) === 'ivy@north.test', 'To not back')
check((await p.inputValue('[data-k="c-body"]')) === 'Free at one?', 'new mail text not back')
await p.click('button.primary')
await p.waitForSelector('.mail')
await settle()
const sent = await p.evaluate(() => window.__sent.at(-1))
check(sent?.body === 'Free at one?' && sent?.to === 'ivy@north.test', 'sent mail: ' + JSON.stringify(sent))
check(!(await kept())['mail.compose'], 'sent mail still kept')
await reload()
await settle()
check((await p.locator('[data-k="c-body"]').count()) === 0, 'composer back after send')

// 4. The mailbox view comes back.
await p.click('.switch')
await p.click('.row-item:has-text("example.org")')
await settle()
await reload()
await p.waitForSelector('.switch')
check(((await p.textContent('.switch .label')) ?? '').includes('example.org'), 'view not back: ' + (await p.textContent('.switch .label')))

// 5. A kept mail that is gone: the inbox, no error. (Settled first: a pending write would undo the edit.)
await settle()
await p.evaluate(() => {
  const k = JSON.parse(sessionStorage.getItem('mock.panel.kept'))
  k['mail.where'] = { screen: 'mail', folder: 'inbox', mail: { accountId: 'gmail:sam.rivers@example.com', id: 'gone', subject: 'Old', from: { name: 'Nobody', email: 'nobody@example.test' }, date: 0, fromSent: false } }
  sessionStorage.setItem('mock.panel.kept', JSON.stringify(k))
})
await reload()
await p.waitForSelector('.mail')
check((await p.locator('h1.subject').count()) === 0, 'still on the gone mail')
check((await p.locator('.banner.error').count()) === 0, 'error shown for the gone mail')

// 6. A composer of a mailbox removed since: the text stays, from a mailbox that is there.
await settle()
await p.evaluate(() => {
  const k = JSON.parse(sessionStorage.getItem('mock.panel.kept'))
  k['mail.where'] = { screen: 'compose', folder: 'inbox', mail: null }
  k['mail.compose'] = { accountId: 'gmail:removed@example.test', to: 'leo@studio.test', cc: '', subject: 'Logo', body: 'Kept words', reply: { id: 'x1', all: false, who: 'Leo' }, from: 'inbox' }
  sessionStorage.setItem('mock.panel.kept', JSON.stringify(k))
})
await reload()
await p.waitForSelector('[data-k="c-body"]')
await settle()
check((await p.inputValue('[data-k="c-body"]')) === 'Kept words', 'text of a removed mailbox lost')
check((await p.textContent('h1.flat')) === 'New mail', 'still a reply from a removed mailbox')
check((await p.inputValue('[data-k="c-from"]')) === 'gmail:sam.rivers@example.com', 'From not a mailbox that is there')
check(((await p.textContent('.banner.ok')) ?? '').includes('Mailbox gone: this draft now sends from sam.rivers@example.com'), 'no word on the gone mailbox')
await p.click('text=Cancel')
await settle()

// 7. Closed while the send waits for the worker: back with "Send anyway" and the warning, never a plain Send.
await p.click('[aria-label="New mail"]')
await p.fill('[data-k="c-to"]', 'ivy@north.test')
await p.fill('[data-k="c-body"]', 'Held words')
await settle()
await p.evaluate(() => sessionStorage.setItem('mock.send', 'hold'))
await p.click('button.primary')
await p.waitForSelector('button.primary:has-text("Working")')
// No wait for the debounced write: the mark goes at once.
await p.waitForTimeout(50)
await reload()
await p.waitForSelector('[data-k="c-body"]')
await settle()
check((await p.inputValue('[data-k="c-body"]')) === 'Held words', 'held text not back')
check((await p.textContent('button.primary')) === 'Send anyway', 'plain Send after a send that may be out: ' + (await p.textContent('button.primary')))
check(((await p.textContent('.banner.error')) ?? '').includes('Check Sent before you send it again.'), 'no maybe-sent warning')
await p.evaluate(() => sessionStorage.removeItem('mock.send'))
await p.click('button.primary')
await p.waitForSelector('.mail')
await settle()
check(!(await kept())['mail.compose'], 'sent anyway, still kept')

// 8. An unclear failure: "Send anyway" and the worker's words come back.
await p.click('[aria-label="New mail"]')
await p.fill('[data-k="c-to"]', 'ivy@north.test')
await p.fill('[data-k="c-body"]', 'Unclear words')
await p.evaluate(() => sessionStorage.setItem('mock.send', 'unclear'))
await p.click('button.primary')
await p.waitForSelector('button.primary:has-text("Send anyway")')
await settle()
await reload()
await p.waitForSelector('[data-k="c-body"]')
await settle()
check((await p.textContent('button.primary')) === 'Send anyway', 'maybe-sent not kept')
check(((await p.textContent('.banner.error')) ?? '').includes('The connection broke'), 'worker words not kept: ' + (await p.locator('.banner.error').count()))
await p.evaluate(() => sessionStorage.removeItem('mock.send'))
await p.click('text=Cancel')
await settle()

// 9. A send still on its way when the panel closed: said once; its failure brings the text back.
await p.click('[aria-label="New mail"]')
await p.fill('[data-k="c-to"]', 'ivy@north.test')
await p.fill('[data-k="c-body"]', 'Slow words')
await p.evaluate(() => sessionStorage.setItem('mock.send', 'pending'))
await p.click('button.primary')
await p.waitForSelector('.mail')
await settle()
check((await kept())['mail.sends']?.['send-1']?.body === 'Slow words', 'pending send not kept')
await p.evaluate(() => sessionStorage.removeItem('mock.send'))
await reload()
await p.waitForSelector('.mail')
check(((await p.textContent('.banner.ok')) ?? '').includes('still sending'), 'pending send not reported')
await p.evaluate(() => window.__emit('mail.failed', { accountId: 'gmail:sam.rivers@example.com', id: '', action: 'send', error: 'Refused.', sendId: 'send-1' }))
await p.waitForSelector('[data-k="c-body"]')
await settle()
check((await p.inputValue('[data-k="c-body"]')) === 'Slow words', 'failed pending send not back')
check(!(await kept())['mail.sends'], 'failed send still kept as pending')
await p.click('text=Cancel')
await settle()

// 10. A kept mail whose server does not answer now: the mail stays, with the error.
await p.evaluate(() => {
  const k = JSON.parse(sessionStorage.getItem('mock.panel.kept'))
  k['mail.where'] = { screen: 'mail', folder: 'inbox', mail: { accountId: 'gmail:sam.rivers@example.com', id: 'slow', subject: 'Slow one', from: { name: 'Nobody', email: 'nobody@example.test' }, date: 0, fromSent: false } }
  sessionStorage.setItem('mock.panel.kept', JSON.stringify(k))
})
await reload()
await p.waitForSelector('.banner.error')
check((await p.textContent('h1.subject')) === 'Slow one', 'mail left on a passing error')

// 11. The kept state fails to load once: the panel starts on the inbox, and changes made then (another
// view, a send still on its way) do not wipe the kept sends; once the storage answers both are kept.
const keptComposer = { accountId: 'gmail:sam.rivers@example.com', to: 'leo@studio.test', cc: '', subject: 'Logo', body: 'Words kept through a failed load', reply: null, from: 'inbox' }
const setKept = () =>
  p.evaluate((c) => {
    const k = JSON.parse(sessionStorage.getItem('mock.panel.kept'))
    k['mail.where'] = { screen: 'compose', folder: 'inbox', mail: null }
    k['mail.compose'] = c
    k['mail.view'] = 'all'
    k['mail.sends'] = { old1: { ...c, body: 'Earlier send', at: Date.now(), told: true } }
    sessionStorage.setItem('mock.panel.kept', JSON.stringify(k))
    sessionStorage.setItem('mock.keptFails', '1')
  }, keptComposer)
await p.click('.back').catch(() => {})
await settle()
await setKept()
await reload()
await p.waitForSelector('.mail')
await p.click('.switch')
await p.click('.row-item:has-text("example.org")')
await p.click('[aria-label="New mail"]')
await p.fill('[data-k="c-to"]', 'ivy@north.test')
await p.fill('[data-k="c-body"]', 'Sent while the storage failed')
await p.evaluate(() => sessionStorage.setItem('mock.send', 'pending'))
await p.click('button.primary')
await p.waitForSelector('.mail')
await p.evaluate(() => sessionStorage.removeItem('mock.send'))
await settle()
check((await kept())['mail.sends']?.old1?.body === 'Earlier send', 'a failed load let a change wipe the kept sends')
await p.waitForTimeout(2000)
const late = await kept()
check(late['mail.sends']?.old1?.body === 'Earlier send' && late['mail.sends']?.['send-1']?.body === 'Sent while the storage failed', 'sends after a late load: ' + JSON.stringify(late['mail.sends']))
check(late['mail.view'] !== 'all', 'view changed while the storage failed not kept: ' + late['mail.view'])
// Nothing changed while it failed: the kept composer comes back on screen once the storage answers.
await setKept()
await reload()
await p.waitForSelector('[data-k="c-body"]', { timeout: 4000 }).catch(() => {})
check((await p.locator('[data-k="c-body"]').count()) === 1 && (await p.inputValue('[data-k="c-body"]')) === keptComposer.body, 'kept composer not back after a late load')
// Expired sends leave the storage.
await p.evaluate(() => {
  const k = JSON.parse(sessionStorage.getItem('mock.panel.kept'))
  k['mail.sends'] = { old: { accountId: 'gmail:sam.rivers@example.com', to: 'a@b.test', cc: '', subject: 'Old', body: 'x', reply: null, from: 'inbox', at: 1, told: true } }
  sessionStorage.setItem('mock.panel.kept', JSON.stringify(k))
})
await reload()
await p.waitForTimeout(800)
check(!(await kept())['mail.sends'], 'expired send still kept')

// 12. The storage answers only after ~3.5 s, while the person sends a mail: the kept sends survive,
// and the kept composer does not come back over the open one (it is said to be replaced).
await setKept()
await p.evaluate(() => {
  sessionStorage.removeItem('mock.keptFails')
  sessionStorage.setItem('mock.keptDelay', '3500')
})
await reload()
await p.waitForSelector('.mail')
await p.click('[aria-label="New mail"]')
await p.fill('[data-k="c-to"]', 'ivy@north.test')
await p.fill('[data-k="c-body"]', 'Sent while the storage was slow')
await p.evaluate(() => sessionStorage.setItem('mock.send', 'hold'))
await p.click('button.primary')
await p.waitForSelector('button.primary:has-text("Working")')
await p.waitForTimeout(1500)
const slow = await kept()
check(slow['mail.sends']?.old1?.body === 'Earlier send', 'slow storage: kept sends lost: ' + JSON.stringify(slow['mail.sends']))
check(slow['mail.compose']?.body === 'Sent while the storage was slow' && !!slow['mail.compose']?.sendingAt, 'slow storage: sending composer not kept: ' + JSON.stringify(slow['mail.compose']))
check((await p.locator('[data-k="c-body"]').count()) === 1 && (await p.inputValue('[data-k="c-body"]')) === 'Sent while the storage was slow', 'slow storage: kept composer restored over the open one')
check(((await p.textContent('button.primary')) ?? '').includes('Working'), 'slow storage: send no longer running on screen')
check(((await p.textContent('.banner.ok').catch(() => '')) ?? '').includes('replaced'), 'slow storage: replaced draft not said')
await p.evaluate(() => sessionStorage.removeItem('mock.send'))

check(!errors.length, 'page errors: ' + errors.join(' | '))
console.log(failed ? `FAILED ${failed} of ${checks}` : `ALL OK (${checks} checks)`)
process.exitCode = failed ? 1 : 0
await b.close()
