// "Copy mail" in headless Chromium against dev/mock.js: the row button and the open mail's button
// ask mail.copy (with Orca's 120 s wait), turn while it works, do not open the mail, and tell
// the result. Serve the repo, then:
//   PORT=8773 CHROME=/path/to/chrome-headless-shell node dev/copy-check.mjs
// Needs playwright-core next to it (npm i playwright-core); not a repo dependency.
import { chromium } from 'playwright-core'
const U = `http://127.0.0.1:${process.env.PORT || 8790}/dev/harness.html`
const b = await chromium.launch({ executablePath: process.env.CHROME })
const p = await b.newPage({ viewport: { width: 380, height: 760 } })
const errors = []
let failed = 0
const check = (ok, m) => {
  if (!ok) {
    failed++
    console.log('FAIL', m)
  }
}
p.on('pageerror', (e) => errors.push(String(e)))
await p.goto(U)
await p.evaluate(() => sessionStorage.clear())
await p.goto(U)
const row = p.locator('.mail', { hasText: 'Q1 plan' }).first()
await row.waitFor()

// The row button: shown on hover, asks mail.copy for that mail, the mail stays closed.
await row.hover()
const btn = row.locator('[aria-label="Copy mail"]')
check(await btn.isVisible(), 'row copy button hidden on hover')
await btn.click()
await p.waitForSelector('.mail .acts.busy [aria-label="Copying…"]')
await p.waitForSelector('.banner.ok:has-text("Copied with 2 files")')
const asks = await p.evaluate(() => window.__copies)
check(asks.length === 1 && asks[0].id === 'g1' && asks[0].timeoutMs === 120000, 'row ask: ' + JSON.stringify(asks))
check((await p.locator('h1.subject').count()) === 0, 'the row button opened the mail')

// Keyboard: Tab from the row reaches its Copy button; Enter copies.
await p.evaluate(() => sessionStorage.setItem('mock.copy', 'textOnly'))
const other = p.locator('.mail', { hasText: 'Build #412' }).first()
await other.focus()
await p.keyboard.press('Tab')
const focused = await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))
check(focused === 'Copy mail', 'Tab from a row lands on: ' + focused)
await p.keyboard.press('Enter')
await p.waitForSelector('.banner.ok:has-text("Copied (text only: files are copied on macOS)")')
check((await p.evaluate(() => window.__copies.at(-1).id)) === 'g2', 'keyboard copy of the wrong mail')
const after = await p.evaluate(() => document.activeElement?.getAttribute('aria-label'))
check(after === 'Copy mail', 'focus after the copy is on: ' + after)
check((await p.locator('h1.subject').count()) === 0, 'Enter on the copy button opened the mail')

// Sent rows have the button too.
await p.evaluate(() => sessionStorage.removeItem('mock.copy'))
await p.click('[aria-label="Sent mail"]')
const sentRow = p.locator('.mail', { hasText: 'Invoice 2041' }).first()
await sentRow.waitFor()
await sentRow.hover()
await sentRow.locator('[aria-label="Copy mail"]').click()
await p.waitForFunction(() => window.__copies.at(-1).id === 's2')
await p.waitForSelector('.banner.ok .msg:text-is("Copied")')
check((await sentRow.locator('[aria-label="Archive"]').count()) === 0, 'a Sent row shows Archive')
await p.click('[aria-label="Back to the Inbox"]')

// The open mail's toolbar button; a failure shows the reason.
await p.goto(U)
await p.locator('.mail', { hasText: 'Q1 plan' }).first().click()
await p.waitForSelector('h1.subject')
const n = await p.evaluate(() => window.__copies?.length ?? 0)
await p.click('.actions-bar [aria-label="Copy mail"]')
await p.waitForSelector('.banner.ok:has-text("Copied with 2 files")')
check((await p.evaluate(() => window.__copies.length)) === n + 1, 'toolbar did not ask')
await p.evaluate(() => sessionStorage.setItem('mock.copy', 'fail'))
await p.click('.actions-bar [aria-label="Copy mail"]')
await p.waitForSelector('.banner:has-text("Copy failed: No clipboard here.")')
check((await p.locator('h1.subject').count()) === 1, 'the open mail closed')

if (errors.length) check(false, 'errors ' + errors.join(' | '))
console.log(failed ? `FAILED (${failed})` : 'ALL OK')
process.exitCode = failed ? 1 : 0
await b.close()
