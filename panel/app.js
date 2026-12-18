// The mail panel: plain DOM in Orca's sandboxed frame. It talks only to the plugin's own worker
// (`orca.plugin.request` / `orca.plugin.on`), which is the part that calls Gmail and Outlook.
// Screens: Inbox (all mailboxes, or one) -> Mail -> Compose; Mailboxes for setup and sign-in.
import { flushKept, keep, kept, keptLoaded, loadKept, onKeptLate } from './keep.js'
import { installAccents } from './accent.js'
import { openLink } from './links.js'
import { mailBody } from './mailbody.js'
import { APPLE_STEPS, APPLE_STEPS_ANY, KINDS, ZOHO_REGIONS, claudePrompt, steps, zohoConsole } from './setup.js'
import {
  ALL,
  matchesQuery,
  searchResults,
  PALETTE,
  SUGGEST_FROM,
  emailsIn,
  pickInto,
  tokenAt,
  colorOf,
  dateLabel,
  fullDate,
  mailsOf,
  providerName,
  senderName,
  sizeLabel,
  unreadOf,
  validView,
  markToRead,
  openedToRead,
  toReadBack,
  toReadKey,
  toReadOf,
  toReadMerged,
  unmarkToRead
} from './logic.js'

const orca = window.orca
const VIEW_KEY = 'mail.view'

// ---------- icons (lucide paths, drawn inline: the frame has no network) ----------

const ICONS = {
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  sent: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  refresh:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  replyAll: '<polyline points="7 17 2 12 7 7"/><polyline points="12 17 7 12 12 7"/><path d="M22 18v-2a4 4 0 0 0-4-4H7"/>',
  unread: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  read: '<path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  image:
    '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  copyText: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12v-1h6v1"/><path d="M11 17h2"/><path d="M12 11v6"/>',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  bellOff:
    '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742"/><path d="m2 2 20 20"/><path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05"/>'
}

function icon(name, cls) {
  const span = document.createElement('span')
  span.innerHTML = `<svg viewBox="0 0 24 24"${cls ? ` class="${cls}"` : ''}>${ICONS[name]}</svg>`
  return span.firstChild
}

// ---------- tiny DOM helper ----------

/**
 * h('div', { class, key, keep, onclick, ...attrs }, ...children). `key` lets render() keep focus;
 * `keep` (with a key) keeps the very same element across renders on the same screen, so a text
 * field keeps its cursor, scroll and undo history while the page redraws.
 */
function h(tag, props, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'key') el.dataset.k = v
    else if (k === 'keep') el.dataset.keep = ''
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value') el.value = v
    else if (k === 'disabled') el.disabled = true
    else if (k === 'style') el.style.cssText = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue
    el.append(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return el
}

// ---------- state ----------

const S = {
  /** AccountsState from the worker; null until it answers. */
  state: null,
  data: null,
  /** Set from what was kept (restoreKept) before the first screen. */
  view: ALL,
  /** 'inbox' | 'mail' | 'compose' | 'accounts' */
  screen: 'inbox',
  /** The open mail (MailFull) and its body element, built once per mail. */
  mail: null,
  mailLoading: false,
  bodyEl: null,
  /** The composer: { accountId, to, cc, subject, body, reply: {id, all} | null, from: screen } */
  compose: null,
  pending: 0,
  error: null,
  notice: null,
  menu: null,
  /** A sign-in on its way: { flowId, provider, url, paste } */
  flow: null,
  removeArmed: null,
  /** The login app form: null when closed; `id` when it edits one. */
  appForm: null,
  appRemoveArmed: null,
  /** Apple Mail's accounts, once asked: null = not asked; { loading } while asking. */
  apple: null,
  /** "Add a mailbox": the kind picked (gmail, outlook, zoho, applemail), and for Outlook the route (apple, app). */
  addKind: null,
  addRoute: 'apple',
  /** Its login app form (apart from `appForm`, the Edit of an existing app). */
  guideForm: null,
  /** Which of its <details> are open: a render rebuilds them. */
  guideOpen: { prompt: false, hand: false },
  /** The search over the mailboxes: { q, remote, loading, failed } while open, else null. */
  search: null,
  /** Composers whose send is still on its way, by sendId: one comes back if its send fails. */
  sends: {},
  /** Composers that came back while another one was open: they open when it closes. */
  returned: [],
  /** The mailbox whose colour palette is open. */
  colorMenu: null,
  /** Suggestions under To or Cc: { key, items, index } */
  suggest: null,
  loadingMore: false,
  /** Which folder the list shows: 'inbox', or 'sent' (the paper plane on top). */
  folder: 'inbox',
  /** The open mail came from the Sent list. */
  mailFromSent: false,
  /** The Sent folders as last read ({ boxes, loadedAt }), and whether a read is on its way. */
  sent: null,
  sentLoading: false,
  /** "To read": mails put aside to read later (logic.js toReadEntry), newest mark first. */
  toRead: [],
  /** The To read section is folded. */
  toReadFolded: false
}

// ---------- what is kept when Orca closes the panel (keep.js) ----------

/** Where the person was: { screen, folder, mail: { accountId, id, subject, from, date, fromSent } | null } */
const WHERE_KEY = 'mail.where'
/**
 * The open composer, its text only (attachments never): { accountId, to, cc, subject, body,
 * reply: { id, all, who } | null, from, maybeSent, error, sendingAt, draft }. It goes when the
 * composer closes: sent, saved, discarded. `sendingAt` while its send waits for the worker's answer.
 */
const COMPOSE_KEY = 'mail.compose'
/** Sends still on their way after the worker answered (S.sends), text only: { [sendId]: { ...compose, draft, at, told } } */
const SENDS_KEY = 'mail.sends'
/** The To read list and whether its section is folded: { items, folded }. */
const TOREAD_KEY = 'mail.toread'
/** A kept send older than this is not waited for any more. */
const SEND_KEPT_MS = 10 * 60_000
const TEXT_MAX = 20_000
const text = (v, max = TEXT_MAX) => (typeof v === 'string' ? v.slice(0, max) : '')
/** The warning a composer gets when it may have gone out (the worker's own words when it said them). */
const maybeText = (draft, ...errors) => {
  const said = errors.find((e) => /^Maybe (sent|saved)/.test(e || ''))
  return said
    ? text(said, 1000)
    : draft
      ? 'Maybe saved: the panel closed while it was saving. Check Drafts before you save it again.'
      : 'Maybe sent: the panel closed while it was sending. Check Sent before you send it again.'
}

function whereNow() {
  const m = S.mail
  const mail =
    m && (S.screen === 'mail' || (S.screen === 'compose' && S.compose?.from === 'mail'))
      ? {
          accountId: m.accountId,
          id: m.id,
          subject: text(m.subject, 500),
          from: { name: text(m.from?.name, 200), email: text(m.from?.email, 200) },
          date: m.date || 0,
          fromSent: S.mailFromSent
        }
      : null
  return { screen: S.screen, folder: S.folder, mail }
}

/** A composer's text as kept (attachments never). */
function composeText(c) {
  const reply = c.reply ? { id: c.reply.id, all: !!c.reply.all, who: text(c.reply.who, 200) } : null
  const from = c.from === 'mail' ? 'mail' : 'inbox'
  return { accountId: c.accountId, to: text(c.to), cc: text(c.cc), subject: text(c.subject), body: text(c.body), reply, from }
}

function composeNow() {
  const c = S.compose
  if (!c) return undefined
  const kept = composeText(c)
  // Its send may go out while the panel is closed: back, it must not offer a plain Send.
  if (c.maybeSent) Object.assign(kept, { maybeSent: true, error: maybeText(!!c.sendingDraft, S.error, c.error) })
  if (c.sending && c.sendingAt) Object.assign(kept, { sendingAt: c.sendingAt, draft: !!c.sendingDraft })
  return kept
}

function sendsNow() {
  const entries = Object.entries(S.sends).map(([id, c]) => [
    id,
    { ...composeText(c), maybeSent: !!c.maybeSent, draft: !!c.draft, at: c.at || 0, told: !!c.told }
  ])
  return entries.length ? Object.fromEntries(entries) : undefined
}

function toReadNow() {
  return S.toRead.length || S.toReadFolded ? { items: S.toRead, folded: S.toReadFolded } : undefined
}

/** What was last handed to keep(), per part: an unchanged part is not written again. */
let keptJson = {}
/** No write before the kept state is read back: it would overwrite it. */
let restored = false

function keepNow() {
  if (!restored) return
  for (const [part, value] of [
    [WHERE_KEY, whereNow()],
    [COMPOSE_KEY, composeNow()],
    [SENDS_KEY, sendsNow()],
    [TOREAD_KEY, toReadNow()]
  ]) {
    const json = JSON.stringify(value) ?? ''
    if (keptJson[part] === json) continue
    keptJson[part] = json
    keepPart(part, value)
  }
}

/** The stored parts are in and merged with what changed meanwhile: keepPart writes through. Set
 *  right after loadKept() when they came in by then, else in mergeLate(), never before. */
let merged = false
/** Parts changed before that, with their value: written only by mergeLate(), or they would write
 *  over the stored ones (a composer or the list of sends lost). */
const held = new Map()
function keepPart(part, value) {
  if (merged) keep(part, value)
  else held.set(part, value)
}

/** Sends whose answer (mail.sent / mail.failed) came to this frame: a late kept copy does not bring them back. */
const finishedSends = new Set()

/** The kept sends still worth waiting for, as S.sends entries. */
function keptSends() {
  const out = {}
  const sends = kept(SENDS_KEY)
  if (sends && typeof sends === 'object')
    for (const [id, s] of Object.entries(sends))
      if (s && typeof s.accountId === 'string' && !finishedSends.has(id) && Date.now() - (s.at || 0) < SEND_KEPT_MS)
        out[id] = { ...composeBack(s, false), maybeSent: !!s.maybeSent, draft: !!s.draft, at: s.at, told: !!s.told }
  return out
}

/** The screen as it was when the panel closed; settleRestored checks it once the mailboxes are known. */
let restoredMail = null
let restoredCompose = null
/** settleRestored ran for the last restoreKept: once per restore. */
let settled = false
/** start() is past loadState: a late restore settles at once. */
let started = false
function restoreKept() {
  settled = false
  restoredMail = null
  restoredCompose = null
  const view = kept(VIEW_KEY)
  if (typeof view === 'string' && view) S.view = view
  // After loadState (a late restore): a kept mailbox that is gone is not the view.
  if (S.state) S.view = validView(S.view, accounts())
  const tr = kept(TOREAD_KEY)
  S.toRead = toReadBack(tr?.items)
  S.toReadFolded = !!tr?.folded
  const w = kept(WHERE_KEY) ?? {}
  const c = kept(COMPOSE_KEY)
  const m = w.mail && typeof w.mail.accountId === 'string' && typeof w.mail.id === 'string' ? w.mail : null
  if (w.folder === 'sent') S.folder = 'sent'
  if (w.screen === 'accounts') S.screen = 'accounts'
  else if (w.screen === 'compose' && c && typeof c.accountId === 'string') {
    S.compose = composeBack(c, !!m)
    // Closed while its send waited for an answer, or after an unclear one: it may be out.
    if (c.sendingAt || c.maybeSent) Object.assign(S.compose, { maybeSent: true, error: c.sendingAt ? maybeText(!!c.draft) : maybeText(false, c.error) })
    restoredCompose = S.compose
    S.screen = 'compose'
  } else if (w.screen === 'mail' && m) S.screen = 'mail'
  // Sends still on their way: their mail.failed brings the composer back, if it comes to this frame.
  const sends = keptSends()
  Object.assign(S.sends, sends)
  // The mail itself comes from the worker; meanwhile its subject and sender, as on its row.
  if (m && (S.screen === 'mail' || S.compose?.from === 'mail')) {
    S.mail = {
      accountId: m.accountId,
      id: m.id,
      threadId: m.id,
      from: { name: text(m.from?.name), email: text(m.from?.email) },
      subject: text(m.subject),
      snippet: '',
      date: typeof m.date === 'number' ? m.date : 0,
      unread: false,
      attachments: false,
      to: [],
      cc: [],
      replyTo: [],
      html: null,
      text: null,
      files: []
    }
    S.mailFromSent = !!m.fromSent
    S.mailLoading = true
    restoredMail = S.mail
  }
  keptJson = {
    [WHERE_KEY]: JSON.stringify(whereNow()),
    [COMPOSE_KEY]: JSON.stringify(composeNow()) ?? '',
    [SENDS_KEY]: JSON.stringify(sendsNow()) ?? '',
    [TOREAD_KEY]: JSON.stringify(tr) ?? ''
  }
  restored = true
  // Marks of mailboxes removed meanwhile go (written by the next render).
  if (S.state) pruneToRead()
  // Expired sends leave the storage too.
  const read = kept(SENDS_KEY)
  if (read && typeof read === 'object' && Object.keys(read).some((id) => !sends[id])) keepPart(SENDS_KEY, sendsNow())
}

/**
 * The stored parts came in after the first screen was drawn without them (keep.js onKeptLate: once,
 * in the task they come in, so no click or key comes between). Nothing done meanwhile: the kept
 * screen comes back as at a normal start. Else what is on screen wins (the stored view stays unless
 * it was changed here), the kept sends are added and said, and a kept composer that is not shown is
 * said too: it is replaced.
 */
