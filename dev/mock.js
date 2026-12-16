// Stand-in for Orca's frame shell and the plugin worker, for dev/check.mjs only (never shipped:
// the manifest's panel entry is panel/index.html). All people and mails here are made up.
const root = document.documentElement
for (const [k, v] of Object.entries({
  '--orca-background': '#1a1a1a', '--orca-foreground': '#e9e9e9', '--orca-muted': '#242424',
  '--orca-muted-foreground': '#8e8e8e', '--orca-border': '#2b2b2b', '--orca-accent': '#262626',
  '--orca-primary': '#4772fa', '--orca-primary-foreground': '#ffffff', '--orca-popover': '#232323',
  '--orca-destructive': '#e5484d', '--orca-radius': '8px',
  '--orca-font-sans': 'Inter, -apple-system, system-ui, sans-serif'
})) root.style.setProperty(k, v)
const now = Date.now()
const m = (accountId, id, name, email, subject, snippet, ago, unread = false, attachments = false) =>
  ({ accountId, id, threadId: id, from: { name, email }, subject, snippet, date: now - ago * 60_000, unread, attachments })
const G = 'gmail:sam.rivers@example.com', O = 'outlook:sam.rivers@example.org'
const state = {
  accounts: [
    { id: G, provider: 'gmail', appId: 'google-a', email: 'sam.rivers@example.com', name: 'Sam Rivers', storedIn: 'keychain' },
    { id: O, provider: 'outlook', appId: 'microsoft-a', email: 'sam.rivers@example.org', name: 'Sam Rivers', storedIn: 'keychain' }
  ],
  apps: [
    { id: 'google-a', provider: 'gmail', label: 'Personal', clientId: '123456789012-abcdefghijklmnop.apps.googleusercontent.com', hasSecret: true },
    { id: 'google-b', provider: 'gmail', label: 'Acme Workspace', clientId: '987654321098-zyxwvutsrqponmlk.apps.googleusercontent.com', hasSecret: true },
    { id: 'microsoft-a', provider: 'outlook', label: 'Outlook', clientId: '00000000-1111-2222-3333-444444444444', hasSecret: true }
  ]
}
const data = {
  loadedAt: 1,
  boxes: [
    { accountId: G, unread: 2, next: 'p2', error: null, mails: [
      m(G, 'g1', 'Nora Vale', 'nora@acme.test', 'Q1 plan: numbers for Thursday', 'Hi Sam, attached the draft numbers for the Q1 plan. Can you check the second tab before', 12, true, true),
      m(G, 'g2', 'Build Bot', 'bot@ci.test', 'Build #412 passed', 'All 318 checks passed on main.', 95),
      m(G, 'g3', 'Leo Marsh', 'leo@studio.test', 'Re: logo files', 'Here are the logo files in SVG and PNG.', 60 * 26, true)
    ] },
    { accountId: O, unread: 1, next: null, error: null, mails: [
      m(O, 'o1', 'Ivy Chen', 'ivy@north.test', 'Contract review — next steps', 'Thanks for the call today. As agreed, the next steps are', 40, true),
      m(O, 'o2', 'Travel Desk', 'trips@travel.test', 'Your booking is confirmed', 'Booking ref KX29P. Check-in opens 24 hours before departure.', 60 * 50)
    ] }
  ]
}
const full = (row) => ({ ...row, to: [{ name: 'Sam Rivers', email: row.accountId.split(':')[1] }], cc: [], replyTo: [],
  html: row.id === 'g1' ? '<div style="font-family:Arial"><p>Hi Sam,</p><p>attached the draft numbers for the <b>Q1 plan</b>. Can you check the second tab before Thursday?</p><p><a href="https://example.com/sheet">Open the sheet</a></p><img src="https://cdn.test/logo.png" width="120" height="40" alt="Acme"> <img src="cid:sig@acme" width="40" height="40"><script>alert(1)</script><p onclick="x()">Thanks,<br>Nora</p></div>' : null,
  text: row.id === 'g1' ? null : `${row.snippet}\n\nMore at https://example.com/info\n\n— ${row.from.name}`,
  messageId: null, references: null, files: row.attachments ? [{ name: 'q1-plan.xlsx', size: 48211 }, { name: 'whiteboard.png', size: 640 }] : [] })
