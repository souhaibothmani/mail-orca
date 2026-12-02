// The mail panel: plain DOM in Orca's sandboxed frame. It talks only to the plugin's own worker
// (`orca.plugin.request` / `orca.plugin.on`), which is the part that calls Gmail and Outlook.
// Screens: Inbox (all mailboxes, or one) -> Mail -> Compose; Mailboxes for setup and sign-in.
import { mailBody } from './mailbody.js'
import { ALL, colorOf, dateLabel, fullDate, mailsOf, providerName, senderName, sizeLabel, unreadOf, validView } from './logic.js'

const orca = window.orca
const VIEW_KEY = 'mail.view'

// ---------- icons (lucide paths, drawn inline: the frame has no network) ----------

const ICONS = {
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
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  check: '<path d="M20 6 9 17l-5-5"/>'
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

function loadView() {
  try {
    return localStorage.getItem(VIEW_KEY) || ALL
  } catch {
    return ALL
  }
}

const S = {
  /** AccountsState from the worker; null until it answers. */
  state: null,
  data: null,
  view: loadView(),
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
  setupOpen: false,
  setup: { googleClientId: '', googleClientSecret: '', microsoftClientId: '' },
  loadingMore: false
}

const accounts = () => S.state?.accounts ?? []
const accountOf = (id) => accounts().find((a) => a.id === id)
const busy = () => S.pending > 0

function setView(view) {
  S.view = view
  S.menu = null
  try {
    localStorage.setItem(VIEW_KEY, view)
  } catch {}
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

const request = (name, input) => orca.plugin.request(name, input)

async function loadState() {
  const answer = await run(() => request('accounts.list'))
  if (!answer) return
  S.state = answer
  S.view = validView(S.view, answer.accounts)
  render()
}

async function load(fresh = false, quiet = false) {
  const answer = await run(() => request('inbox.load', { fresh }), quiet)
  if (answer) S.data = answer
  render()
}

/** A change the worker announced (or this panel made): rows and counts follow at once. */
function applyChange({ accountId, id, archived, unread }) {
  if (!S.data) return
  S.data = {
    ...S.data,
    boxes: S.data.boxes.map((b) => {
      if (b.accountId !== accountId) return b
      const was = b.mails.find((m) => m.id === id)
      if (!was) return b
      let count = b.unread
      if (count !== null && was.unread && (archived || unread === false)) count = Math.max(0, count - 1)
      if (count !== null && !was.unread && unread === true) count += 1
      const mails = archived ? b.mails.filter((m) => m.id !== id) : b.mails.map((m) => (m.id === id && unread !== undefined ? { ...m, unread } : m))
      return { ...b, mails, unread: count }
    })
  }
  render()
}

async function archive(mail) {
  applyChange({ accountId: mail.accountId, id: mail.id, archived: true })
  const ok = await run(() => request('mail.archive', { accountId: mail.accountId, id: mail.id }))
  if (ok) notify('Archived')
  // Put the row back the way the worker has it.
  else if (lastCode !== 'conflict') void load(false, true)
}

async function setRead(mail, read) {
  applyChange({ accountId: mail.accountId, id: mail.id, unread: !read })
  const ok = await run(() => request('mail.setRead', { accountId: mail.accountId, id: mail.id, read }))
  if (!ok) void load(false, true)
}

async function openMail(row) {
  S.mail = { ...row, to: [], cc: [], replyTo: [], html: null, text: null, files: [] }
  S.bodyEl = null
  S.mailLoading = true
  go('mail')
  if (row.unread) applyChange({ accountId: row.accountId, id: row.id, unread: false })
  const answer = await run(() => request('mail.open', { accountId: row.accountId, id: row.id }))
  // The person may have left or opened another mail meanwhile.
  if (S.mail?.id !== row.id) return
  S.mailLoading = false
  if (answer) {
    S.mail = answer.mail
    S.bodyEl = buildBody(answer.mail)
  } else if (lastCode === 'conflict') {
    go('inbox')
    return
  }
  render()
}

async function loadMore() {
  if (S.loadingMore || !S.data) return
  S.loadingMore = true
  try {
    const boxes = S.data.boxes.filter((b) => b.next && (S.view === ALL || b.accountId === S.view))
    for (const b of boxes) {
      const answer = await run(() => request('inbox.more', { accountId: b.accountId }))
      if (answer) S.data = answer
    }
  } finally {
    S.loadingMore = false
    render()
  }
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
  try {
    const input = { accountId: c.accountId, to: c.to, cc: c.cc, subject: c.subject, body: c.body, draft }
    if (c.reply) input.reply = { id: c.reply.id, all: c.reply.all }
    const ok = await run(() => request('mail.send', input))
    if (!ok) return
    const back = c.from === 'mail' && S.mail ? 'mail' : 'inbox'
    S.compose = null
    go(back)
    notify(draft ? 'Draft saved in Drafts' : 'Sent')
  } finally {
    if (S.compose) S.compose.sending = false
    render()
  }
}

// ---------- mailboxes ----------

async function startSignIn(provider) {
  const answer = await run(() => request('account.start', { provider }))
  if (!answer) return
  S.flow = { flowId: answer.flowId, provider, url: answer.url, paste: '' }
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
  if (S.data) S.data = { ...S.data, boxes: S.data.boxes.filter((b) => b.accountId !== id) }
  render()
}

async function saveSetup() {
  const answer = await run(() => request('setup.save', S.setup))
  if (!answer) return
  S.state = answer
  S.setup = { googleClientId: '', googleClientSecret: '', microsoftClientId: '' }
  S.setupOpen = false
  notify('Setup saved')
}

// ---------- the mail body (see mailbody.js) ----------

/** A link in a mail: http(s) opens in the browser, mailto: starts a mail here. */
function onMailLink(href) {
  if (!/^mailto:/i.test(href)) {
    void orca.shell?.openExternal(href)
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

const buildBody = (mail) => mailBody(mail, onMailLink)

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
          h('button', { class: 'icon-btn', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => ((S.error = null), render()) }, icon('x'))
        )
      : null,
    S.notice ? h('div', { class: 'banner ok' }, icon('check'), h('div', { class: 'msg' }, S.notice)) : null
  ]
}

function iconButton(name, title, onclick, opts = {}) {
  return h(
    'button',
    {
      class: `icon-btn${opts.cls ? ` ${opts.cls}` : ''}`,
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

function dot(accountId) {
  return h('span', { class: 'dot', style: `background:${colorOf(accountId)}` })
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
      'button',
      { class: view === S.view ? 'on' : '', onclick: () => setView(view) },
      view === ALL ? h('span', { class: 'dot all' }) : dot(view),
      h('span', { class: 'text' }, h('span', { class: 'label' }, label), sub ? h('span', { class: 'sub' }, sub) : null),
      unreadOf(S.data, view) ? h('span', { class: 'badge' }, String(unreadOf(S.data, view))) : null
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

function mailRow(m) {
  const all = S.view === ALL
  return h(
    'div',
    {
      class: `mail${m.unread ? ' unread' : ''}`,
      key: `m-${m.accountId}-${m.id}`,
      role: 'button',
      tabindex: '0',
      onclick: () => openMail(m),
      onkeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault()
          openMail(m)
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
        h('span', { class: 'from' }, senderName(m.from)),
        m.attachments ? h('span', { class: 'clip', title: 'Has attachments' }, icon('clip')) : null,
        h('span', { class: 'date' }, dateLabel(m.date))
      ),
      h('div', { class: 'subject' }, m.subject || '(no subject)'),
      m.snippet ? h('div', { class: 'snippet' }, m.snippet) : null
    ),
    h(
      'div',
      { class: 'acts' },
      iconButton(m.unread ? 'read' : 'unread', m.unread ? 'Mark as read' : 'Mark as unread', () => setRead(m, m.unread)),
      iconButton('archive', 'Archive', () => archive(m))
    )
  )
}

// ---------- screens ----------

function inboxScreen() {
  const list = accounts()
  const bar = h(
    'div',
    { class: 'bar' },
    switcher(),
    iconButton('refresh', 'Refresh', () => load(true), { disabled: busy(), spin: busy() }),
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
  const mails = mailsOf(S.data, S.view)
  const more = boxes.some((b) => b.next)
  return page([
    bar,
    banners(),
    problems,
    !S.data
      ? [h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })]
      : mails.length === 0
        ? h('div', { class: 'empty' }, 'Inbox zero. Nothing here.')
        : mails.map(mailRow),
    S.data && more
      ? h('button', { class: 'more', key: 'more', disabled: S.loadingMore, onclick: loadMore }, S.loadingMore ? 'Loading…' : 'Load older mail')
      : null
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
  if (!m) return page([h('div', { class: 'bar' }, backButton('Inbox', () => go('inbox')))])
  const account = accountOf(m.accountId)
  const actions = h(
    'div',
    { class: 'actions-bar' },
    h('button', { class: 'btn', disabled: S.mailLoading || busy(), onclick: () => reply(false) }, icon('reply'), 'Reply'),
    h('button', { class: 'btn', disabled: S.mailLoading || busy(), onclick: () => reply(true) }, icon('replyAll'), 'Reply all'),
    h('div', { class: 'spacer' }),
    iconButton('unread', 'Mark as unread', async () => {
      await setRead(m, false)
      go('inbox')
    }),
    iconButton('archive', 'Archive', async () => {
      go('inbox')
      await archive(m)
    })
  )
  return page([
    h('div', { class: 'bar' }, backButton(viewLabel(S.view), () => go('inbox'))),
    banners(),
    h('h1', { class: 'subject' }, m.subject || '(no subject)'),
    h(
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
      account ? h('div', { class: 'meta-line' }, h('span', { class: 'k' }, 'In'), h('span', { class: 'v' }, dot(account.id), account.email)) : null
    ),
    actions,
    S.mailLoading ? [h('div', { class: 'skeleton tall' }), h('div', { class: 'skeleton' })] : S.bodyEl,
    m.files && m.files.length
      ? h(
          'div',
          { class: 'files' },
          h('div', { class: 'k' }, `${m.files.length} attachment${m.files.length > 1 ? 's' : ''} (open the mail in ${providerName(account?.provider)} to download)`),
          m.files.map((f) => h('div', { class: 'file' }, icon('clip'), h('span', { class: 'name' }, f.name), h('span', { class: 'size' }, sizeLabel(f.size))))
        )
      : null
  ])
}

function field(label, key, value, onvalue, opts = {}) {
  const input = h(opts.area ? 'textarea' : 'input', {
    class: opts.area ? 'c-body' : 'c-input',
    key,
    keep: true,
    value,
    placeholder: opts.placeholder,
    'aria-label': label,
    oninput: (e) => {
      onvalue(e.target.value)
      if (opts.area) autoGrow(e.target)
    },
    onkeydown: (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        void send(false)
      }
    }
  })
  if (opts.area) return input
  return h('label', { class: 'c-row' }, h('span', { class: 'k' }, label), input)
}

function composeScreen() {
  const c = S.compose
  if (!c) return page([h('div', { class: 'bar' }, backButton('Inbox', () => go('inbox')))])
  const cancel = () => {
    const back = c.from === 'mail' && S.mail ? 'mail' : 'inbox'
    S.compose = null
    go(back)
  }
  const fromRow = c.reply
    ? h('div', { class: 'c-row' }, h('span', { class: 'k' }, 'From'), h('span', { class: 'v' }, dot(c.accountId), accountOf(c.accountId)?.email ?? ''))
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
        field('To', 'c-to', c.to, (v) => (c.to = v), { placeholder: 'name@example.com, …' }),
        field('Cc', 'c-cc', c.cc, (v) => (c.cc = v)),
        field('Subject', 'c-subject', c.subject, (v) => (c.subject = v)),
        field('Message', 'c-body', c.body, (v) => (c.body = v), { area: true, placeholder: 'Write your message' }),
        c.reply ? h('div', { class: 'hint' }, `${c.reply.who}'s mail is quoted below your text when it goes out.`) : null
      )
    ],
    [
      h('button', { class: 'btn ghost', disabled: c.sending, onclick: () => send(true) }, 'Save as draft'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn primary', disabled: c.sending, title: 'Send (Ctrl/Cmd+Enter)', onclick: () => send(false) }, c.sending ? 'Working…' : 'Send')
    ]
  )
}

function accountsScreen() {
  const st = S.state
  const list = accounts()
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
          dot(a.id),
          h('div', { class: 'text' }, h('div', { class: 'label' }, a.email), h('div', { class: 'sub' }, `${providerName(a.provider)}${a.name ? ` · ${a.name}` : ''}`)),
          h('button', { class: 'btn ghost', onclick: () => ((S.removeArmed = a.id), render()) }, 'Remove')
        )
  )
  const flow = S.flow
    ? h(
        'div',
        { class: 'flow' },
        h('b', {}, `Signing in to ${providerName(S.flow.provider)}…`),
        h('p', {}, 'Allow access in the browser. This page updates by itself when it is done.'),
        h(
          'p',
          { class: 'hint' },
          "If the browser shows \"can't connect\" or \"site can't be reached\", copy the whole address from its address bar and paste it here:"
        ),
        h('input', {
          class: 'field',
          key: 'flow-paste',
          keep: true,
          placeholder: 'http://127.0.0.1:…/?code=…',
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
  const setupField = (label, key, secret) =>
    h(
      'label',
      { class: 'c-row' },
      h('span', { class: 'k wide' }, label),
      h('input', {
        class: 'c-input',
        key: `s-${key}`,
        keep: true,
        type: secret ? 'password' : 'text',
        value: S.setup[key],
        placeholder: 'leave empty to keep',
        oninput: (e) => (S.setup[key] = e.target.value)
      })
    )
  const setupOpen = S.setupOpen || (st && !st.setup.gmail && !st.setup.outlook)
  return page([
    h('div', { class: 'bar' }, backButton('Inbox', () => go('inbox'))),
    h('h1', { class: 'flat' }, 'Mailboxes'),
    banners(),
    rows.length ? rows : h('div', { class: 'hint' }, 'No mailbox yet.'),
    h(
      'div',
      { class: 'row-btns' },
      h('button', { class: 'btn primary', disabled: !st?.setup.gmail || busy(), onclick: () => startSignIn('gmail') }, 'Add Gmail'),
      h('button', { class: 'btn primary', disabled: !st?.setup.outlook || busy(), onclick: () => startSignIn('outlook') }, 'Add Outlook')
    ),
    st && (!st.setup.gmail || !st.setup.outlook)
      ? h('div', { class: 'hint' }, `${[!st.setup.gmail ? 'Gmail' : null, !st.setup.outlook ? 'Outlook' : null].filter(Boolean).join(' and ')} needs the setup below first.`)
      : null,
    flow,
    h(
      'button',
      { class: `section${setupOpen ? ' open' : ''}`, onclick: () => ((S.setupOpen = !setupOpen), render()) },
      icon('chevron'),
      'Setup: OAuth apps',
      st ? h('span', { class: 'num' }, `Google ${st.setup.gmail ? 'ready' : 'missing'} · Microsoft ${st.setup.outlook ? 'ready' : 'missing'}`) : null
    ),
    setupOpen
      ? h(
          'div',
          { class: 'setup' },
          h('p', { class: 'hint' }, 'One time. The README of the plugin has the steps. Ids stay in plugin storage, the Google secret in the keychain.'),
          setupField('Google client ID', 'googleClientId'),
          setupField('Google client secret', 'googleClientSecret', true),
          setupField('Microsoft client ID', 'microsoftClientId'),
          h('div', { class: 'row-btns' }, h('button', { class: 'btn primary', disabled: busy(), onclick: saveSetup }, 'Save'))
        )
      : null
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

function render() {
  const active = document.activeElement
  const key = active && active.dataset ? active.dataset.k : undefined
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null
  const scroll = root.querySelector('[data-k="body"]')?.scrollTop ?? 0
  const where = `${S.screen}|${S.screen === 'mail' ? S.mail?.id : ''}`
  const same = where === lastScreen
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
  root.replaceChildren(next)
  for (const el of root.querySelectorAll('textarea')) autoGrow(el)
  const body = root.querySelector('[data-k="body"]')
  if (body && same) body.scrollTop = scroll
  lastScreen = where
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
  if (S.menu) {
    S.menu = null
    render()
  }
})

// ---------- start ----------

orca.plugin.on('accounts.changed', () => {
  void loadState().then(() => load(false, true))
})
orca.plugin.on('inbox.reloaded', ({ loadedAt }) => {
  if (S.data?.loadedAt !== loadedAt) void load(false, true)
})
orca.plugin.on('mail.changed', (change) => applyChange(change))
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
  request('inbox.load', {}).catch(() => undefined)
}
setInterval(poll, 60_000)
document.addEventListener('visibilitychange', poll)

render()
void loadState().then(() => {
  if (accounts().length) void load()
})