function mergeLate() {
  // Before the first restoreKept (the parts came in during start): that one reads them, as usual.
  if (!restored) return
  const view = held.get(VIEW_KEY)
  const moved =
    held.has(WHERE_KEY) || held.has(COMPOSE_KEY) || held.has(SENDS_KEY) || held.has(TOREAD_KEY) || S.screen !== 'inbox' || !!S.compose || !!S.mail || Object.keys(S.sends).length > 0
  if (!moved) {
    merged = true
    restoreKept()
    // Archived before the stored marks came in (nothing else changed): its mark stays away.
    if (toReadDropped.size) setToRead(S.toRead.filter((e) => !toReadDropped.has(toReadKey(e))))
    // A view chosen here wins over the stored one.
    if (view !== undefined) {
      S.view = view
      keep(VIEW_KEY, view)
    }
    held.clear()
    render()
    // At once only when start() is past loadState; else start() runs it, once.
    if (started) void settleRestored()
    return
  }
  if (view === undefined) {
    const stored = kept(VIEW_KEY)
    if (typeof stored === 'string' && stored) S.view = stored
    if (S.state) S.view = validView(S.view, accounts())
  }
  // The stored marks join the ones made here; a mark taken away here stays away.
  S.toRead = toReadMerged(S.toRead, kept(TOREAD_KEY)?.items, toReadDropped)
  if (!foldedHere) S.toReadFolded = !!kept(TOREAD_KEY)?.folded
  if (S.state) pruneToRead()
  const said = []
  const sends = keptSends()
  for (const id of Object.keys(sends)) if (S.sends[id]) delete sends[id]
  Object.assign(S.sends, sends)
  const waiting = tellWaiting(Object.values(sends))
  if (waiting) said.push(waiting)
  const c = kept(COMPOSE_KEY)
  const now = composeNow()
  if (c && typeof c.accountId === 'string' && JSON.stringify(c) !== JSON.stringify(now))
    said.push(
      c.sendingAt || c.maybeSent
        ? c.draft
          ? 'A draft may have been saved before: check Drafts'
          : 'A mail may have been sent before: check Sent'
        : 'A draft kept from before could not be read in time: it was replaced'
    )
  merged = true
  // What is on screen now, all of it: a stored part left as it was would not match the screen.
  held.set(WHERE_KEY, whereNow())
  held.set(COMPOSE_KEY, now)
  held.set(SENDS_KEY, sendsNow())
  held.set(TOREAD_KEY, toReadNow())
  for (const [part, value] of held) {
    if (part !== VIEW_KEY) keptJson[part] = JSON.stringify(value) ?? ''
    keep(part, value)
  }
  held.clear()
  if (said.length) notify(said.join('. '))
  else render()
}
onKeptLate(mergeLate)

/** Sends kept by a closed panel and not said yet: said once (the worker's answer went to that panel). */
function tellWaiting(sends) {
  const waiting = sends.filter((s) => !s.told)
  if (!waiting.length) return null
  for (const s of waiting) s.told = true
  return waiting.every((s) => s.draft)
    ? 'A draft was still saving when the panel closed: check Drafts'
    : 'A mail was still sending when the panel closed: check Sent'
}

/** A kept composer's text as a composer; a reply goes back to its mail only when that is kept too. */
function composeBack(c, withMail) {
  const reply = c.reply && typeof c.reply.id === 'string' ? { id: c.reply.id, all: !!c.reply.all, who: text(c.reply.who) } : null
  const from = c.from === 'mail' && withMail ? 'mail' : 'inbox'
  return { accountId: c.accountId, to: text(c.to), cc: text(c.cc), subject: text(c.subject), body: text(c.body), reply, from, sending: false }
}

/**
 * The kept mail opens for real; one gone (or its mailbox gone) leaves the home screen, no error.
 * Runs after loadState and the start of load: an error set here stays (their runs clear it).
 */
async function settleRestored() {
  if (settled) return
  settled = true
  const c = restoredCompose
  // Its mailbox removed: the text stays, as a new mail from another mailbox (none left: home).
  if (c && S.compose === c && S.state && !accountOf(c.accountId)) {
    if (accounts().length) {
      Object.assign(c, { accountId: accounts()[0].id, reply: null, from: 'inbox' })
      notify(`Mailbox gone: this draft now sends from ${accounts()[0].email}`)
    } else {
      S.compose = null
      S.screen = 'inbox'
    }
    render()
  }
  // Its warning after loadState's, not instead of it.
  if (c && S.compose === c && c.error) S.error = S.error ? `${S.error} ${c.error}` : c.error
  // Sends the closed panel was still waiting for: said once.
  const waiting = tellWaiting(Object.values(S.sends))
  if (waiting) notify(waiting)
  const m = restoredMail
  if (!m || S.mail !== m) return
  const gone = S.state && !accountOf(m.accountId)
  const before = S.error
  const answer = gone ? undefined : await run(() => openRequest({ accountId: m.accountId, id: m.id, unread: false }), true)
  if (S.mail !== m) return
  S.mailLoading = false
  if (answer) {
    S.mail = S.mailFromSent ? { ...answer.mail, unread: false } : answer.mail
    S.bodyEl = buildBody(answer.mail)
    keepBody(answer.mail, S.bodyEl)
  } else if (gone || lastCode === 'conflict') {
    // Gone: the home screen, without the mail's own error (an earlier one stays).
    S.error = before
    S.mail = null
    if (S.compose?.from === 'mail') S.compose.from = 'inbox'
    if (S.screen === 'mail') S.screen = 'inbox'
  }
  // Any other failure: the mail stays with its error, as openMail does.
  render()
}

const accounts = () => S.state?.accounts ?? []
const accountOf = (id) => accounts().find((a) => a.id === id)
const busy = () => S.pending > 0

function setView(view) {
  S.view = view
  S.menu = null
  // The same words, now in the mailbox (or all) just chosen; the old mailbox's finds go.
  if (S.search) {
    S.search.remote = []
    S.search.failed = []
    setTimeout(() => searchFor(S.search?.q ?? ''), 0)
  }
  keepPart(VIEW_KEY, view)
  render()
}

function go(screen) {
  S.screen = screen
  S.menu = null
  render()
}

let noticeTimer
function notify(text) {
  S.notice = text
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    S.notice = null
    render()
  }, 3000)
  render()
}

// ---------- worker calls ----------

let lastCode
async function run(work, quiet = false) {
  S.pending += 1
  if (!quiet) S.error = null
  lastCode = undefined
  render()
  try {
    return await work()
  } catch (e) {
    lastCode = e && e.code
    if (!quiet || !S.error) S.error = (e && e.message) || String(e)
    return undefined
  } finally {
    S.pending -= 1
    render()
  }
}

/**
 * Orca checks a request's input as JSON and refuses a field set to undefined ("input: Invalid
 * input"): such fields leave before it goes, as JSON.stringify would drop them.
 */
const jsonInput = (input) => (input === undefined ? undefined : JSON.parse(JSON.stringify(input)))
const request = (name, input) => orca.plugin.request(name, jsonInput(input))

async function loadState() {
  const answer = await run(() => request('accounts.list'))
  if (!answer) return
  S.state = answer
  S.view = validView(S.view, answer.accounts)
  pruneToRead()
  render()
}

/**
 * `whole`: the worker's copy even when its loadedAt is the same as ours (it changed without a
 * reload: a mailbox removed, an undo after a failure). Else the worker answers "unchanged".
 */
async function load(fresh = false, quiet = false, whole = false) {
  const answer = await run(() => request('inbox.load', whole ? { fresh } : { fresh, since: S.data?.loadedAt }), quiet)
  // loadedAt 0: the worker had nothing yet and is still loading; keep the skeleton, not "Inbox zero".
  if (answer && !answer.unchanged && !(answer.loadedAt === 0 && !answer.boxes.length)) {
    S.data = answer
    prefetch()
  }
  render()
}

/**
 * The newest unread mails of this view are read ahead by the worker, so they open at once. Only
 * while the panel is shown, and Gmail and Outlook only (the worker checks too).
 */
const PREFETCH_COUNT = 5
function prefetch() {
  if (document.visibilityState !== 'visible' || !S.data) return
  const mails = mailsOf(S.data, S.view)
    .filter((m) => m.unread)
    .slice(0, PREFETCH_COUNT)
    .filter((m) => /^(gmail|outlook)$/.test(accountOf(m.accountId)?.provider ?? '') && !bodies.has(mailKey(m)))
    .map((m) => ({ accountId: m.accountId, id: m.id }))
  if (mails.length) request('mail.prefetch', { mails }).catch(() => undefined)
}

/**
 * Mails opened lately, with their built body: opening one again shows it at once, its images
 * already there (none asked again). Its own images go on loading while it is kept.
 */
const BODIES_KEPT = 5
const bodies = new Map()
const mailKey = (m) => `${m.accountId}\n${m.id}`
function keepBody(mail, el) {
  const k = mailKey(mail)
  bodies.delete(k)
  bodies.set(k, { mail, el })
  while (bodies.size > BODIES_KEPT) bodies.delete(bodies.keys().next().value)
}
/** A body still shown or kept: its images are still wanted. */
const alive = (el) =>
  S.bodyEl === el || [...bodies.values()].some((b) => b.el === el) || [...(S.thread?.parts.values() ?? [])].some((p) => p.el === el)

/** A change the worker announced (or this panel made): rows and counts follow at once. */
function applyChange({ accountId, id, archived, unread }) {
  toReadChange({ accountId, id, archived, unread })
  // Rows the search found on the server follow too: gone when archived, read state as it is now.
  if (S.search?.remote.length) {
    S.search.remote = archived
      ? S.search.remote.filter((m) => !(m.accountId === accountId && m.id === id))
      : S.search.remote.map((m) => (m.accountId === accountId && m.id === id && unread !== undefined ? { ...m, unread } : m))
  }
  if (!S.data) {
    render()
    return
  }
  S.data = {
    ...S.data,
    boxes: S.data.boxes.map((b) => {
      if (b.accountId !== accountId) return b
      const was = b.mails.find((m) => m.id === id)
      if (!was) return b
      let count = b.unread
      if (count !== null && was.unread && (archived || unread === false)) count = Math.max(0, count - 1)
      if (count !== null && !was.unread && unread === true) count += 1
      const mails = archived
        ? b.mails.filter((m) => m.id !== id)
        : b.mails.map((m) => (m.id === id && unread !== undefined ? { ...m, unread } : m))
      return { ...b, mails, unread: count }
    })
  }
  if (archived) bodies.delete(mailKey({ accountId, id }))
  render()
}

/** A To read mail follows its read state; one archived (or gone) leaves the list. */
function toReadChange({ accountId, id, archived, unread }) {
  const k = toReadKey({ accountId, id })
  // Archived before the stored marks came in: its stored mark must not come back.
  if (archived && !merged) toReadDropped.add(k)
  if (!S.toRead.some((e) => toReadKey(e) === k)) return
  if (archived) setToRead(S.toRead.filter((e) => toReadKey(e) !== k))
  else if (unread !== undefined) S.toRead = S.toRead.map((e) => (toReadKey(e) === k ? { ...e, unread } : e))
}

async function archive(mail) {
  applyChange({ accountId: mail.accountId, id: mail.id, archived: true })
  const ok = await run(() => request('mail.archive', { accountId: mail.accountId, id: mail.id }))
  if (ok) notify('Archived')
  // Put the row back the way the worker has it.
  else if (lastCode !== 'conflict') void load(false, true, true)
}

async function setRead(mail, read) {
  applyChange({ accountId: mail.accountId, id: mail.id, unread: !read })
  const ok = await run(() => request('mail.setRead', { accountId: mail.accountId, id: mail.id, read }))
  if (!ok) void load(false, true, true)
}

// ---------- To read ----------

/** Marks taken away in this frame: a late stored copy (mergeLate) does not bring them back. */
const toReadDropped = new Set()
/** The To read section was folded or unfolded in this frame: a late stored fold does not win. */
let foldedHere = false
function setToRead(list) {
  const now = new Set(list.map(toReadKey))
  for (const e of S.toRead) if (!now.has(toReadKey(e))) toReadDropped.add(toReadKey(e))
  for (const k of now) toReadDropped.delete(k)
  S.toRead = list
}

/** Marks of mailboxes no longer connected go. Only with the mailboxes known (S.state). */
function pruneToRead() {
  if (!S.state) return
  const ids = new Set(accounts().map((a) => a.id))
  if (S.toRead.some((e) => !ids.has(e.accountId))) setToRead(S.toRead.filter((e) => ids.has(e.accountId)))
}

/** Puts a mail in To read, and makes it unread in its mailbox too (the phone shows it). */
async function markToReadNow(m) {
  setToRead(markToRead(S.toRead, m))
  notify('In To read')
  if (!m.unread) await setRead(m, false)
}

/** Takes a mail out of To read; the mailbox keeps its read state. */
function unmarkToReadNow(m) {
  setToRead(unmarkToRead(S.toRead, m))
  render()
}

/** A mail's body too big for one answer, joined from its pieces; null when a piece went missing. */
async function bodyPieces(ref, body) {
  let joined = ''
  for (let index = 0; index < body.pieces; index++) {
    const p = await request('mail.bodyPiece', { ...ref, field: body.field, index })
    if (p.piece == null) return null
    joined += p.piece
  }
  return joined
}

/** mail.open, with a big body joined from its pieces (asked once more if the worker let it go). */
async function openRequest(ref, still = () => S.mail?.id === ref.id) {
  for (let n = 0; ; n++) {
    const a = await request('mail.open', ref)
    if (!a.body) return a
    const joined = await bodyPieces(ref, a.body)
    if (joined !== null) return { mail: { ...a.mail, [a.body.field]: joined } }
    // Left meanwhile: nothing to say on the screen now shown.
    if (!still()) return undefined
    if (n) throw new Error('This mail did not arrive whole. Try again.')
  }
}

