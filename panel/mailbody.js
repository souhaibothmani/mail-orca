// The body of a mail, made safe to show in the panel. The panel frame can reach the plugin's
// worker (and so every mailbox), so nothing from a mail may run, navigate or cover the panel:
// - HTML is rebuilt from an allowlist: plain HTML text and table elements only, no SVG or MathML,
//   no event handlers, links only to http(s) and mailto, images only as data:image.
// - It sits in a shadow root (its CSS stays inside) on a white sheet, inside a wrapper outside the
//   shadow root that contains fixed and absolute elements, so even `:host { position: fixed
//   !important }` stays in the box.
// - Every click on a link is stopped; the panel opens http(s) in the browser itself.

const HTML_NS = 'http://www.w3.org/1999/xhtml'

/** Elements kept as they are. Anything else is unwrapped (its text stays) or dropped (below). */
const KEEP = new Set(
  (
    'a abbr address b bdi bdo big blockquote br caption center cite code col colgroup dd del dfn div dl dt em ' +
    'font h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp small span strike strong sub sup ' +
    'table tbody td tfoot th thead tr tt u ul wbr'
  ).split(' ')
)

/** Elements dropped with everything inside them. */
const DROP = new Set(
  (
    'script style template noscript noembed noframes iframe frame frameset object embed applet svg math ' +
    'head title meta link base form input button select textarea option map area audio video source track ' +
    'canvas picture portal dialog slot'
  ).split(' ')
)

/** Attributes kept on any kept element; `href` and `src` are checked on their own below. */
const ATTRS = new Set(
  (
    'align valign width height bgcolor color face size border cellpadding cellspacing colspan rowspan ' +
    'dir lang title alt style class start type'
  ).split(' ')
)

/** The scheme a browser would see: it strips control characters and spaces first. */
function scheme(url) {
  const clean = String(url).replace(/[\u0000- \u007f]/g, '')
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(clean)
  return { clean, scheme: m ? m[1].toLowerCase() : '' }
}

/** A link target the panel will open, or null. */
export function safeHref(url) {
  const { clean, scheme: s } = scheme(url)
  return s === 'http' || s === 'https' || s === 'mailto' ? clean : null
}

/** An image the worker can fetch: a public http(s) address, or cid: (inside the mail). */
function remoteImage(url) {
  const { clean, scheme: s } = scheme(url)
  return s === 'http' || s === 'https' || s === 'cid' ? clean : null
}

function safeImage(url) {
  const { clean } = scheme(url)
  return /^data:image\/(png|gif|jpe?g|webp|bmp|avif);/i.test(clean) ? clean : null
}

/** Copies one node of the parsed mail into `doc`, keeping only what the allowlist allows. */
function copy(node, doc) {
  if (node.nodeType === 3) return doc.createTextNode(node.data)
  if (node.nodeType !== 1) return null
  const name = node.localName
  // Only HTML elements: an <a> or <style> inside SVG or MathML is something else.
  if (node.namespaceURI !== HTML_NS || DROP.has(name)) return null
  const kids = () => [...node.childNodes].map((c) => copy(c, doc)).filter(Boolean)
  if (!KEEP.has(name)) {
    const frag = doc.createDocumentFragment()
    frag.append(...kids())
    return frag
  }
  const el = doc.createElement(name)
  for (const attr of node.attributes) {
    const a = attr.name.toLowerCase()
    if (ATTRS.has(a)) el.setAttribute(a, attr.value)
  }
  if (name === 'a') {
    const href = safeHref(node.getAttribute('href') || '')
    if (href) el.setAttribute('href', href)
  }
  if (name === 'img') {
    const raw = node.getAttribute('src') || ''
    const src = safeImage(raw)
    const later = remoteImage(raw)
    if (src) el.setAttribute('src', src)
    // A web or cid: image: the frame has no network, so the worker fetches it (see loadImages).
    else if (later) el.dataset.src = later
    else el.className = 'no-img'
  }
  el.append(...kids())
  return el
}

/** The mail's own CSS, kept for its layout, without anything that loads or reaches out. */
function mailCss(doc) {
  return [...doc.querySelectorAll('style')]
    .filter((s) => s.namespaceURI === HTML_NS)
    .map((s) => s.textContent || '')
    .join('\n')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\s*\(/gi, 'none(')
}

/** The sanitized HTML of a mail and its CSS, ready for a shadow root. */
export function sanitize(html) {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const frag = document.createDocumentFragment()
  for (const n of parsed.body.childNodes) {
    const c = copy(n, document)
    if (c) frag.append(c)
  }
  return { css: mailCss(parsed), content: frag }
}

/** Plain text with its http(s) links clickable. */
function linkified(text) {
  const out = []
  let last = 0
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    out.push(document.createTextNode(text.slice(last, m.index)))
    const a = document.createElement('a')
    a.setAttribute('href', m[0])
    a.textContent = m[0]
    out.push(a)
    last = m.index + m[0].length
  }
  out.push(document.createTextNode(text.slice(last)))
  return out
}

