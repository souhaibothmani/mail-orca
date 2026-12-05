// Attachments of a mail in headless Chromium against dev/mock.js: a picture shows and opens big,
// a file saves, each file is asked once. Serve the repo on 127.0.0.1:8768, then:
//   CHROME=/path/to/chrome-headless-shell node dev/attachments-check.mjs out/
// Needs playwright-core next to it (npm i playwright-core); not a repo dependency.
import { chromium } from 'playwright-core'
const out = process.argv[2]
const b = await chromium.launch({ executablePath: process.env.CHROME })
const p = await b.newPage({ viewport: { width: 380, height: 760 }, deviceScaleFactor: 2 })
const errors = []
const fail = (m) => { console.log('FAIL', m); process.exitCode = 1 }
p.on('pageerror', (e) => errors.push(String(e)))
const U = 'http://127.0.0.1:8768/dev/harness.html'
await p.goto(U); await p.evaluate(() => sessionStorage.clear()); await p.goto(U)
await p.click('text=Q1 plan')
await p.waitForSelector('.tile-open img')
const w = await p.locator('.tile-open img').evaluate((i) => new Promise((r) => (i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth)))))
if (w !== 160) fail('attached picture not drawn: ' + w)
if (!((await p.textContent('.file-card')) ?? '').includes('XLSX')) fail('no card for the xlsx')
await p.locator('.files').scrollIntoViewIfNeeded()
await p.waitForTimeout(200); await p.screenshot({ path: out + '/a-attachments.png' })
await p.click('[aria-label="Open whiteboard.png"]')
await p.waitForSelector('.lightbox img')
await p.waitForTimeout(200); await p.screenshot({ path: out + '/b-big.png' })
await p.keyboard.press('Escape')
await p.waitForSelector('.lightbox', { state: 'detached' })
await p.click('.file-card')
await p.waitForFunction(() => window.__saved)
const saved = await p.evaluate(() => window.__saved)
if (saved.name !== 'q1-plan.xlsx' || saved.size !== 5) fail('save: ' + JSON.stringify(saved))
// The big picture shows; one ask per file, not one per redraw.
const asks = await p.evaluate(() => window.__fileAsks)
if (asks !== 2) fail('file asks: ' + asks)
if (errors.length) fail('errors ' + errors.join(' | '))
console.log(process.exitCode ? 'FAILED' : 'ALL OK')
await b.close()