/** `quietGone`: a mail that is no longer there goes back to the list without an error (To read rows). */
async function openMail(row, fromSent = false, quietGone = false) {
  // Opening it is reading it: its To read mark (and its conversation's) goes.
  if (!fromSent) {
    setToRead(openedToRead(S.toRead, row))
    // Opened before the stored marks came in: its stored mark must not come back.
    if (!merged) toReadDropped.add(toReadKey(row))
  }
  const errorBefore = S.error
  // Opened lately: shown at once from its kept body; the worker is still asked (it marks it read).
  const had = bodies.get(mailKey(row))
  S.mail = had ? { ...had.mail, unread: false } : { ...row, to: [], cc: [], replyTo: [], html: null, text: null, files: [] }
  // Its conversation is read again (a reply may have come since it was last open).
  S.thread = null
  // A mail of the Sent folder: nothing to archive or mark, and Back says "Sent".
  S.mailFromSent = fromSent
  S.bodyEl = had ? had.el : null
  S.mailLoading = !had
  go('mail')
  if (row.unread) applyChange({ accountId: row.accountId, id: row.id, unread: false })
  // The row's read state goes along: a mail found by the search may not be in the worker's rows.
  const answer = await run(() => openRequest({ accountId: row.accountId, id: row.id, unread: !!row.unread }))
  // The person may have left or opened another mail meanwhile.
  if (S.mail?.id !== row.id) return
  S.mailLoading = false
  if (answer) {
    S.mail = answer.mail
    if (fromSent) S.mail = { ...S.mail, unread: false }
    // Its real conversation (a notification only knew the mail). Not after a mark made in the open mail.
    else if (S.screen === 'mail') setToRead(openedToRead(S.toRead, answer.mail))
    const kept = bodies.get(mailKey(row))
    if (!kept) S.bodyEl = buildBody(answer.mail)
    keepBody(answer.mail, kept ? kept.el : S.bodyEl)
  } else if (lastCode === 'conflict') {
    bodies.delete(mailKey(row))
    if (quietGone) S.error = errorBefore
    go('inbox')
    return
  }
  render()
}

// ---------- the conversation of the open mail ----------

/**
 * S.thread: the conversation of the mail shown, as in Gmail. `rows` oldest first (the open mail
 * among them); `parts` the other messages opened in it, by id: { mail, el, loading }; `all` when
 * the folded middle ("N more") was opened.
 */
function loadThread(m) {
  const k = mailKey(m)
  if (S.thread?.key === k) return
  S.thread = { key: k, rows: [], loading: true, parts: new Map(), all: false }
  void request('mail.thread', { accountId: m.accountId, id: m.id })
    .then((a) => {
      if (S.thread?.key !== k) return
      S.thread = { ...S.thread, rows: a.mails ?? [], loading: false }
      render()
    })
    // Not read (slow server, a mailbox that cannot): the mail alone, as before.
    .catch(() => {
      if (S.thread?.key === k) S.thread = { ...S.thread, loading: false }
    })
}

/** Opens or closes another message of the conversation in place; its body is read once. */
async function togglePart(r) {
  const t = S.thread
  if (!t) return
  const had = t.parts.get(r.id)
  if (had) {
    had.open = !had.open
    render()
    return
  }
  const kept = bodies.get(mailKey(r))
  const part = kept ? { mail: kept.mail, el: kept.el, loading: false, open: true } : { mail: r, el: null, loading: true, open: true }
  t.parts.set(r.id, part)
  render()
  if (r.unread) {
    applyChange({ accountId: r.accountId, id: r.id, unread: false })
    t.rows = t.rows.map((x) => (x.id === r.id ? { ...x, unread: false } : x))
  }
  // Opening it marks it read, as Gmail does.
  const a = await run(() => openRequest({ accountId: r.accountId, id: r.id, unread: !!r.unread }, () => S.thread === t && t.parts.has(r.id)))
  if (S.thread !== t) return
  part.loading = false
  if (a) {
    part.mail = a.mail
    if (!part.el) part.el = buildBody(a.mail)
    keepBody(a.mail, part.el)
  } else if (!kept) t.parts.delete(r.id)
  render()
}

/** One other message of the conversation: a line (sender, date, first words), or opened in full. */
function threadPart(r) {
  const part = S.thread?.parts.get(r.id)
  const open = part?.open
  const head = h(
    'button',
    { class: `t-head${r.unread ? ' unread' : ''}`, key: `t-${r.id}`, 'aria-expanded': String(!!open), onclick: () => togglePart(r) },
    h('span', { class: 'from' }, senderName(r.from)),
    r.attachments ? h('span', { class: 'clip', title: 'Has attachments' }, icon('clip')) : null,
    h('span', { class: 'date' }, dateLabel(r.date)),
    open ? null : h('span', { class: 'snip' }, r.snippet || (r.to?.length ? `To: ${r.to.map(senderName).join(', ')}` : ''))
  )
  if (!open) return h('div', { class: 't-msg' }, head)
  const m = part.mail
  return h(
    'div',
    { class: 't-msg open' },
    head,
    h('div', { class: 't-meta' }, m.to?.length ? `To: ${m.to.map(senderName).join(', ')}` : '', m.cc?.length ? ` · Cc: ${m.cc.map(senderName).join(', ')}` : ''),
    part.loading && !part.el ? h('div', { class: 'skeleton' }) : part.el,
    m.files?.length ? h('div', { class: 'tiles' }, m.files.map((f, i) => attachment(m, f, i))) : null
  )
}

/**
 * The conversation around the open mail, oldest first: the first message, then (folded) "N more",
 * then the last two; the open mail and any message opened always show. `current` is the open
 * mail's own block (its header, actions, body and files).
 */
function threadList(current) {
  const t = S.thread
  const rows = t.rows
  const at = rows.findIndex((r) => r.id === S.mail.id)
  const shown = (r, i) => t.all || rows.length <= 4 || i === 0 || i >= rows.length - 2 || i === at || t.parts.get(r.id)?.open
  const out = []
  let hidden = 0
  const flush = () => {
    if (!hidden) return
    const n = hidden
    out.push(h('button', { class: 't-more', key: `t-more-${out.length}`, onclick: () => ((t.all = true), render()) }, h('span', { class: 'n' }, String(n)), `${n} more message${n > 1 ? 's' : ''}`))
    hidden = 0
  }
  rows.forEach((r, i) => {
    if (!shown(r, i)) return hidden++
    flush()
    out.push(i === at ? h('div', { class: 't-msg current' }, current) : threadPart(r))
  })
  flush()
  return h('div', { class: 'thread' }, out)
}

// ---------- Sent ----------

/** Reads every mailbox's Sent folder (the worker keeps it a minute unless `fresh`). */
let sentAgain = false
async function loadSent(fresh = false) {
  // One read at a time; a reason to read that comes meanwhile reads once more after it.
  if (S.sentLoading) {
    sentAgain = true
    return
  }
  S.sentLoading = true
  render()
  try {
    const answer = await run(() => request('sent.load', { fresh }))
    if (answer) S.sent = answer
  } finally {
    S.sentLoading = false
    render()
  }
  if (sentAgain) {
    sentAgain = false
    void loadSent()
  }
}

/** The Sent folders changed (a send, a mailbox added or removed): read them again when shown. */
function sentChanged() {
  if (S.folder !== 'sent') {
    S.sent = null
    return
  }
  void loadSent()
  // Outlook and Apple Mail file the sent copy a few seconds later: look again then.
  for (const ms of [5_000, 15_000]) setTimeout(() => S.folder === 'sent' && void loadSent(), ms)
}

function toggleSent() {
  S.folder = S.folder === 'sent' ? 'inbox' : 'sent'
  if (S.search) closeSearch()
  if (S.folder === 'sent') void loadSent()
  render()
}

async function loadMoreSent() {
  if (S.loadingMore || !S.sent) return
  S.loadingMore = true
  render()
  try {
    // Every mailbox at once: a slow one does not hold up the others; each shows when it lands.
    const boxes = S.sent.boxes.filter((x) => x.next && !x.full && (S.view === ALL || x.accountId === S.view))
    await Promise.all(
      boxes.map(async (b) => {
        const answer = await run(() => request('sent.more', { accountId: b.accountId }))
        const box = answer?.boxes[0]
        if (box && S.sent) S.sent = { ...S.sent, boxes: S.sent.boxes.map((x) => (x.accountId === answer.only ? box : x)) }
        render()
      })
    )
  } finally {
    S.loadingMore = false
    render()
  }
}

/** "To: Ann, Bob +2" for a row of the Sent folder. */
function toLabel(m) {
  const names = (m.to ?? []).map(senderName).filter(Boolean)
  if (!names.length) return 'To: (no recipient)'
  const more = names.length - 2 + (m.toMore ?? 0)
  return `To: ${names.slice(0, 2).join(', ')}${more > 0 ? ` +${more}` : ''}`
}

async function loadMore() {
  if (S.loadingMore || !S.data) return
  S.loadingMore = true
  render()
  try {
    // Every mailbox at once: a slow one does not hold up the others; each shows when it lands.
    const boxes = S.data.boxes.filter((b) => b.next && !b.full && (S.view === ALL || b.accountId === S.view))
    await Promise.all(
      boxes.map(async (b) => {
        const answer = await run(() => request('inbox.more', { accountId: b.accountId }))
        if (!answer) return
        // Only that mailbox came: it takes its place in our copy.
        if (answer.only && S.data) {
          const box = answer.boxes[0]
          const has = S.data.boxes.some((x) => x.accountId === answer.only)
          S.data = { ...S.data, boxes: has ? S.data.boxes.map((x) => (x.accountId === answer.only ? box : x)) : [...S.data.boxes, box] }
        } else S.data = answer
        render()
      })
    )
  } finally {
    S.loadingMore = false
    render()
  }
}

/** Under the list: "Load older mail", or, when no more rows fit, a way to search for older mail. */
function moreButton(boxes, key, label, onclick) {
  if (boxes.some((b) => b.next && !b.full)) return h('button', { class: 'more', key, disabled: S.loadingMore, onclick }, S.loadingMore ? 'Loading…' : label)
  if (boxes.some((b) => b.next)) return h('button', { class: 'more', key: `${key}-search`, onclick: openSearch }, 'Search to find older mail')
  return null
}

// ---------- compose ----------

function newMail() {
  const accountId = S.view !== ALL ? S.view : accounts()[0]?.id
  if (!accountId) return go('accounts')
  S.compose = { accountId, to: '', cc: '', subject: '', body: '', reply: null, from: S.screen, sending: false }
  go('compose')
}

async function reply(all) {
  const mail = S.mail
  if (!mail) return
  const answer = await run(() => request('mail.replyTo', { accountId: mail.accountId, id: mail.id, all }))
  if (!answer) return
  S.compose = {
    accountId: mail.accountId,
    to: answer.to,
    cc: answer.cc,
    subject: answer.subject,
    body: '',
    reply: { id: mail.id, all, who: senderName(mail.from) },
    from: 'mail',
    sending: false
  }
  go('compose')
  setTimeout(() => document.querySelector('[data-k="c-body"]')?.focus(), 0)
}

async function send(draft) {
  const c = S.compose
  if (!c || c.sending) return
  c.sending = true
  // The panel may close before the answer while the worker still sends: the kept composer says so
  // at once, so it does not come back with a plain Send.
  c.sendingAt = Date.now()
  c.sendingDraft = draft
  keepNow()
  void flushKept()
  // A new try: "Send anyway" only stays if this one is unclear again.
  const wasMaybe = c.maybeSent
  c.maybeSent = false
  try {
    const input = { accountId: c.accountId, to: c.to, cc: c.cc, subject: c.subject, body: c.body, draft }
    if (c.reply) input.reply = { id: c.reply.id, all: c.reply.all }
    const ok = await run(() => request('mail.send', input))
    if (!ok) {
      // The connection broke after the mail left: it may be out. The next send asks to be sure.
      // Only a success clears the doubt: an earlier try may still be out, whatever this one said.
      c.maybeSent = wasMaybe || (lastCode === 'unavailable' && /^Maybe (sent|saved)/.test(S.error || ''))
      return
    }
    const back = c.from === 'mail' && S.mail ? 'mail' : 'inbox'
    // Still on its way: the composer is kept aside and comes back if it fails (mail.failed).
    // Kept with the doubt it had before this try: a later clear failure must not drop it.
    if (ok.pending && ok.sendId) S.sends[ok.sendId] = { ...c, sending: false, maybeSent: wasMaybe, draft, at: Date.now() }
    S.compose = null
    go(back)
    openReturned()
    notify(ok.pending ? (draft ? 'Saving the draft…' : 'Sending…') : draft ? 'Draft saved in Drafts' : 'Sent')
    if (!ok.pending && !draft) sentChanged()
  } finally {
    if (S.compose) S.compose.sending = false
    render()
  }
}

// ---------- mailboxes ----------

async function startSignIn(app) {
  const answer = await run(() => request('account.start', { appId: app.id }))
  if (!answer) return
  S.flow = { flowId: answer.flowId, provider: app.provider, label: app.label, url: answer.url, paste: '' }
  render()
  const opened = await orca.shell?.openExternal(answer.url).catch(() => null)
  if (opened && opened.opened === false) S.error = 'The browser did not open. Copy the link below and open it yourself.'
  render()
}

async function finishSignIn() {
  if (!S.flow || !S.flow.paste.trim()) return
  const answer = await run(() => request('account.finish', { flowId: S.flow.flowId, redirect: S.flow.paste }))
  if (!answer) return
  S.state = answer
  S.flow = null
  notify('Mailbox connected')
}

async function removeAccount(id) {
  const answer = await run(() => request('account.remove', { accountId: id }))
  if (!answer) return
  S.state = answer
  S.removeArmed = null
  S.view = validView(S.view, answer.accounts)
  keepPart(VIEW_KEY, S.view)
  if (S.data) S.data = { ...S.data, boxes: S.data.boxes.filter((b) => b.accountId !== id) }
  render()
}

async function saveApp(f) {
  // Enter in a field while a save is on its way does nothing (the button is off too).
  if (!f || busy()) return
  const input = { provider: f.provider, label: f.label, clientId: f.locked ? '' : f.clientId }
  if (f.id) input.id = f.id
  if (f.provider !== 'outlook' && f.clientSecret) input.clientSecret = f.clientSecret
  if (f.provider === 'zoho') input.region = f.region
  const before = new Set((S.state?.apps ?? []).map((a) => a.id))
  const answer = await run(() => request('app.save', input))
  if (!answer) return
  S.state = answer
  if (f.guided) S.guideForm = null
  else S.appForm = null
  notify(f.id ? 'Login app saved' : 'Login app added')
  // From "Add a mailbox": the sign-in follows at once.
  const made = f.guided ? answer.apps.find((a) => !before.has(a.id)) : null
  if (made) await startSignIn(made)
}

async function removeApp(id) {
  const answer = await run(() => request('app.remove', { appId: id }))
  S.appRemoveArmed = null
  if (answer) S.state = answer
  // The last app of the kind being added: its setup opens again.
  if (answer && S.addKind && S.addKind !== 'applemail' && !answer.apps.some((a) => a.provider === S.addKind) && !S.guideForm) S.guideForm = guidedForm(S.addKind)
  render()
}