const SHEET =
  ':host{all:initial;display:block}' +
  '.sheet{background:#fff;color:#222;font:14px/1.5 -apple-system,system-ui,sans-serif;padding:16px;overflow-x:auto;word-wrap:break-word}' +
  '.sheet img{max-width:100%;height:auto}.sheet img.no-img{display:none}.sheet a{color:#1a5fd1;cursor:pointer}' +
  '.sheet table{max-width:100%}.sheet pre{white-space:pre-wrap}'

/** Images fetched for one mail, at most. */
const MAX_IMAGES = 80
/** Images start to load this many screens before they come into view (and stay asked above it). */
const NEAR_SCREENS = 2

/**
 * Asks for the mail's web and cid: images, 4 at a time, and shows each one that comes back as a
 * safe data:image URL. An image that does not come is hidden, as before. Only images near the
 * screen are asked for: a long newsletter does not fetch what nobody scrolls to.
 *
 * The mail scrolls inside the panel, not the window, so an IntersectionObserver's rootMargin
 * cannot reach below the panel's edge: an observer on the whole mail says when it is on screen,
 * and while it is, each scroll measures the images still waiting.
 */
function loadImages(box, sheet, loadImage) {
  const all = [...sheet.querySelectorAll('img[data-src]')]
  for (const img of all.slice(MAX_IMAGES)) img.className = 'no-img'
  const waiting = new Set(all.slice(0, MAX_IMAGES))
  const queue = []
  let running = 0
  let frame = 0
  const pump = () => {
    while (running < 4 && queue.length) {
      const img = queue.shift()
      running++
      loadImage(img.dataset.src)
        .catch(() => null)
        .then((data) => {
          const ok = data && safeImage(data)
          if (ok) img.setAttribute('src', ok)
          else img.className = 'no-img'
          delete img.dataset.src
          running--
          pump()
          // A picture that came moves the ones below it: measure again.
          check()
        })
    }
  }
  /** Moves the waiting images near the screen to the queue, in the order of the mail. */
  const check = () => {
    if (!waiting.size || !box.isConnected) return
    const h = window.innerHeight || 800
    for (const img of waiting) {
      const r = img.getBoundingClientRect()
      if (r.top > h * (1 + NEAR_SCREENS) || r.bottom < -h * NEAR_SCREENS) continue
      waiting.delete(img)
      queue.push(img)
    }
    pump()
    if (!waiting.size) stop()
  }
  const onScroll = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      check()
    })
  }
  const listen = (on) => {
    const how = on ? 'addEventListener' : 'removeEventListener'
    document[how]('scroll', onScroll, { capture: true, passive: true })
    window[how]('resize', onScroll)
  }
  // Shown or not: scrolls are listened to only while the mail is on screen.
  const seen = new IntersectionObserver((entries) => {
    const on = entries[entries.length - 1].isIntersecting
    listen(on)
    if (on) check()
  })
  const stop = () => {
    seen.disconnect()
    listen(false)
  }
  if (waiting.size) seen.observe(box)
}

/**
 * The element that shows a mail. `onLink(url)` gets every clicked link that passed the checks
 * (http, https, mailto); every click on a link is stopped, whatever it points to. `loadImage(src)`,
 * when given, answers a data:image URL for a web or cid: image (or null).
 * @param {{ html: string | null, text: string | null }} mail
 * @param {(url: string) => void} onLink
 * @param {(src: string) => Promise<string | null>} [loadImage]
 */
export function mailBody(mail, onLink, loadImage) {
  const onClick = (e) => {
    const link = e.composedPath().find((n) => n && n.nodeType === 1 && (n.localName === 'a' || n.localName === 'area'))
    if (!link) return
    e.preventDefault()
    e.stopPropagation()
    const href = safeHref(link.getAttribute('href') || '')
    if (href) onLink(href)
  }
  const box = document.createElement('div')
  box.addEventListener('click', onClick, true)
  if (!mail.html) {
    box.className = 'mail-text'
    box.append(...linkified(mail.text || ''))
    return box
  }
  // The wrapper (`box`) is outside the shadow root: the mail's CSS cannot reach its containment.
  box.className = 'mail-html'
  const host = document.createElement('div')
  host.className = 'mail-host'
  // Open, so a click's path still shows the link inside; nothing in the mail can run to use it.
  const root = host.attachShadow({ mode: 'open' })
  const { css, content } = sanitize(mail.html)
  const base = document.createElement('style')
  base.textContent = SHEET
  const own = document.createElement('style')
  own.textContent = css
  const sheet = document.createElement('div')
  sheet.className = 'sheet'
  sheet.append(content)
  root.append(base, own, sheet)
  if (loadImage) loadImages(box, sheet, loadImage)
  else for (const img of sheet.querySelectorAll('img[data-src]')) img.className = 'no-img'
  root.addEventListener('click', onClick, true)
  box.append(host)
  return box
}
