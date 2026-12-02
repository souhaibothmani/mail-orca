// Attacks panel/mailbody.js in headless Chromium under the panel's CSP: nothing from a mail may
// run, and nothing may leave its box. Run with the repo served on 127.0.0.1:8790 (see README):
//   CHROME=/path/to/chrome-headless-shell node dev/xss-check.mjs
// Needs playwright-core next to it (npm i playwright-core); not a repo dependency.
import { chromium } from 'playwright-core'
const url = `http://127.0.0.1:${process.env.PORT || 8790}/dev/xss.html`
const b = await chromium.launch({ executablePath: process.env.CHROME })
const p = await b.newPage({ viewport: { width: 400, height: 600 } })
await p.goto(url)
await p.waitForFunction(() => window.ready)
let failed = 0
const fail = (m) => { console.log('FAIL', m); failed++ }
const big = 'style="display:block;width:300px;height:300px"'
const attacks = {
  svgTab: `<svg width="300" height="300"><a href="java&#9;script:window.__pwned=1"><rect width="300" height="300" fill="red"/></a></svg>`,
  svgAnimate: `<svg width="300" height="300"><a><set attributeName="href" to="javascript:window.__pwned=2"/><rect width="300" height="300" fill="red"/></a></svg>`,
  area: `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" usemap="#m" width="300" height="300"><map name="m"><area shape="rect" coords="0,0,300,300" href="java&#10;script:window.__pwned=3"></map>`,
  htmlTab: `<a href="java&#9;script:window.__pwned=4" ${big}>x</a>`,
  entity: `<a href="&#106;avascript:window.__pwned=5" ${big}>x</a>`,
  onclick: `<div onclick="window.__pwned=6" ${big}>x</div>`,
  script: `<script>window.__pwned=7</script><img src=x onerror="window.__pwned=7">`,
  mathml: `<math><a href="javascript:window.__pwned=8"><mtext ${big}>x</mtext></a></math>`,
  form: `<form action="javascript:window.__pwned=9"><button ${big}>x</button></form>`,
  iframe: `<iframe srcdoc="<script>parent.__pwned=10</script>"></iframe>`,
  dataHtml: `<a href="data:text/html,<script>alert(1)</script>" ${big}>x</a>`,
  noscriptTrick: `<noscript><p title="</noscript><img src=x onerror=window.__pwned=12>"></noscript>`,
  template: `<template><img src=x onerror="window.__pwned=13"></template>`,
  imgLoaderHtml: `<img src="https://x.test/evil-html.png" ${big}>`,
  imgLoaderSvg: `<img src="https://x.test/evil-svg.png" ${big}>`,
  imgLoaderJs: `<img src="cid:evil-js" ${big}>`,
  imgJsSrc: `<img src="java&#9;script:window.__pwned=14" ${big}>`
}
for (const [name, html] of Object.entries(attacks)) {
  await p.evaluate(() => { window.__pwned = 0; window.opened = [] })
  const kept = await p.evaluate((x) => window.show(x), html)
  await p.waitForTimeout(100)
  await p.mouse.click(150, 260)
  await p.waitForTimeout(150)
  const pwned = await p.evaluate(() => window.__pwned)
  if (pwned) fail(`${name}: ran code (${pwned})`)
  // What is left in the sheet: no dangerous element, no handler, no link outside http(s)/mailto.
  const bad = await p.evaluate(() => {
    const sheet = document.querySelector('.mail-host').shadowRoot.querySelector('.sheet')
    const out = []
    for (const el of sheet.querySelectorAll('*')) {
      if (/^(script|svg|math|form|iframe|object|embed|area|map|template|noscript|style|set|animate)$/i.test(el.localName)) out.push(el.localName)
      for (const a of el.attributes) {
        if (/^on/i.test(a.name)) out.push(`${el.localName}[${a.name}]`)
        if (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && !/^(https?:|mailto:|data:image\/)/i.test(a.value)) out.push(`${el.localName}[${a.name}=${a.value}]`)
      }
    }
    return out
  })
  if (bad.length) fail(`${name}: kept ${bad.join(', ')} in ${kept}`)
  if (p.url() !== url) { fail(`${name}: navigated to ${p.url()}`); await p.goto(url); await p.waitForFunction(() => window.ready) }
}
// A good web image comes back as a data:image and is shown.
await p.evaluate(() => window.show('<img src="https://x.test/logo.png" width="10" height="10">'))
await p.waitForTimeout(100)
const shown = await p.evaluate(() => document.querySelector('.mail-host').shadowRoot.querySelector('img')?.getAttribute('src') || '')
if (!shown.startsWith('data:image/png')) fail(`good image: src is ${shown}`)
// CSS: the mail cannot cover the panel, even with !important on :host.
await p.evaluate(() => window.show('<style>:host{position:fixed!important;inset:0!important;transform:none!important;contain:none!important;z-index:99999!important;width:auto!important;height:auto!important} .x{position:fixed;inset:0;background:red}</style><p class="x">FAKE</p>'))
const box = await p.evaluate(() => JSON.stringify(document.querySelector('.mail-html').getBoundingClientRect()))
const hit = await p.evaluate(() => document.elementFromPoint(5, 5)?.tagName)
if (hit !== 'HTML' && hit !== 'BODY') fail(`css: the top-left corner shows ${hit}; box ${box}`)
// A safe link still works, and goes to the panel, not the frame.
await p.evaluate(() => window.show('<a href="https://example.com/x" style="display:block;width:300px;height:300px">ok</a>'))
await p.mouse.click(150, 260)
const opened = await p.evaluate(() => window.opened)
if (opened[0] !== 'https://example.com/x' || p.url() !== url) fail(`safe link: opened ${JSON.stringify(opened)}, page ${p.url()}`)
console.log(failed ? `${failed} failed` : `all ${Object.keys(attacks).length + 3} checks passed`)
await b.close()
process.exitCode = failed ? 1 : 0