async function listAppleMail() {
  S.apple = { loading: true, accounts: [] }
  render()
  const answer = await run(() => request('applemail.accounts'))
  S.apple = answer ? { loading: false, accounts: answer.accounts } : null
  render()
}

async function addAppleMail(name, email) {
  const answer = await run(() => request('applemail.add', { name, email }))
  if (!answer) return
  S.state = answer
  S.apple = null
  notify(`${email} added from Apple Mail`)
}

/** Apple Mail on this Mac: its accounts, each address one click to add. */
function appleSection() {
  const have = new Set(accounts().map((a) => a.id))
  const ap = S.apple
  return [
    !ap
      ? h(
          'div',
          { class: 'row-btns' },
          h('button', { class: 'btn primary', disabled: busy(), onclick: listAppleMail }, 'Look in Apple Mail')
        )
      : ap.loading
        ? h('div', { class: 'hint' }, 'Asking Apple Mail…')
        : ap.accounts.length === 0
          ? h('div', { class: 'hint' }, 'Apple Mail has no accounts. Add yours in Mail → Settings → Accounts, then try again.')
          : ap.accounts.map((acc) =>
              h(
                'div',
                { class: 'app', key: `am-${acc.name}` },
                h(
                  'div',
                  { class: 'text' },
                  h('div', { class: 'label' }, acc.name),
                  h('div', { class: 'sub' }, acc.enabled ? acc.emails.join(', ') : 'turned off in Apple Mail')
                ),
                h(
                  'div',
                  { class: 'app-btns' },
                  acc.emails.map((email) =>
                    have.has(`applemail:${email.toLowerCase()}`)
                      ? h('span', { class: 'hint' }, `${email} added`)
                      : h(
                          'button',
                          { class: 'btn primary', disabled: busy() || !acc.enabled, onclick: () => addAppleMail(acc.name, email) },
                          `Add ${email}`
                        )
                  )
                )
              )
            )
  ]
}

const newAppForm = (provider = 'gmail') => ({ provider, label: '', clientId: '', clientSecret: '', region: 'zoho.eu' })

/** Apple Mail can be driven only when Orca runs on a Mac. */
const onMac = /Mac/.test(navigator.userAgent)

/** A free default name: "Gmail", then "Gmail 2", so two sign-in buttons never read the same. */
function defaultLabel(provider) {
  const base = provider === 'gmail' ? 'Gmail' : provider === 'zoho' ? 'Zoho' : 'Outlook'
  const used = new Set((S.state?.apps ?? []).map((a) => a.label))
  let label = base
  for (let n = 2; used.has(label); n++) label = `${base} ${n}`
  return label
}

/** A form inside "Add a mailbox": its kind is fixed, and saving it signs in at once. */
const guidedForm = (provider) => ({ ...newAppForm(provider), guided: true, label: defaultLabel(provider) })

function pickKind(kind) {
  S.addKind = S.addKind === kind ? null : kind
  // The setup opens by itself only when there is no login app of this kind yet.
  const has = (S.state?.apps ?? []).some((a) => a.provider === kind)
  S.guideForm = S.addKind && kind !== 'applemail' && !has ? guidedForm(kind) : null
  S.guideOpen = { prompt: false, hand: false }
  S.appForm = null
  S.appRemoveArmed = null
  if (kind === 'outlook') S.addRoute = has || !onMac ? 'app' : 'apple'
  render()
}

/**
 * "Copy mail": the worker puts the whole mail on the clipboard (on macOS with its files). The
 * button turns while it works; other buttons stay usable. Orca's longest wait: 120 s.
 */
const copying = new Set()
async function copyMail(m, textOnly = false) {
  const k = mailKey(m)
  if (copying.has(k)) return
  copying.add(k)
  render()
  try {
    const r = await orca.plugin.request('mail.copy', textOnly ? { accountId: m.accountId, id: m.id, textOnly: true } : { accountId: m.accountId, id: m.id }, { timeoutMs: 120_000 })
    if (textOnly) {
      notify('Text copied')
      return
    }
    // With files the clipboard holds files (the text as a .txt among them): pasted in Orca, Finder or
    // a chat they all come; a text field gets their names ("Copy text" is for that).
    const files = r.files === 1 ? '1 file' : `${r.files} files`
    const skipped = r.skipped ? ` (${r.skipped} too big or slow: names only)` : ''
    notify(r.textOnly ? (onMac ? 'Copied (text only: the files could not be copied)' : 'Copied (text only: files are copied on macOS)') : r.files ? `Copied with ${files}${skipped}` : `Copied${skipped}`)
  } catch (e) {
    S.error = `Copy failed: ${(e && e.message) || String(e)}`
  } finally {
    copying.delete(k)
    // A row's buttons show only while the row has the focus: the button keeps it through the row.
    const focused = document.activeElement?.dataset?.k
    render()
    if (focused?.startsWith('copy-') && !document.activeElement?.dataset?.k) {
      const el = root.querySelector(`[data-k="${CSS.escape(focused)}"]`)
      el?.closest('.mail')?.focus()
      el?.focus()
    }
  }
}

/**
 * The Copy button of a row or of the open mail (`where`: 'row' or 'bar'). While it copies it turns
 * but stays the same focusable button (by its key), so the keyboard focus stays on it.
 */
const copyButton = (m, where) => {
  const key = `copy-${where}-${m.accountId}-${m.id}`
  return copying.has(mailKey(m))
    ? iconButton('refresh', 'Copying…', () => undefined, { spin: true, busy: true, key })
    : iconButton('copy', 'Copy mail', () => copyMail(m), { key })
}

/** "Copy text": the conversation as text only, for a text field. */
const copyTextButton = (m) =>
  copying.has(mailKey(m)) ? null : iconButton('copyText', 'Copy text only', () => copyMail(m, true), { key: `copytext-${m.accountId}-${m.id}` })

/** Copies through the frame's clipboard, else through the worker (the frame may not have one). */
async function copyText(text, done) {
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    ok = !!(await run(() => request('clipboard.copy', { text })))
  }
  if (ok) notify(done)
  else {
    S.error = 'Copy did not work here. Select the prompt below and copy it by hand.'
    S.guideOpen.prompt = true
    render()
  }
}

// ---------- the mail body (see mailbody.js) ----------

/** A link in a mail: http(s) opens in the browser, mailto: starts a mail here. */
function onMailLink(href) {
  if (!/^mailto:/i.test(href)) {
    // In Orca's browser or the computer's, as the person chooses (see links.js).
    openLink(href, {
      inOrca: (u) => request('link.orca', { url: u }),
      outside: (u) => orca.shell?.openExternal(u),
      onError: (text) => ((S.error = text), render())
    })
    return
  }
  let to = href.slice(7).split('?')[0]
  try {
    to = decodeURIComponent(to)
  } catch {}
  newMail()
  if (S.compose) S.compose.to = to
  render()
}

/**
 * Web and cid: images of a mail: the worker fetches them (the panel frame has no network). Once
 * the mail is neither shown nor kept (see bodies), its images are no longer asked for; images on
 * their way when it is left still land, so it shows whole when opened again.
 */
function buildBody(mail) {
  const el = mailBody(mail, onMailLink, (src) =>
    !alive(el)
      ? Promise.resolve(null)
      : request('mail.image', { accountId: mail.accountId, id: mail.id, src })
          // Still downloading when its answer was due: asked once more (a "no" is final).
          .then(async (a) =>
            !a.later || !alive(el)
              ? a
              : (await new Promise((r) => setTimeout(r, 2000)), request('mail.image', { accountId: mail.accountId, id: mail.id, src }))
          )
          .then(async (a) => {
            if (a.data || !a.pieces) return a.data
            // A big image (a newsletter banner): its data: URL in pieces, one answer each. Pushed
            // out of the worker's cache meanwhile: asked once more from the start.
            const pieces = async (n) => {
              let data = ''
              for (let index = 0; index < n; index++) {
                if (!alive(el)) return null
                const p = await request('mail.imagePiece', { accountId: mail.accountId, id: mail.id, src, index })
                if (!p.piece) return undefined
                data += p.piece
              }
              return data
            }
            const first = await pieces(a.pieces)
            if (first !== undefined) return first
            const again = await request('mail.image', { accountId: mail.accountId, id: mail.id, src })
            return again.data || (again.pieces ? ((await pieces(again.pieces)) ?? null) : null)
          })
          .catch(() => null)
  )
  return el
}

// ---------- pieces ----------

function page(body, foot) {
  return h('div', { class: 'page' }, h('div', { class: 'body', key: 'body' }, body), foot ? h('div', { class: 'foot' }, foot) : null)
}

function banners() {
  return [
    S.error
      ? h(
          'div',
          { class: 'banner error' },
          icon('alert'),
          h('div', { class: 'msg' }, S.error),
          h(
            'button',
            { class: 'icon-btn', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => ((S.error = null), render()) },
            icon('x')
          )
        )
      : null,
    S.notice ? h('div', { class: 'banner ok' }, icon('check'), h('div', { class: 'msg' }, S.notice)) : null
  ]
}

function iconButton(name, title, onclick, opts = {}) {
  return h(
    'button',
    {
      class: `icon-btn${opts.cls ? ` ${opts.cls}` : ''}${opts.on ? ' on' : ''}`,
      key: opts.key,
      'aria-busy': opts.busy ? 'true' : null,
      'aria-pressed': opts.on === undefined ? null : String(!!opts.on),
      title,
      'aria-label': title,
      disabled: opts.disabled,
      onclick: (e) => {
        e.stopPropagation()
        onclick(e)
      }
    },
    icon(name, opts.spin ? 'spin' : '')
  )
}

function backButton(label, onclick) {
  return h('button', { class: 'back', onclick }, icon('back'), h('span', {}, label))
}

/** A mailbox's colour: the one chosen in Mailboxes, else a stable automatic one. */
const colorFor = (accountId) => accountOf(accountId)?.color || colorOf(accountId)

function dot(accountId) {
  return h('span', { class: 'dot', style: `background:${colorFor(accountId)}` })
}

/** New-mail notifications of one mailbox: a bell, on or off (off until you turn it on). */
function bellButton(a) {
  if (!a) return null
  const on = !!a.notify
  return h(
    'button',
    {
      class: `icon-btn bell${on ? ' on' : ''}`,
      title: on ? 'Notifications on: click to mute' : 'Notifications off: click to turn on',
      'aria-label': `${on ? 'Mute' : 'Notify'} new mail of ${a.email}`,
      'aria-pressed': String(on),
      onclick: async (e) => {
        e.stopPropagation()
        const answer = await run(() => request('account.notify', { accountId: a.id, on: !on }))
        if (answer) S.state = answer
        render()
      }
    },
    icon(on ? 'bell' : 'bellOff')
  )
}

/** The dot on the Mailboxes screen: a click opens the colour palette. */
function colorButton(a) {
  const open = S.colorMenu === a.id
  const pick = async (color) => {
    S.colorMenu = null
    const answer = await run(() => request('account.color', { accountId: a.id, color }))
    if (answer) S.state = answer
    render()
  }
  return h(
    'div',
    { class: 'anchor' },
    h(
      'button',
      {
        class: 'dot-btn',
        title: 'Choose a colour',
        'aria-label': `Colour of ${a.email}`,
        'aria-expanded': String(open),
        onclick: (e) => {
          e.stopPropagation()
          S.colorMenu = open ? null : a.id
          render()
        }
      },
      dot(a.id)
    ),
    open
      ? h(
          'div',
          { class: 'menu palette', role: 'menu', onclick: (e) => e.stopPropagation() },
          h(
            'div',
            { class: 'swatches' },
            PALETTE.map((c) =>
              h('button', {
                class: `swatch${colorFor(a.id) === c ? ' on' : ''}`,
                style: `background:${c}`,
                title: c,
                'aria-label': `Colour ${c}`,
                onclick: () => pick(c)
              })
            )
          ),
          a.color ? h('button', { class: 'auto', onclick: () => pick(null) }, 'Automatic colour') : null
        )
      : null
  )
}

function viewLabel(view) {
  if (view === ALL) return 'All inboxes'
  return accountOf(view)?.email ?? 'Inbox'
}

/** The mailbox switcher on top: All inboxes, then each mailbox, with unread counts. */
function switcher() {
  const unread = unreadOf(S.data, S.view)
  const button = h(
    'button',
    {
      class: 'switch',
      'aria-haspopup': 'menu',
      'aria-expanded': String(S.menu === 'switch'),
      onclick: (e) => {
        e.stopPropagation()
        S.menu = S.menu === 'switch' ? null : 'switch'
        render()
      }
    },
    S.view !== ALL ? dot(S.view) : null,
    h('span', { class: 'label' }, viewLabel(S.view)),
    unread ? h('span', { class: 'badge' }, String(unread)) : null,
    icon('chevron')
  )
  if (S.menu !== 'switch') return h('div', { class: 'anchor grow' }, button)
  const item = (view, label, sub) =>
    h(
      'div',
      {
        class: `row-item${view === S.view ? ' on' : ''}`,
        role: 'menuitem',
        tabindex: '0',
        onclick: () => setView(view),
        onkeydown: (e) => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
            e.preventDefault()
            setView(view)
          }
        }
      },
      view === ALL ? h('span', { class: 'dot all' }) : dot(view),
      h('span', { class: 'text' }, h('span', { class: 'label' }, label), sub ? h('span', { class: 'sub' }, sub) : null),
      unreadOf(S.data, view) ? h('span', { class: 'badge' }, String(unreadOf(S.data, view))) : null,
      view === ALL ? null : bellButton(accountOf(view))
    )
  return h(
    'div',
    { class: 'anchor grow' },
    button,
    h(
      'div',
      { class: 'menu', role: 'menu', onclick: (e) => e.stopPropagation() },
      item(ALL, 'All inboxes', `${accounts().length} mailboxes`),
      accounts().map((a) => item(a.id, a.email, providerName(a.provider))),
      h('div', { class: 'sep' }),
      h('button', { onclick: () => go('accounts') }, icon('users'), h('span', { class: 'text' }, 'Manage mailboxes'))
    )
  )
}