// A small picture made here (stripes), for the attached whiteboard.png.
const PIC = (() => {
  const c = document.createElement('canvas')
  c.width = 160
  c.height = 100
  const g = c.getContext('2d')
  g.fillStyle = '#4772fa'
  g.fillRect(0, 0, 160, 100)
  g.fillStyle = '#f5c542'
  g.fillRect(20, 20, 70, 50)
  return c.toDataURL('image/png').split(',')[1]
})()
const handlers = {}
/** toread-check: the mock's mailboxes and inbox, to change them as a worker would. */
window.__mock = { state, data }
window.__sent = []
/** keep-check: a worker event, as Orca posts it to the panel. */
window.__emit = (e, payload) => (handlers[e] || []).forEach((fn) => fn(payload))
const THREAD = [
  m(G, 't1', 'Sam Rivers', 'sam.rivers@example.com', 'Q1 plan: numbers for Thursday', 'Nora, can you send the draft numbers?', 60 * 24 * 4),
  m(G, 't2', 'Nora Vale', 'nora@acme.test', 'Re: Q1 plan: numbers for Thursday', 'Sure, by Wednesday.', 60 * 24 * 3),
  m(G, 't3', 'Sam Rivers', 'sam.rivers@example.com', 'Re: Q1 plan: numbers for Thursday', 'Great, thanks.', 60 * 24 * 3 - 30),
  m(G, 't4', 'Ivo Brandt', 'ivo@acme.test', 'Re: Q1 plan: numbers for Thursday', 'Adding the cost lines too.', 60 * 24 * 2, false, true),
  m(G, 't5', 'Nora Vale', 'nora@acme.test', 'Re: Q1 plan: numbers for Thursday', 'Almost there.', 60 * 24, true)
]
const answers = {
  'accounts.list': () => state,
  'inbox.load': (r) => (r && r.since === data.loadedAt ? { boxes: [], loadedAt: data.loadedAt, unchanged: true } : data),
  'inbox.more': () => data,
  'mail.prefetch': () => ({ ok: true }),
  'mail.bodyPiece': () => ({ piece: null }),
  // The conversation of g1 (Q1 plan): five earlier messages, then g1; any other mail is alone.
  'mail.thread': (r) => {
    const row = [...data.boxes, ...answers['sent.load']().boxes].flatMap((b) => b.mails).find((x) => x.id === r.id)
    if (r.id !== 'g1' && !THREAD.some((t) => t.id === r.id)) return { mails: row ? [row] : [] }
    const g1 = data.boxes.flatMap((b) => b.mails).find((x) => x.id === 'g1')
    return { mails: [...THREAD, g1] }
  },
  'mail.open': (r) => {
    const row = [...data.boxes, ...answers['sent.load']().boxes, { mails: THREAD }].flatMap((b) => b.mails).find((x) => x.id === r.id)
    // keep-check: a mail the server does not answer for now (not gone).
    if (r.id === 'slow') throw Object.assign(new Error('The mail server did not answer. Try again.'), { code: 'unavailable' })
    // As the worker: a mail deleted meanwhile is a conflict.
    if (!row) throw Object.assign(new Error('This mail is no longer there.'), { code: 'conflict' })
    return { mail: full(row) }
  },
  'mail.archive': () => ({ ok: true }),
  'mail.setRead': (r) => (((window.__reads ||= []).push(r)), { ok: true }),
  'mail.replyTo': (r) => ({ to: 'Nora Vale <nora@acme.test>', cc: '', subject: 'Re: Q1 plan: numbers for Thursday' }),
  'mail.send': (p) => {
    window.__sent.push(p)
    // keep-check: 'hold' never answers (the worker still sending), 'pending' answers as after 20 s,
    // 'unclear' fails as when the connection broke after the mail left.
    const mode = sessionStorage.getItem('mock.send')
    if (mode === 'hold') return new Promise(() => {})
    if (mode === 'unclear') throw Object.assign(new Error('Maybe sent: The connection broke. Check Sent before you send it again.'), { code: 'unavailable' })
    return mode === 'pending' ? { ok: true, pending: true, sendId: 'send-1' } : { ok: true }
  },
  'app.save': (p) => {
    window.__appSaved = p
    if (!p.id) state.apps.push({ id: `${p.provider}-new`, provider: p.provider, label: p.label, clientId: p.clientId, hasSecret: p.provider === 'outlook' || !!p.clientSecret, ...(p.region ? { region: p.region } : {}) })
    return { ...state, apps: [...state.apps] }
  },
  'sent.load': () => ({
    loadedAt: 2,
    boxes: [
      { accountId: G, unread: null, next: null, error: null, mails: [{ ...m(G, 's1', 'Sam Rivers', 'sam.rivers@example.com', 'Re: Q1 plan: numbers for Thursday', 'Looks good, two notes on tab 2', 30), unread: false, to: [{ name: 'Nora Vale', email: 'nora@acme.test' }, { name: 'Ivo Brandt', email: 'ivo@acme.test' }, { name: '', email: 'team@acme.test' }] }] },
      { accountId: O, unread: null, next: 'p2', error: null, mails: [{ ...m(O, 's2', 'Sam Rivers', 'sam.rivers@example.org', 'Invoice 2041', 'Attached the invoice', 60 * 5), unread: false, to: [{ name: 'Accounts', email: 'billing@north.test' }] }] }
    ]
  }),
  'sent.more': (r) => ({ loadedAt: 2, only: r.accountId, boxes: [{ accountId: r.accountId, unread: null, next: null, error: null, mails: [] }] }),
  'clipboard.copy': (p) => { window.__copied = p.text; return { ok: true } },
  // copy-check: each ask with Orca's options; sessionStorage 'mock.copy' = 'textOnly' or 'fail'.
  'mail.copy': async (p, options) => {
    ;(window.__copies ||= []).push({ ...p, timeoutMs: options?.timeoutMs })
    await new Promise((r) => setTimeout(r, 300))
    const mode = sessionStorage.getItem('mock.copy')
    if (mode === 'fail') throw Object.assign(new Error('No clipboard here.'), { code: 'unavailable' })
    if (mode === 'textOnly') return { files: 0, skipped: 0, textOnly: true }
    return p.id === 'g1' ? { files: 2, skipped: 0, textOnly: false } : { files: 0, skipped: 0, textOnly: false }
  },
  'app.remove': () => state,
  // The mailboxes' own search: here, one older mail that is not in the loaded rows.
  'mail.search': async (r) => {
    await new Promise((res) => setTimeout(res, 120))
    const old = m(G, 'g-old', 'Nora Vale', 'nora@acme.test', 'Q1 plan: first draft', 'The very first numbers', 60 * 24 * 40)
    return { results: /plan|nora/i.test(r.query) ? [old] : [], failed: [] }
  },
  'account.notify': (r) => { const a = state.accounts.find((x) => x.id === r.accountId); if (r.on) a.notify = true; else delete a.notify; return state },
  'notify.pending': () => ({ target: null }),
  // A 2x2 blue PNG for every image, after a short wait as a real download would take.
  // Attachments: the spreadsheet as bytes, the picture as a PNG; each in one piece.
  'mail.file': ({ index }) => ((window.__fileAsks = (window.__fileAsks || 0) + 1), index === 1 ? { name: 'whiteboard.png', type: 'image/png', image: 'image/png', size: 640, pieces: 1 } : { name: 'q1-plan.xlsx', type: 'application/vnd.ms-excel', image: null, size: 5, pieces: 1 }),
  'mail.filePiece': ({ index }) => ({ data: index === 1 ? PIC : btoa('a,b,c') }),
  'mail.image': async () => { await new Promise((r) => setTimeout(r, 50)); return { data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNkYPjPwMDAxMAAAA0eAQOaQ5ToAAAAAElFTkSuQmCC' } },
  'applemail.accounts': () => ({ accounts: [{ name: 'Outlook', emails: ['sam.rivers@example.net'], enabled: true }, { name: 'iCloud', emails: ['sam@example.icloud.test'], enabled: false }] }),
  'applemail.add': (r) => { state.accounts.push({ id: 'applemail:' + r.email, provider: 'applemail', appId: '', email: r.email, name: '', mailAccount: r.name, storedIn: 'storage' }); return state },
  'people.suggest': (q) => {
    const all = [{ name: 'Nora Vale', email: 'nora@acme.test' }, { name: 'Nora Quist', email: 'n.quist@north.test' }, { name: '', email: 'noreen@studio.test' }]
    const hits = all.filter((p) => (p.name + ' ' + p.email).toLowerCase().includes(q.query.toLowerCase()))
    return { people: q.remote ? hits : hits.slice(0, 1) }
  },
  'account.color': (r) => { const a = state.accounts.find((x) => x.id === r.accountId); if (r.color) a.color = r.color; else delete a.color; return state },
  'account.start': () => ({ flowId: 'f1', url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' }),
  'account.finish': () => state,
  'account.remove': () => state
}
window.orca = {
  plugin: {
    request: async (name, input, options) => {
      // As Orca: the input must be plain JSON, no field set to undefined.
      const json = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v) || (Array.isArray(v) ? v.every(json) : typeof v === 'object' && Object.values(v).every(json))
      if (input !== undefined && !json(input)) throw Object.assign(new Error('input: Invalid input'), { code: 'invalid_params' })
      await new Promise((r) => setTimeout(r, 20))
      return answers[name](input, options)
    },
    on: (e, fn) => { (handlers[e] ||= []).push(fn); return { dispose() {} } }
  },
  // The plugin's storage (panel/keep.js keeps the panel's state there). In the page's
  // sessionStorage, so it outlives a reload as Orca's outlives a closed panel.
  storage: {
    // keep-check: sessionStorage 'mock.keptFails' = how many reads of the panel's kept state fail first.
    // 'mock.keptDelay' = ms the next read of it waits before it answers (a slow storage), once.
    get: async (key) => {
      const delay = Number(sessionStorage.getItem('mock.keptDelay') || 0)
      if (key === 'panel.kept' && delay > 0) {
        sessionStorage.removeItem('mock.keptDelay')
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
      const fails = Number(sessionStorage.getItem('mock.keptFails') || 0)
      if (key === 'panel.kept' && fails > 0) {
        sessionStorage.setItem('mock.keptFails', String(fails - 1))
        throw new Error('storage not ready')
      }
      const v = sessionStorage.getItem('mock.' + key)
      return v === null ? null : JSON.parse(v)
    },
    set: async (key, value) => { sessionStorage.setItem('mock.' + key, JSON.stringify(value)) },
    delete: async (key) => { sessionStorage.removeItem('mock.' + key) }
  },
  shell: { openExternal: async (url) => { window.__opened = url; return { opened: true } } },
  files: { saveAs: async (o) => { window.__saved = { name: o.suggestedName, size: o.data.byteLength }; return { saved: true } } }
}