/** `toRead`: a row of the To read section (its bookmark, always shown, takes it out). */
function mailRow(m, sent = false, toRead = false) {
  const all = S.view === ALL
  const open = () => openMail(m, sent, toRead)
  return h(
    'div',
    {
      class: `mail${m.unread && !sent ? ' unread' : ''}${toRead ? ' to-read' : ''}`,
      key: `${toRead ? 't' : 'm'}-${m.accountId}-${m.id}`,
      role: 'button',
      tabindex: '0',
      onclick: open,
      onkeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault()
          open()
        }
      }
    },
    h('span', { class: 'state', 'aria-label': m.unread ? 'Unread' : null }),
    h(
      'div',
      { class: 'text' },
      h(
        'div',
        { class: 'top' },
        all ? dot(m.accountId) : null,
        h('span', { class: 'from' }, sent ? toLabel(m) : senderName(m.from)),
        m.attachments ? h('span', { class: 'clip', title: 'Has attachments' }, icon('clip')) : null,
        h('span', { class: 'date' }, dateLabel(m.date))
      ),
      h('div', { class: 'subject' }, m.subject || '(no subject)'),
      m.snippet ? h('div', { class: 'snippet' }, m.snippet) : null
    ),
    // Sent mail: nothing to mark or archive from the row, only to copy.
    h(
      'div',
      { class: `acts${copying.has(mailKey(m)) ? ' busy' : ''}` },
      copyButton(m, 'row'),
      sent || toRead ? null : iconButton('bookmark', 'Mark to read', () => markToReadNow(m)),
      sent ? null : iconButton(m.unread ? 'read' : 'unread', m.unread ? 'Mark as read' : 'Mark as unread', () => setRead(m, m.unread)),
      sent ? null : iconButton('archive', 'Archive', () => archive(m))
    ),
    toRead ? iconButton('bookmark', 'Take out of To read', () => unmarkToReadNow(m), { cls: 'to-read-pin' }) : null
  )
}

// ---------- screens ----------

// ---------- search across the mailboxes ----------

let searchSeq = 0
let searchTimer

/** Opens the search bar (Cmd/Ctrl+F, "/", or the magnifier) on the inbox, with the cursor in it. */
function openSearch() {
  if (!accounts().length) return
  // The search looks through the mailboxes, not the Sent list: the Inbox shows behind it.
  S.folder = 'inbox'
  if (!S.search) S.search = { q: '', remote: [], loading: false, failed: [] }
  if (S.screen !== 'inbox') go('inbox')
  else render()
  setTimeout(() => {
    const el = document.querySelector('[data-k="search"]')
    el?.focus()
    el?.select?.()
  }, 0)
}

function closeSearch() {
  S.search = null
  searchSeq++
  clearTimeout(searchTimer)
  render()
}

/**
 * The rows already loaded filter at once; a moment after typing stops, the mailboxes' own search
 * runs too (every folder, older mail included). Only the newest ask is shown.
 */
function searchFor(q) {
  const sr = S.search
  if (!sr) return
  sr.q = q
  clearTimeout(searchTimer)
  const seq = ++searchSeq
  if (q.trim().length < 2) {
    sr.remote = []
    sr.loading = false
    sr.failed = []
    render()
    return
  }
  sr.loading = true
  sr.remote = []
  sr.failed = []
  render()
  searchTimer = setTimeout(() => {
    // One ask per mailbox, all at once: each mailbox's finds show when they land, so a slow one
    // (Apple Mail) does not hold up the others.
    const ids = accounts()
      .map((a) => a.id)
      .filter((id) => S.view === ALL || id === S.view)
    let waiting = ids.length
    if (!waiting) {
      sr.loading = false
      render()
      return
    }
    for (const id of ids) {
      request('mail.search', { query: q.trim(), view: id })
        .then((a) => {
          if (seq !== searchSeq || S.search !== sr) return
          sr.remote = [...sr.remote, ...a.results]
          sr.failed = [...sr.failed, ...a.failed]
        })
        .catch((e) => {
          if (seq === searchSeq && S.search === sr) sr.failed = [...sr.failed, accountOf(id)?.email ?? e?.message ?? 'the search failed']
        })
        .finally(() => {
          if (seq !== searchSeq || S.search !== sr) return
          if (--waiting === 0) sr.loading = false
          render()
        })
    }
  }, 400)
}

function searchBar() {
  const sr = S.search
  const input = h('input', {
    class: 'search-input',
    key: 'search',
    keep: true,
    type: 'search',
    value: sr.q,
    placeholder: S.view === ALL ? 'Search all mailboxes' : `Search ${viewLabel(S.view)}`,
    'aria-label': 'Search mail',
    autocomplete: 'off',
    oninput: (e) => searchFor(e.target.value),
    onkeydown: (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeSearch()
      } else if (e.key === 'Enter' && !e.isComposing) {
        // The newest result opens; arrows and Tab reach the rows.
        const first = visibleResults()[0]
        if (first) openMail(first)
      }
    }
  })
  return h(
    'div',
    { class: 'searchbar' },
    icon('search'),
    input,
    h('button', { class: 'icon-btn', title: 'Close search (Esc)', 'aria-label': 'Close search', onclick: closeSearch }, icon('x'))
  )
}

/**
 * What the search shows, and what Enter opens: nothing under 2 letters; loaded rows that match
 * and the server's finds, both only of the mailbox (or all) shown now.
 */
function visibleResults() {
  const sr = S.search
  if (!sr || sr.q.trim().length < 2) return []
  const remote = sr.remote.filter((m) => S.view === ALL || m.accountId === S.view)
  return searchResults(
    mailsOf(S.data, S.view).filter((m) => matchesQuery(m, sr.q)),
    remote
  )
}

function searchList() {
  const sr = S.search
  if (sr.q.trim().length < 2) return h('div', { class: 'hint' }, 'Type at least 2 letters. Gmail words like from: or subject: work too.')
  const rows = visibleResults()
  const status = sr.loading
    ? `${rows.length} found here · searching the mailboxes…`
    : `${rows.length} found${sr.failed.length ? ` · not searched: ${sr.failed.join(', ')}` : ''}`
  return [
    h('div', { class: 'search-status' }, status),
    rows.length ? rows.map((m) => mailRow(m)) : sr.loading ? null : h('div', { class: 'empty' }, 'Nothing found.')
  ]
}

function inboxScreen() {
  const list = accounts()
  const bar = h(
    'div',
    { class: 'bar' },
    switcher(),
    S.folder === 'sent' ? h('span', { class: 'folder-chip' }, 'Sent') : null,
    iconButton('search', 'Search (Cmd/Ctrl+F)', openSearch, { disabled: list.length === 0 }),
    iconButton('sent', S.folder === 'sent' ? 'Back to the Inbox' : 'Sent mail', toggleSent, { disabled: list.length === 0, on: S.folder === 'sent' }),
    S.folder === 'sent'
      ? iconButton('refresh', 'Refresh', () => loadSent(true), { disabled: S.sentLoading, spin: S.sentLoading })
      : iconButton('refresh', 'Refresh', () => load(true), { disabled: busy(), spin: busy() }),
    iconButton('pencil', 'New mail', newMail, { disabled: list.length === 0 })
  )
  if (S.state && list.length === 0) {
    return page([
      bar,
      banners(),
      h(
        'div',
        { class: 'empty' },
        h('p', {}, 'No mailbox yet. Add your Gmail and Outlook mailboxes to see them here.'),
        h('button', { class: 'btn primary', onclick: () => go('accounts') }, 'Add a mailbox')
      )
    ])
  }
  if (S.search) return page([bar, searchBar(), banners(), searchList()])
  if (S.folder === 'sent') return sentList(bar)
  const boxes = (S.data?.boxes ?? []).filter((b) => S.view === ALL || b.accountId === S.view)
  const problems = boxes
    .filter((b) => b.error)
    .map((b) =>
      h(
        'div',
        { class: 'banner warn' },
        icon('alert'),
        h('div', { class: 'msg' }, h('b', {}, accountOf(b.accountId)?.email ?? b.accountId), ': ', b.error),
        h('button', { class: 'btn ghost', onclick: () => go('accounts') }, 'Mailboxes')
      )
    )
  // Mails in To read leave their place in the list while they are marked.
  const marks = toReadOf(S.toRead, S.view, accounts().map((a) => a.id))
  const marked = new Set(marks.map(toReadKey))
  const all = mailsOf(S.data, S.view)
  const mails = all.filter((m) => !marked.has(toReadKey(m)))
  return page([
    bar,
    banners(),
    problems,
    toReadSection(marks, all),
    !S.data
      ? [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })]
      : mails.length === 0
        ? h('div', { class: 'empty' }, marks.length ? 'Nothing else in the inbox.' : 'Inbox zero. Nothing here.')
        : [marks.length ? h('div', { class: 'section-head plain' }, h('span', { class: 'label' }, 'Inbox')) : null, mails.map((m) => mailRow(m))],
    S.data ? moreButton(boxes, 'more', 'Load older mail', loadMore) : null
  ])
}

/**
 * The To read section on top of the inbox, as Slack's Favourites: a header that folds, then the
 * marked mails (their loaded row when there is one, else the row kept with the mark).
 */
function toReadSection(marks, rows) {
  if (!marks.length) return null
  const live = new Map(rows.map((m) => [toReadKey(m), m]))
  const folded = S.toReadFolded
  return [
    h(
      'button',
      {
        class: `section-head${folded ? ' folded' : ''}`,
        key: 'to-read-head',
        'aria-expanded': String(!folded),
        onclick: () => {
          S.toReadFolded = !folded
          foldedHere = true
          render()
        }
      },
      icon('chevron', 'chev'),
      icon('bookmark', 'mark'),
      h('span', { class: 'label' }, 'To read'),
      h('span', { class: 'count' }, String(marks.length))
    ),
    folded ? null : marks.map((e) => mailRow(live.get(toReadKey(e)) ?? e, false, true))
  ]
}

/** The Sent folders of the mailboxes shown: who each mail went to, newest first. */
function sentList(bar) {
  // Only mailboxes still connected: rows of a removed one would not open.
  const boxes = (S.sent?.boxes ?? []).filter((b) => accountOf(b.accountId) && (S.view === ALL || b.accountId === S.view))
  const problems = boxes
    .filter((b) => b.error)
    .map((b) => h('div', { class: 'banner warn' }, icon('alert'), h('div', { class: 'msg' }, h('b', {}, accountOf(b.accountId)?.email ?? b.accountId), ': ', b.error)))
  const mails = mailsOf(S.sent && { ...S.sent, boxes }, S.view)
  return page([
    bar,
    banners(),
    problems,
    !S.sent
      ? [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })]
      : mails.length === 0
        ? h('div', { class: 'empty' }, S.sentLoading ? 'Loading sent mail…' : 'No sent mail here.')
        : mails.map((m) => mailRow(m, true)),
    S.sent ? moreButton(boxes, 'more-sent', 'Load older sent mail', loadMoreSent) : null
  ])
}

function people(label, list) {
  if (!list || list.length === 0) return null
  return h(
    'div',
    { class: 'meta-line' },
    h('span', { class: 'k' }, label),
    h('span', { class: 'v' }, list.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(', '))
  )
}

function mailScreen() {
  const m = S.mail
  if (!m)
    return page([
      h(
        'div',
        { class: 'bar' },
        backButton('Inbox', () => go('inbox'))
      )
    ])
  const account = accountOf(m.accountId)
  const actions = h(
    'div',
    { class: 'actions-bar' },
    h('button', { class: 'btn', disabled: S.mailLoading || busy(), onclick: () => reply(false) }, icon('reply'), 'Reply'),
    h('button', { class: 'btn', disabled: S.mailLoading || busy(), onclick: () => reply(true) }, icon('replyAll'), 'Reply all'),
    h('div', { class: 'spacer' }),
    copyTextButton(m),
    copyButton(m, 'bar'),
    S.mailFromSent
      ? null
      : [
          iconButton('bookmark', 'Mark to read: keep it in To read, unread', async () => {
            go('inbox')
            await markToReadNow(m)
          }, { disabled: S.mailLoading }),
          iconButton('unread', 'Mark as unread', async () => {
            await setRead(m, false)
            go('inbox')
          }),
          iconButton('archive', 'Archive', async () => {
            go('inbox')
            await archive(m)
          })
        ]
  )
  return page([
    h(
      'div',
      { class: 'bar' },
      backButton(S.mailFromSent ? 'Sent' : viewLabel(S.view), () => {
        // Back goes where the mail was opened from.
        S.folder = S.mailFromSent ? 'sent' : 'inbox'
        go('inbox')
      })
    ),
    banners(),
    h('div', { class: 'subject-row' }, h('h1', { class: 'subject' }, m.subject || '(no subject)'), conversationCount()),
    withThread([h(
      'div',
      { class: 'meta' },
      h(
        'div',
        { class: 'meta-from' },
        h('span', { class: 'from' }, senderName(m.from)),
        m.from.email && m.from.name ? h('span', { class: 'addr' }, m.from.email) : null
      ),
      people('To', m.to),
      people('Cc', m.cc),
      h('div', { class: 'meta-line' }, h('span', { class: 'k' }, 'Date'), h('span', { class: 'v' }, fullDate(m.date))),
      account
        ? h('div', { class: 'meta-line' }, h('span', { class: 'k' }, 'In'), h('span', { class: 'v' }, dot(account.id), account.email))
        : null
    ),
    actions,
    S.mailLoading ? [h('div', { class: 'skeleton tall' }), h('div', { class: 'skeleton' })] : S.bodyEl,
    m.files && m.files.length
      ? h(
          'div',
          { class: 'files' },
          h('div', { class: 'k' }, `${m.files.length} attachment${m.files.length > 1 ? 's' : ''}`),
          h(
            'div',
            { class: 'tiles' },
            m.files.map((f, i) => attachment(m, f, i))
          )
        )
      : null
    ])
  ])
}

/** "· 5" after the subject when the mail is part of a longer conversation. */
function conversationCount() {
  const n = S.thread?.key === mailKey(S.mail) ? S.thread.rows.length : 0
  return n > 1 ? h('span', { class: 't-count', title: `${n} messages in this conversation` }, String(n)) : null
}

/** The open mail alone, or inside its conversation when it has one. */
function withThread(current) {
  const m = S.mail
  if (S.thread?.key !== mailKey(m)) queueMicrotask(() => S.mail && S.screen === 'mail' && (loadThread(S.mail), undefined))
  const t = S.thread
  if (!t || t.key !== mailKey(m) || t.rows.length < 2 || !t.rows.some((r) => r.id === m.id)) return current
  return threadList(current)
}

// ---------- To and Cc suggestions ----------

let suggestSeq = 0
let suggestTimer

/**
 * Asks for people matching the address being typed: at once from the people already seen, then
 * (after a short pause in typing) from the mailbox's own search. Only the newest ask is shown.
 */
function askSuggestions(key, el) {
  const c = S.compose
  const { text } = tokenAt(el.value, el.selectionStart ?? el.value.length)
  clearTimeout(suggestTimer)
  if (!c || text.trim().length < SUGGEST_FROM) {
    if (S.suggest) {
      S.suggest = null
      render()
    }
    return
  }
  const seq = ++suggestSeq
  const input = { accountId: c.accountId, query: text.trim(), exclude: emailsIn(el.value) }
  const show = (people, remote) => {
    if (seq !== suggestSeq || S.compose !== c) return
    // A slow remote answer with nothing new keeps what is shown, without "Searching".
    if (remote && people.length === 0 && S.suggest?.items.length) {
      S.suggest = { ...S.suggest, searching: false }
      render()
      return
    }
    const index = S.suggest?.key === key ? Math.min(S.suggest.index, Math.max(0, people.length - 1)) : 0
    S.suggest = people.length
      ? { key, items: people, index, searching: !remote }
      : remote
        ? null
        : { key, items: [], index: 0, searching: true }
    render()
  }
  request('people.suggest', { ...input, remote: false })
    .then((a) => show(a.people, false))
    .catch(() => undefined)
  suggestTimer = setTimeout(() => {
    request('people.suggest', { ...input, remote: true })
      .then((a) => show(a.people, true))
      .catch(() => {
        if (seq === suggestSeq && S.suggest) {
          // Nothing found and the search failed: no empty box left behind.
          S.suggest = S.suggest.items.length ? { ...S.suggest, searching: false } : null
          render()
        }
      })
  }, 350)
}

function pickSuggestion(key, person) {
  const el = document.querySelector(`[data-k="${key}"]`)
  const c = S.compose
  if (!el || !c) return
  const next = pickInto(el.value, el.selectionStart ?? el.value.length, person)
  el.value = next.value
  if (key === 'c-to') c.to = next.value
  else c.cc = next.value
  S.suggest = null
  suggestSeq++
  clearTimeout(suggestTimer)
  render()
  el.focus()
  el.setSelectionRange(next.caret, next.caret)
}

function suggestionList(key) {
  const sg = S.suggest
  if (!sg || sg.key !== key) return null
  return h(
    'div',
    { class: 'suggest', role: 'listbox' },
    sg.items.map((p, i) =>
      h(
        'button',
        {
          class: i === sg.index ? 'on' : '',
          role: 'option',
          'aria-selected': String(i === sg.index),
          // mousedown, not click: the field keeps its focus and cursor.
          onmousedown: (e) => {
            e.preventDefault()
            pickSuggestion(key, p)
          }
        },
        h('span', { class: 'name' }, p.name || p.email),
        p.name ? h('span', { class: 'addr' }, p.email) : null
      )
    ),
    sg.searching ? h('div', { class: 'searching' }, sg.items.length ? 'Searching the mailbox…' : 'Searching…') : null
  )
}

function field(label, key, value, onvalue, opts = {}) {
  const suggests = opts.suggest === true
  const input = h(opts.area ? 'textarea' : 'input', {
    class: opts.area ? 'c-body' : 'c-input',
    key,
    keep: true,
    value,
    placeholder: opts.placeholder,
    'aria-label': label,
    autocomplete: suggests ? 'off' : null,
    oninput: (e) => {
      onvalue(e.target.value)
      keepNow()
      if (opts.area) autoGrow(e.target)
      if (suggests) askSuggestions(key, e.target)
    },
    onblur: () => {
      if (!suggests) return
      // A redraw moves the field and blurs it for a moment: close only if focus really left.
      setTimeout(() => {
        if (document.activeElement?.dataset?.k === key || S.suggest?.key !== key) return
        S.suggest = null
        suggestSeq++
        clearTimeout(suggestTimer)
        render()
      }, 0)
    },
    onkeydown: (e) => {
      const sg = S.suggest
      // Enter that confirms an IME composition (Chinese, Japanese, Korean) is not a pick.
      if (e.isComposing || e.keyCode === 229) return
      if (suggests && sg?.key === key && sg.items.length) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const n = sg.items.length
          sg.index = (sg.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
          render()
          return
        }
        if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
          e.preventDefault()
          pickSuggestion(key, sg.items[sg.index])
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          S.suggest = null
          suggestSeq++
          clearTimeout(suggestTimer)
          render()
          return
        }
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        void send(false)
      }
    }
  })
  if (opts.area) return input
  return h('label', { class: 'c-row' }, h('span', { class: 'k' }, label), input, suggests ? suggestionList(key) : null)
}

function composeScreen() {
  const c = S.compose
  if (!c)
    return page([
      h(
        'div',
        { class: 'bar' },
        backButton('Inbox', () => go('inbox'))
      )
    ])
  const cancel = () => {
    const back = c.from === 'mail' && S.mail ? 'mail' : 'inbox'
    S.compose = null
    go(back)
    openReturned()
  }
  const fromRow = c.reply
    ? h(
        'div',
        { class: 'c-row' },
        h('span', { class: 'k' }, 'From'),
        h('span', { class: 'v' }, dot(c.accountId), accountOf(c.accountId)?.email ?? '')
      )
    : h(
        'label',
        { class: 'c-row' },
        h('span', { class: 'k' }, 'From'),
        h(
          'select',
          {
            class: 'c-input',
            key: 'c-from',
            'aria-label': 'From',
            onchange: (e) => {
              c.accountId = e.target.value
              render()
            }
          },
          accounts().map((a) => {
            const o = h('option', { value: a.id }, a.email)
            if (a.id === c.accountId) o.selected = true
            return o
          })
        )
      )
  return page(
    [
      h('div', { class: 'bar' }, backButton('Cancel', cancel), h('div', { class: 'spacer' })),
      h('h1', { class: 'flat' }, c.reply ? (c.reply.all ? 'Reply all' : 'Reply') : 'New mail'),
      banners(),
      h(
        'div',
        { class: 'compose' },
        fromRow,
        field('To', 'c-to', c.to, (v) => (c.to = v), { placeholder: 'name@example.com, …', suggest: true }),
        field('Cc', 'c-cc', c.cc, (v) => (c.cc = v), { suggest: true }),
        field('Subject', 'c-subject', c.subject, (v) => (c.subject = v)),
        field('Message', 'c-body', c.body, (v) => (c.body = v), { area: true, placeholder: 'Write your message' }),
        c.reply ? h('div', { class: 'hint' }, `${c.reply.who}'s mail is quoted below your text when it goes out.`) : null
      )
    ],
    [
      h('button', { class: 'btn ghost', disabled: c.sending, onclick: () => send(true) }, 'Save as draft'),
      h('div', { class: 'spacer' }),
      h(
        'button',
        {
          class: 'btn primary',
          disabled: c.sending,
          title: c.maybeSent ? 'It may already be sent: check Sent first' : 'Send (Ctrl/Cmd+Enter)',
          onclick: () => send(false)
        },
        c.sending ? 'Working…' : c.maybeSent ? 'Send anyway' : 'Send'
      )
    ]
  )
}

const kindName = (provider) => (provider === 'gmail' ? 'Google' : provider === 'zoho' ? 'Zoho' : 'Microsoft')
const appName = (a) => `${kindName(a.provider)} · ${a.label}`

/** The start of a client ID, enough to tell two apps apart (Google ids all end the same way). */
const idTail = (id) => (id.length > 20 ? `${id.slice(0, 20)}…` : id)

function appForm(f) {
  const editing = !!f.id
  // Two forms can show at once (a new app above, an Edit below): their fields must not mix.
  const pre = f.guided ? 'guide' : `app-${f.id ?? 'new'}`
  const input = (label, key, opts = {}) =>
    h(
      'label',
      { class: 'c-row' },
      h('span', { class: 'k wide' }, label),
      h('input', {
        class: 'c-input',
        key: `${pre}-${key}`,
        keep: true,
        type: opts.secret ? 'password' : 'text',
        value: f[key],
        placeholder: opts.placeholder,
        oninput: (e) => (f[key] = e.target.value),
        onkeydown: (e) => e.key === 'Enter' && saveApp(f)
      })
    )
  return h(
    'div',
    { class: 'flow' },
    h('b', {}, editing ? `Edit ${f.saved}` : f.guided ? 'Your login app' : 'New login app'),
    editing || f.guided
      ? null
      : h(
          'div',
          { class: 'seg', role: 'radiogroup', 'aria-label': 'Kind' },
          ['gmail', 'outlook', 'zoho'].map((p) =>
            h(
              'button',
              {
                class: f.provider === p ? 'on' : '',
                role: 'radio',
                'aria-checked': String(f.provider === p),
                onclick: () => ((f.provider = p), render())
              },
              kindName(p)
            )
          )
        ),
    input('Name', 'label', { placeholder: f.provider === 'gmail' ? 'e.g. Personal, Acme Workspace' : f.provider === 'zoho' ? 'e.g. Zoho' : 'e.g. Outlook' }),
    f.provider === 'zoho' && !f.guided
      ? h(
          'label',
          { class: 'c-row' },
          h('span', { class: 'k wide' }, 'Region'),
          h(
            'select',
            { class: 'c-input', key: 'app-region', onchange: (e) => (f.region = e.target.value) },
            ZOHO_REGIONS.map(([value, label]) => h('option', { value, selected: f.region === value }, `${label} (${value})`))
          )
        )
      : null,
    // Tokens belong to the client ID: with mailboxes on it, only the name and secret can change.
    f.locked ? null : input('Client ID', 'clientId', { placeholder: editing ? 'leave empty to keep' : '' }),
    f.provider !== 'outlook'
      ? input('Client secret', 'clientSecret', { secret: true, placeholder: editing ? 'leave empty to keep' : '' })
      : null,
    f.locked ? h('p', { class: 'hint' }, 'Its mailboxes are tied to this client ID. To use another one, remove them first.') : null,
    h('p', { class: 'hint' }, 'The secret goes to the keychain; the panel never shows it again.'),
    h(
      'div',
      { class: 'row-btns' },
      h('button', { class: 'btn primary', disabled: busy(), onclick: () => saveApp(f) }, editing ? 'Save' : f.guided ? 'Save and sign in' : 'Add login app'),
      h('button', { class: 'btn ghost', onclick: () => (f.guided ? (S.guideForm = null) : (S.appForm = null), render()) }, 'Cancel')
    )
  )
}

function appRow(a) {
  if (S.appRemoveArmed === a.id)
    return h(
      'div',
      { class: 'ask', key: `arm-${a.id}` },
      h('span', { class: 'q' }, `Remove the login app ${a.label}?`),
      h('button', { class: 'btn ghost', onclick: () => ((S.appRemoveArmed = null), render()) }, 'Cancel'),
      h('button', { class: 'btn danger', disabled: busy(), onclick: () => removeApp(a.id) }, 'Remove')
    )
  const users = accounts().filter((m) => m.appId === a.id).length
  return h(
    'div',
    { class: 'app', key: `app-${a.id}` },
    h(
      'div',
      { class: 'text' },
      h('div', { class: 'label' }, a.label),
      h(
        'div',
        { class: 'sub' },
        `${idTail(a.clientId)}${a.region ? ` · ${a.region}` : ''} · ${users} mailbox${users === 1 ? '' : 'es'}`,
      ),
      a.hasSecret ? null : h('div', { class: 'bad' }, 'Client secret missing: Edit it to sign in.')
    ),
    h(
      'div',
      { class: 'app-btns' },
      h('button', { class: 'btn primary', disabled: busy() || !a.hasSecret, onclick: () => startSignIn(a) }, 'Sign in'),
      h(
        'button',
        {
          class: 'btn ghost',
          onclick: () => {
            S.appForm = {
              id: a.id,
              provider: a.provider,
              label: a.label,
              saved: appName(a),
              locked: users > 0,
              clientId: '',
              clientSecret: '',
              region: a.region ?? 'zoho.eu'
            }
            render()
          }
        },
        'Edit'
      ),
      h('button', { class: 'btn ghost', onclick: () => ((S.appRemoveArmed = a.id), render()) }, 'Remove')
    ),
    // Its Edit form opens under it.
    S.appForm?.id === a.id ? appForm(S.appForm) : null
  )
}

/** The setup of one kind: a prompt for Claude in Chrome, the steps by hand, and the form. */
function setupPart(kind) {
  const f = S.guideForm && S.guideForm.provider === kind ? S.guideForm : null
  if (!f)
    return h(
      'div',
      { class: 'row-btns' },
      h('button', { class: 'btn ghost', onclick: () => ((S.guideForm = guidedForm(kind)), render()) }, '+ Make a new login app')
    )
  const region = f.region
  const prompt = claudePrompt(kind, region)
  const consoleUrl = kind === 'gmail' ? 'https://console.cloud.google.com/' : kind === 'outlook' ? 'https://entra.microsoft.com/' : `${zohoConsole(region)}/`
  const gives = kind === 'outlook' ? 'the client ID' : 'the client ID and secret'
  return h(
    'div',
    { class: 'guide' },
    kind === 'zoho'
      ? [
          h(
            'label',
            { class: 'c-row' },
            h('span', { class: 'k wide' }, 'Region'),
            h(
              'select',
              { class: 'c-input', key: 'guide-region', onchange: (e) => ((f.region = e.target.value), render()) },
              ZOHO_REGIONS.map(([value, label]) => h('option', { value, selected: region === value }, `${label} (${value})`))
            )
          ),
          h('p', { class: 'hint' }, 'Where your Zoho account lives. Open Zoho Mail: the address tells (mail.zoho.eu = Europe, mail.zoho.com = United States).')
        ]
      : null,
    h('h3', { class: 'step-h' }, '1. Make a login app'),
    h(
      'div',
      { class: 'claude' },
      h('b', {}, 'Let Claude do it'),
      h(
        'p',
        {},
        `Open the console in Chrome, open Claude in Chrome (the browser extension), paste this prompt. Claude makes the app and gives you ${gives}.`
      ),
      h(
        'div',
        { class: 'row-btns' },
        h('button', { class: 'btn primary', onclick: () => copyText(prompt, 'Prompt copied: paste it into Claude in Chrome') }, 'Copy the prompt'),
        h('button', { class: 'btn ghost', onclick: () => void orca.shell?.openExternal(consoleUrl) }, 'Open the console')
      ),
      h(
        'details',
        { open: S.guideOpen.prompt, ontoggle: (e) => (S.guideOpen.prompt = e.target.open) },
        h('summary', {}, 'Show the prompt'),
        h('pre', { class: 'prompt' }, prompt)
      )
    ),
    h(
      'details',
      { class: 'by-hand', open: S.guideOpen.hand, ontoggle: (e) => (S.guideOpen.hand = e.target.open) },
      h('summary', {}, 'Or do it by hand'), h('ol', { class: 'steps' }, steps(kind, region).map((t) => h('li', {}, t)))),
    h('h3', { class: 'step-h' }, `2. Paste ${gives}, then sign in`),
    kind === 'gmail'
      ? h('p', { class: 'hint' }, 'At sign-in Google says the app is not verified (it is your own app): Advanced → Go to Orca Mail.')
      : null,
    appForm(f)
  )
}

/** "Add a mailbox": pick Gmail, Outlook or Zoho; then exactly what that one needs. */
function addSection() {
  const kind = S.addKind
  const mine = kind ? (S.state?.apps ?? []).filter((a) => a.provider === kind) : []
  const signIns = mine.length
    ? h(
        'div',
        { class: 'have' },
        h(
          'p',
          { class: 'hint' },
          kind === 'gmail'
            ? 'Your login apps (one app serves many mailboxes; a Google Workspace that allows only its own apps needs its own):'
            : 'Your login apps (one app serves many mailboxes):'
        ),
        mine.map(appRow)
      )
    : null
  let body = null
  if (kind === 'applemail')
    body = h(
      'div',
      { class: 'guide' },
      h('p', { class: 'hint' }, 'Any account already in Mail on this Mac (iCloud, Yahoo, Outlook.com, any IMAP): no login app needed. Mail keeps the sign-in.'),
      h('ol', { class: 'steps' }, APPLE_STEPS_ANY.map((t) => h('li', {}, t))),
      appleSection()
    )
  else if (kind === 'outlook') {
    const route = onMac ? S.addRoute : 'app'
    body = [
      !onMac
        ? null
        : h(
        'div',
        { class: 'seg', role: 'radiogroup', 'aria-label': 'How' },
        [
          ['apple', 'Through Apple Mail'],
          ['app', 'With a Microsoft login app']
        ].map(([id, label]) =>
          h('button', { class: route === id ? 'on' : '', role: 'radio', 'aria-checked': String(route === id), onclick: () => ((S.addRoute = id), render()) }, label)
        )
      ),
      route === 'apple'
        ? h(
            'div',
            { class: 'guide' },
            h(
              'p',
              { class: 'hint' },
              'Best for a personal Outlook.com or Hotmail: Microsoft lets those make a login app only with Azure. Mail on this Mac keeps the sign-in; no app, no secret. Works when Orca runs on this Mac.'
            ),
            h('ol', { class: 'steps' }, APPLE_STEPS.map((t) => h('li', {}, t))),
            appleSection()
          )
        : [
            h('p', { class: 'hint' }, 'For Microsoft 365 at work, or an Outlook.com with access to Entra (Azure).'),
            signIns,
            setupPart('outlook')
          ]
    ]
  } else if (kind) body = [signIns, setupPart(kind)]
  return [
    h('h2', { class: 'sec' }, 'Add a mailbox'),
    h(
      'div',
      { class: 'kinds', role: 'radiogroup', 'aria-label': 'Mail provider' },
      KINDS.filter((k) => k.id !== 'applemail' || onMac).map((k) =>
        h(
          'button',
          { class: `kind${kind === k.id ? ' on' : ''}`, role: 'radio', 'aria-checked': String(kind === k.id), onclick: () => pickKind(k.id) },
          h('b', {}, k.label),
          h('span', {}, k.sub)
        )
      )
    ),
    body
  ]
}

function accountsScreen() {
  const st = S.state
  const list = accounts()
  const apps = st?.apps ?? []
  const appOfAccount = (m) => apps.find((a) => a.id === m.appId)
  const rows = list.map((a) =>
    S.removeArmed === a.id
      ? h(
          'div',
          { class: 'ask', key: `rm-${a.id}` },
          h('span', { class: 'q' }, `Remove ${a.email}? The mailbox itself is not touched.`),
          h('button', { class: 'btn ghost', onclick: () => ((S.removeArmed = null), render()) }, 'Cancel'),
          h('button', { class: 'btn danger', disabled: busy(), onclick: () => removeAccount(a.id) }, 'Remove')
        )
      : h(
          'div',
          { class: 'acct', key: `a-${a.id}` },
          colorButton(a),
          h(
            'div',
            { class: 'text' },
            h('div', { class: 'label' }, a.email),
            h(
              'div',
              { class: 'sub' },
              [...new Set([providerName(a.provider), appOfAccount(a)?.label ?? a.mailAccount, a.name])].filter(Boolean).join(' · ')
            )
          ),
          bellButton(a),
          h('button', { class: 'btn ghost', onclick: () => ((S.removeArmed = a.id), render()) }, 'Remove')
        )
  )
  const flow = S.flow
    ? h(
        'div',
        { class: 'flow' },
        h('b', {}, `Signing in with ${S.flow.label}…`),
        h('p', {}, 'Allow access in the browser. This page updates by itself when it is done.'),
        h(
          'p',
          { class: 'hint' },
          'If the browser shows "can\'t connect" or "site can\'t be reached", copy the whole address from its address bar and paste it here:'
        ),
        h('input', {
          class: 'field',
          key: 'flow-paste',
          keep: true,
          placeholder: S.flow.provider === 'zoho' ? 'http://localhost:47913/?code=…' : 'http://127.0.0.1:…/?code=…',
          value: S.flow.paste,
          oninput: (e) => (S.flow.paste = e.target.value),
          onkeydown: (e) => e.key === 'Enter' && finishSignIn()
        }),
        h(
          'div',
          { class: 'row-btns' },
          h('button', { class: 'btn primary', disabled: busy(), onclick: finishSignIn }, 'Finish'),
          h('button', { class: 'btn ghost', onclick: () => void orca.shell?.openExternal(S.flow.url) }, 'Open the browser again'),
          h('button', { class: 'btn ghost', onclick: () => ((S.flow = null), render()) }, 'Cancel')
        )
      )
    : null
  return page([
    h(
      'div',
      { class: 'bar' },
      backButton('Inbox', () => go('inbox'))
    ),
    h('h1', { class: 'flat' }, 'Mailboxes'),
    banners(),
    rows.length ? rows : h('div', { class: 'hint' }, 'No mailbox yet. Pick one below.'),
    flow,
    addSection(),
  ])
}

// ---------- render, keeping focus and scroll ----------

const root = document.getElementById('root')

/** A textarea that grows with its text, so the page scrolls, not the field. */
function autoGrow(el) {
  el.style.height = 'auto'
  el.style.height = `${Math.max(el.scrollHeight, 160)}px`
}

function screen() {
  if (S.state === null) return page([h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })])
  if (S.screen === 'mail') return mailScreen()
  if (S.screen === 'compose') return composeScreen()
  if (S.screen === 'accounts') return accountsScreen()
  return inboxScreen()
}

let lastScreen = ''

// ---------- attachments: pictures shown, every file opened big or saved ----------

/** Pictures up to this size show by themselves, as in Gmail; bigger files load on a click. */
const AUTO_FILE_BYTES = 8 * 1024 * 1024
const FILE_MAX = 100 * 1024 * 1024
/** Orca's save dialog takes at most 64 MiB: bigger files go by Copy mail (pasted in Finder). */
const SAVE_MAX = 64 * 1024 * 1024
const TOO_BIG_TO_SAVE = onMac ? 'Orca saves files up to 64 MB. Use Copy mail, then paste in Finder.' : 'Orca saves files up to 64 MB. Open it in your mail app.'
/** Over the save limit for sure: Outlook's size counts the attachment object (up to 1.4× the file). */
const tooBigToSave = (m, f) => f.size > (m.accountId.startsWith('outlook:') ? SAVE_MAX * 1.4 : SAVE_MAX)
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i
/** Files of open mails: `${accountId}/${mailId}/${index}` -> { state, url, b64, image, name, type, error, mail }. */
const fileState = new Map()
const fileKey = (m, i) => `${m.accountId}/${m.id}/${i}`
/** What the panel holds of downloaded files, at most (characters of base64 and data: URLs). */
const FILE_HOLD_CHARS = 30 * 1024 * 1024

/** How far past the visible part (in screens) pictures and mail images start to load. */
const NEAR_SCREENS = 2
/** Pictures that load by themselves, by file key: drawn this render, started by autoFiles. */
const autoLoads = new Map()

/** Starts the pictures drawn near the screen; the others wait until a scroll brings them near. */
function autoFiles() {
  const h = window.innerHeight || 800
  for (const el of root.querySelectorAll('[data-auto]')) {
    const r = el.getBoundingClientRect()
    if (r.top > h * (1 + NEAR_SCREENS) || r.bottom < -h * NEAR_SCREENS) continue
    const start = autoLoads.get(el.dataset.auto)
    el.removeAttribute('data-auto')
    if (start) void start()
  }
}

// The page scrolls inside the panel, not the window: listen in the capture phase. Once a frame.
let autoFrame = 0
document.addEventListener(
  'scroll',
  () => {
    if (autoFrame || !root.querySelector('[data-auto]')) return
    autoFrame = requestAnimationFrame(() => {
      autoFrame = 0
      autoFiles()
    })
  },
  { capture: true, passive: true }
)

/** Lets go of files of other mails first, oldest first, never one still loading. */
function trimFileState(keepMail) {
  const size = (e) => (e.b64?.length ?? 0) + (e.url?.length ?? 0)
  // Files let go of other mails are forgotten: when that mail opens again, they load by themselves.
  for (const [k, e] of fileState) if (e.state === 'dropped' && e.mail !== keepMail) fileState.delete(k)
  let total = [...fileState.values()].reduce((a, e) => a + size(e), 0)
  for (const pass of [false, true])
    for (const [k, e] of fileState) {
      if (total <= FILE_HOLD_CHARS) return
      if (e.state === 'loading' || (!pass && e.mail === keepMail)) continue
      total -= size(e)
      // A file of the open mail stays as "let go": it loads again on a click, never by itself,
      // or its pictures would push each other out in a loop.
      if (pass) fileState.set(k, { state: 'dropped', mail: e.mail })
      else fileState.delete(k)
    }
}

/** Two downloads at a time: a mail with many photos does not ask for all of them at once. */
const fileQueue = []
let filesRunning = 0
function nextFile() {
  while (filesRunning < 2 && fileQueue.length) {
    const job = fileQueue.shift()
    filesRunning++
    job().finally(() => {
      filesRunning--
      nextFile()
    })
  }
}

/** The file's meta and pieces from the worker; null when a piece went missing (asked again once). */
async function fetchFile(ref) {
  let meta = await request('mail.file', ref)
  // Still on its way in the worker: asked again (each ask waits up to 25 s).
  for (let n = 0; meta.wait && n < 8; n++) meta = await request('mail.file', ref)
  if (meta.wait) throw new Error('The file is taking too long: try again.')
  if (meta.missing) throw new Error(`This file is not available here: open the mail in your mail app.`)
  let b64 = ''
  for (let piece = 0; piece < meta.pieces; piece++) {
    const p = await request('mail.filePiece', { ...ref, piece })
    if (p.data == null) return null
    b64 += p.data
  }
  return { meta, b64 }
}

/** Downloads an attachment through the worker, in pieces; a picture becomes a data: URL. */
function loadFile(m, i) {
  const key = fileKey(m, i)
  const had = fileState.get(key)
  if (had && (had.state === 'loading' || had.state === 'ready')) return had.done ?? Promise.resolve(had)
  const entry = { state: 'loading', mail: `${m.accountId}/${m.id}` }
  // Taken out first: a file loaded again counts as the newest, not where it was let go.
  fileState.delete(key)
  fileState.set(key, entry)
  entry.done = new Promise((resolve) =>
    fileQueue.push(async () => {
      // The mail was left before its turn: nothing downloaded (opening it again asks again).
      if (S.mail?.id !== m.id || S.mail?.accountId !== m.accountId) {
        fileState.delete(key)
        Object.assign(entry, { state: 'error', error: 'Not loaded.' })
        return resolve(entry)
      }
      const ref = { accountId: m.accountId, id: m.id, index: i }
      try {
        // A piece gone from the worker's cache meanwhile: the whole file is asked once more.
        const got = (await fetchFile(ref)) ?? (await fetchFile(ref))
        if (!got) throw new Error('The file did not arrive whole: try again.')
        const { meta, b64 } = got
        // A picture keeps only its data: URL; another file its bytes, until it is saved.
        Object.assign(entry, {
          state: 'ready',
          name: meta.name,
          type: meta.type,
          image: meta.image,
          b64: meta.image ? null : b64,
          url: meta.image ? `data:${meta.image};base64,${b64}` : null
        })
      } catch (e) {
        Object.assign(entry, { state: 'error', error: e?.message || 'The file did not load.' })
      }
      trimFileState(entry.mail)
      render()
      resolve(entry)
    })
  )
  nextFile()
  return entry.done
}

function bytesOf(b64) {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** Only the name: no folders from what the sender wrote. */
const baseName = (name) =>
  String(name || 'file')
    .split(/[\\/]/)
    .pop()
    .replace(/^\.+/, '') || 'file'

/**
 * Save: the file goes to Orca's save dialog. Orca needs it right after a click: a file that had to
 * download first asks for a second click.
 */
async function saveFile(m, f, i) {
  const was = fileState.get(fileKey(m, i))?.state
  const started = Date.now()
  const e = await loadFile(m, i)
  if (e.state !== 'ready') return (S.error = e.error), render()
  if (was !== 'ready' && Date.now() - started > 3000)
    return (S.error = 'Downloaded. Click Save again to choose where to keep it.'), render()
  const b64 = e.b64 ?? (e.url ? e.url.slice(e.url.indexOf(',') + 1) : '')
  if (b64.length * 0.75 > SAVE_MAX) return (S.error = TOO_BIG_TO_SAVE), render()
  try {
    await orca.files?.saveAs({ suggestedName: baseName(e.name || f.name), mimeType: e.type || undefined, data: bytesOf(b64).buffer })
    // Saved: the bytes of a file that is not a picture are let go (a new click downloads again).
    if (!e.url) fileState.delete(fileKey(m, i))
  } catch (err) {
    const gesture = err?.code === 'not_permitted' || /activation|gesture|click/i.test(err?.message ?? '')
    S.error = gesture ? 'Downloaded. Click Save again to choose where to keep it.' : err?.message || 'Not saved.'
    render()
  }
}

/** One attachment: a picture as a small square (big on a click), any other file as a card with Save. */
function attachment(m, f, i) {
  const e = fileState.get(fileKey(m, i))
  const picture = PICTURE.test(f.name) && f.size <= FILE_MAX
  // Loads when it comes near the screen (see autoFiles), after the render that drew it.
  const auto = picture && !e && f.size <= AUTO_FILE_BYTES
  if (auto) autoLoads.set(fileKey(m, i), () => loadFile(m, i))
  const save = h(
    'button',
    { class: 'tile-save', title: `Save ${f.name}`, 'aria-label': `Save ${f.name}`, onclick: () => void saveFile(m, f, i) },
    icon('download')
  )
  if (picture && e?.state === 'ready' && e.url)
    return h(
      'span',
      { class: 'tile' },
      h(
        'button',
        {
          class: 'tile-open',
          key: `file-${m.id}-${i}`,
          title: f.name,
          'aria-label': `Open ${f.name}`,
          onclick: () => ((S.lightbox = { url: e.url, name: f.name, opener: `file-${m.id}-${i}` }), render())
        },
        h('img', { src: e.url, alt: '' })
      ),
      save
    )
  const ext = (f.name.includes('.') ? f.name.split('.').pop() : '').slice(0, 6).toUpperCase()
  const status = e?.state === 'loading' ? 'Loading…' : e?.state === 'error' ? e.error : [ext || 'File', sizeLabel(f.size)].join(' · ')
  return h(
    'button',
    {
      class: `file-card${e?.state === 'error' ? ' failed' : ''}`,
      key: `file-${m.id}-${i}`,
      'data-auto': auto ? fileKey(m, i) : null,
      title: tooBigToSave(m, f) && !picture ? `${f.name}: ${TOO_BIG_TO_SAVE}` : picture && e?.state !== 'ready' ? `Open ${f.name}` : `Save ${f.name}`,
      // A picture still opens up to FILE_MAX; only saving stops at Orca's 64 MiB (saveFile says so).
      disabled: (!picture && tooBigToSave(m, f)) || e?.state === 'loading',
      // A picture not loaded yet loads; anything else (also a "picture" that is not one) saves.
      onclick: () => void (picture && e?.state !== 'ready' ? loadFile(m, i) : saveFile(m, f, i))
    },
    h(
      'span',
      { class: 'file-card-icon' },
      icon(e?.state === 'loading' ? 'refresh' : picture ? 'image' : 'clip', e?.state === 'loading' ? 'spin' : '')
    ),
    h('span', { class: 'file-card-text' }, h('span', { class: 'file-card-name' }, f.name), h('span', { class: 'file-card-kind' }, status))
  )
}

/** A picture over the whole panel: Esc, ✕ or a click outside closes it. */
function lightbox() {
  const box = S.lightbox
  if (!box) return null
  const close = () => {
    const opener = box.opener
    S.lightbox = null
    render()
    if (opener) root.querySelector(`[data-k="${CSS.escape(opener)}"]`)?.focus()
  }
  return h(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': box.name, onclick: close },
    h(
      'div',
      { class: 'lightbox-bar', onclick: (ev) => ev.stopPropagation() },
      h('span', { class: 'lightbox-name' }, box.name),
      h('button', { class: 'icon-btn', key: 'lightbox-close', title: 'Close', 'aria-label': 'Close', onclick: close }, icon('x'))
    ),
    h('img', { class: 'lightbox-img', src: box.url, alt: box.name, onclick: (ev) => ev.stopPropagation() })
  )
}

// Cmd/Ctrl+F, or "/" outside a text field: search the mailboxes (not while writing a mail).
document.addEventListener(
  'keydown',
  (e) => {
    // Only from the inbox and a mail: never over a mail being written or a form in Mailboxes.
    if ((S.screen !== 'inbox' && S.screen !== 'mail') || S.lightbox) return
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
    if (((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey)) {
      e.preventDefault()
      openSearch()
    }
  },
  true
)

document.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Escape' && S.lightbox) {
      e.stopPropagation()
      const opener = S.lightbox.opener
      S.lightbox = null
      render()
      if (opener) root.querySelector(`[data-k="${CSS.escape(opener)}"]`)?.focus()
    }
  },
  true
)

/** Where each inbox view was scrolled when it was left, to come back to the same place. */
const inboxScroll = {}

function render() {
  const active = document.activeElement
  const key = active && active.dataset ? active.dataset.k : undefined
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null
  const scroll = root.querySelector('[data-k="body"]')?.scrollTop ?? 0
  const where = `${S.screen}|${S.screen === 'mail' ? S.mail?.id : S.screen === 'inbox' ? S.view : ''}`
  const same = where === lastScreen
  // Leaving an inbox view (to a mail, another view, Mailboxes): its place is kept.
  if (!same && lastScreen.startsWith('inbox|')) inboxScroll[lastScreen.slice(6)] = scroll
  autoLoads.clear()
  const kept = new Map()
  if (same) for (const el of root.querySelectorAll('[data-keep]')) kept.set(el.dataset.k, el)
  const next = screen()
  for (const fresh of next.querySelectorAll('[data-keep]')) {
    const old = kept.get(fresh.dataset.k)
    if (!old || old.tagName !== fresh.tagName) continue
    if (old !== active && old.value !== fresh.value) old.value = fresh.value
    old.disabled = fresh.disabled
    fresh.replaceWith(old)
  }
  // A picture opened big covers the screen; what is behind cannot be reached.
  const over = S.screen === 'mail' ? lightbox() : null
  if (!over) S.lightbox = null
  next.inert = Boolean(over)
  root.replaceChildren(...[next, over].filter(Boolean))
  if (over && !root.contains(document.activeElement)) root.querySelector('[data-k="lightbox-close"]')?.focus()
  for (const el of root.querySelectorAll('textarea')) autoGrow(el)
  const body = root.querySelector('[data-k="body"]')
  if (body && same) body.scrollTop = scroll
  else if (body && S.screen === 'inbox') body.scrollTop = inboxScroll[S.view] ?? 0
  lastScreen = where
  keepNow()
  autoFiles()
  if (key && document.activeElement !== active) {
    const again = root.querySelector(`[data-k="${CSS.escape(key)}"]`)
    if (again && !again.disabled) {
      again.focus()
      if (sel && 'setSelectionRange' in again) {
        try {
          again.setSelectionRange(sel[0], sel[1])
        } catch {}
      }
    }
  }
}

// A click anywhere else closes the menu.
document.addEventListener('click', () => {
  if (S.menu || S.colorMenu) {
    S.menu = null
    S.colorMenu = null
    render()
  }
})

// ---------- start ----------

orca.plugin.on('accounts.changed', () => {
  // A mailbox gone keeps the same loadedAt: the whole copy is asked for.
  void loadState().then(() => load(false, true, true))
  sentChanged()
})
orca.plugin.on('inbox.reloaded', ({ loadedAt }) => {
  // A hidden panel waits: it asks again when it is shown (poll on visibilitychange). Asking now
  // would make the worker reload every mailbox behind the clock's partial reloads.
  if (document.visibilityState !== 'visible') return
  if (S.data?.loadedAt !== loadedAt) void load(false, true)
})
orca.plugin.on('inbox.grew', () => {
  // The older page came after its answer gave up: the whole copy, as loadedAt did not change.
  if (document.visibilityState !== 'visible') return
  // Its "server is slow" note is out of date now; another error stays.
  if (/server is slow/i.test(S.error ?? '')) S.error = null
  void load(false, true, true)
})
orca.plugin.on('mail.changed', (change) => applyChange(change))
// An archive or read change that answered early failed later: say so, and take the worker's rows.
/** A composer that came back while another was open: it opens when that one closes. */
function openReturned() {
  if (S.compose || !S.returned.length) return
  S.compose = S.returned.shift()
  if (S.compose.error) S.error = S.compose.error
  go('compose')
}

orca.plugin.on('mail.failed', ({ action, error, sendId, maybeSent, outgoing }) => {
  if (action === 'send') {
    // That very mail comes back, marked when it may have gone out anyway (then: "Send anyway").
    const kept = (sendId && S.sends[sendId]) || (outgoing ? { ...outgoing, reply: null, from: 'inbox', sending: false } : null)
    if (sendId) {
      delete S.sends[sendId]
      finishedSends.add(sendId)
    }
    const draft = !!(outgoing?.draft ?? kept?.draft)
    S.error = maybeSent
      ? draft
        ? `Maybe saved: ${error} Check Drafts before you save it again.`
        : `Maybe sent: ${error} Check Sent before you send it again.`
      : draft
        ? `Not saved: ${error}`
        : `Not sent: ${error}`
    if (kept) {
      kept.maybeSent = !!kept.maybeSent || !!maybeSent
      // Shown again when it opens, if another composer is open now.
      kept.error = S.error
      S.returned.push(kept)
      openReturned()
    }
    render()
    return
  }
  S.error = `${action === 'archive' ? 'Not archived' : 'Read state not saved'}: ${error}`
  void load(false, true, true)
})
orca.plugin.on('mail.sent', ({ draft, sendId }) => {
  delete S.sends[sendId]
  if (sendId) finishedSends.add(sendId)
  notify(draft ? 'Draft saved in Drafts' : 'Sent')
  if (!draft) sentChanged()
})
/**
 * A notification was clicked (or shown while the panel was away): open its mail, or the inbox of
 * its mailbox when it stood for several new mails.
 */
function openTarget(target) {
  if (!target || !accountOf(target.accountId)) return
  // Writing a mail: stay; say what came instead of leaving the text behind.
  if (S.screen === 'compose' && S.compose && (S.compose.body.trim() || S.compose.subject.trim() || S.compose.to.trim())) {
    notify('New mail: open it from the inbox when you are done')
    return
  }
  if (!target.id) {
    setView(target.accountId)
    go('inbox')
    return
  }
  const row = (S.data?.boxes ?? []).flatMap((b) => b.mails).find((m) => m.accountId === target.accountId && m.id === target.id)
  void openMail(
    row ?? {
      accountId: target.accountId,
      id: target.id,
      threadId: target.id,
      from: { name: '', email: '' },
      subject: '',
      snippet: '',
      date: 0,
      unread: false,
      attachments: false
    }
  )
}

orca.plugin.on('notify.open', ({ target }) => {
  openTarget(target)
  // Taken here: the same mail must not open again when the panel is next shown.
  request('notify.pending').catch(() => undefined)
})

/** Back in the panel: a notification shown without a click target may still be waiting. */
function takePending() {
  if (document.visibilityState !== 'visible' || !accounts().length) return
  request('notify.pending')
    .then((a) => openTarget(a.target))
    .catch(() => undefined)
}
document.addEventListener('visibilitychange', takePending)

orca.plugin.on('account.flow', ({ flowId, ok, error }) => {
  if (!S.flow || S.flow.flowId !== flowId) return
  if (ok) {
    S.flow = null
    notify('Mailbox connected')
  } else {
    S.error = error || 'The sign-in failed.'
    render()
  }
})

/**
 * While the panel is shown, ask every minute: the worker answers with its kept copy and, when
 * that copy is older than 30 s, reloads behind it; `inbox.reloaded` above brings the news.
 */
function poll() {
  if (document.visibilityState !== 'visible' || !accounts().length || busy()) return
  // The answer is the worker's copy: take it when it is newer (the clock may have reloaded some
  // mailboxes while this panel was hidden and did not listen).
  // Our loadedAt goes along: the same copy comes back as just "unchanged".
  request('inbox.load', { since: S.data?.loadedAt })
    .then((answer) => {
      if (answer && !answer.unchanged && answer.loadedAt !== S.data?.loadedAt && !busy()) {
        S.data = answer
        prefetch()
        render()
      }
    })
    .catch(() => undefined)
}
setInterval(poll, 60_000)
document.addEventListener('visibilitychange', poll)

/** The kept state first, so the first screen is the one the person left (not the inbox, then a jump). */
async function start() {
  await loadKept()
  // Late (slow or failing storage): mergeLate() sets it when the stored parts come in.
  if (keptLoaded()) merged = true
  restoreKept()
  render()
  await loadState()
  if (accounts().length) void load()
  // After load has started: its run clears the error, and a kept composer's warning must stay.
  started = true
  void settleRestored()
  takePending()
}
void start()

// Hold a vowel for its Italian accent (à è ì ò ù, then é), in every text box.
installAccents()
