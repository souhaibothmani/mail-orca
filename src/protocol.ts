// The panel <-> worker contract, declared once: panel/app.js and src/worker.ts both follow it.
export {}

declare module 'orca' {
  interface PluginRequests {
    /** The connected mailboxes and the login apps. */
    'accounts.list': { output: AccountsState }
    /**
     * Adds a login app (Google Cloud, Microsoft Entra or Zoho API console), or changes one (`id`). On a change,
     * an empty client ID or secret keeps the old one.
     */
    'app.save': { input: AppInput; output: AccountsState }
    /** Apple Mail's accounts on this Mac (Mail asks once for permission to be controlled). */
    'applemail.accounts': { output: { accounts: AppleMailAccount[] } }
    /** Adds one Apple Mail account, with the address it sends from. */
    'applemail.add': { input: { name: string; email: string }; output: AccountsState }
    /** Removes a login app that no mailbox uses. */
    'app.remove': { input: { appId: string }; output: AccountsState }
    /**
     * Starts a sign-in with one login app: answers the URL to open in the browser. The worker waits
     * on a local port for the browser to come back; `account.finish` takes the address by hand.
     */
    'account.start': { input: { appId: string }; output: { flowId: string; url: string } }
    /** Finishes a sign-in with the address the browser landed on (`http://127.0.0.1:…/?code=…`). */
    'account.finish': { input: { flowId: string; redirect: string }; output: AccountsState }
    /** Forgets a mailbox: its token and its kept inbox. */
    'account.remove': { input: { accountId: string }; output: AccountsState }
    /** The inboxes. Answers the kept copy at once; an old one reloads behind it (`inbox.reloaded`). */
    /** `since`: the panel's `loadedAt`; when the copy is the same, the answer is only `unchanged` (no rows). */
    'inbox.load': { input: { fresh?: boolean; since?: number }; output: InboxData & { unchanged?: true } }
    /** The next page of one mailbox's inbox, older than what is shown. */
    /** `only`: the answer holds just that mailbox, to put in place of the panel's; else the whole inbox. */
    'inbox.more': { input: { accountId: string }; output: InboxData & { only?: string } }
    /** Every mailbox's Sent folder, first page (kept a minute unless `fresh`); a mailbox that fails has its `error`. */
    'sent.load': { input: { fresh?: boolean }; output: InboxData }
    /** The next page of one mailbox's Sent folder. */
    'sent.more': { input: { accountId: string }; output: InboxData & { only: string } }
    /** One message in full. Marks it read. */
    /** A body over one answer comes empty, with `body`: the panel joins its pieces (`mail.bodyPiece`). */
    /** `unread`: the panel's row shows it unread, so it is marked read even if the worker's copy says not. */
    'mail.open': { input: MailRef & { unread?: boolean }; output: { mail: MailFull; body?: { field: 'html' | 'text'; pieces: number } } }
    'mail.bodyPiece': { input: MailRef & { field: 'html' | 'text'; index: number }; output: { piece: string | null } }
    /** Reads these unread mails ahead (Gmail and Outlook), so they open at once. Answers at once. */
    'mail.prefetch': { input: { mails: MailRef[] }; output: { ok: true } }
    'mail.archive': { input: MailRef; output: { ok: true } }
    'mail.setRead': { input: MailRef & { read: boolean }; output: { ok: true } }
    /** A reply's first To, Cc and Subject; `all` also answers everyone else on the mail. */
    'mail.replyTo': { input: MailRef & { all: boolean }; output: { to: string; cc: string; subject: string } }
    /**
     * People to suggest in To and Cc for what is typed. `remote: false` answers from the people
     * already seen, at once; `remote: true` also asks the mailbox's own search (slower).
     */
    'people.suggest': { input: { accountId: string; query: string; remote: boolean; exclude: string[] }; output: { people: Person[] } }
    /** Notifications of new mail for one mailbox: on or off (off by default). */
    'account.notify': { input: { accountId: string; on: boolean }; output: AccountsState }
    /** The mail a notification pointed at, when it was shown without a click target. Once. */
    'notify.pending': { output: { target: NotifyTarget | null } }
    /** The colour of a mailbox's dot; null goes back to the automatic one. */
    'account.color': { input: { accountId: string; color: string | null }; output: AccountsState }
    /**
     * One image of an open mail, as a data: URL the panel can show (its frame has no network):
     * an http(s) address the worker downloads, or a cid: image inside the mail. null = not shown.
     */
    'mail.image': { input: MailRef & { src: string }; output: { data: string | null; pieces?: number; later?: boolean } }
    'link.orca': { input: { url: string }; output: { ok: true } }
    /** The conversation of a mail, oldest first, the mail itself included: rows only, no bodies. */
    'mail.thread': { input: MailRef; output: { mails: MailSummary[] } }
    /**
     * The whole conversation on the clipboard, oldest first: each message's people, date, file
     * names and own words as text; on macOS the conversation's attached files too, each once (at
     * most 20 and 100 MB; `skipped`: copied by name only). `textOnly`: the mail has files but only the text went
     * (not macOS, or the Mac refused). The panel waits up to 120 s; the worker answers within 100 s.
     */
    'mail.copy': { input: MailRef & { textOnly?: boolean }; output: { files: number; skipped: number; textOnly: boolean } }
    /** Puts text on this machine's clipboard (the panel frame may have no clipboard of its own). */
    'clipboard.copy': { input: { text: string }; output: { ok: true } }
    'mail.imagePiece': { input: MailRef & { src: string; index: number }; output: { piece: string | null } }
    /** An attached file (the `index`-th of `MailFull.files`): ready with its pieces, still on its way, or gone. */
    'mail.file': {
      input: MailRef & { index: number }
      output: { wait: true } | { missing: true } | { name: string; type: string; image: string | null; size: number; pieces: number }
    }
    'mail.filePiece': { input: MailRef & { index: number; piece: number }; output: { data: string | null } }
    /**
     * Search across mailboxes (`all`, or one): each mailbox's own search, every folder (Apple Mail:
     * its Inbox). `failed`: the mailboxes that did not answer in time or refused.
     */
    'mail.search': { input: { query: string; view: string }; output: { results: MailSummary[]; failed: string[] } }
    /** Sends now, or saves in the mailbox's real Drafts folder (`draft: true`). */
    /** `pending`: still on its way after 20 s; `mail.sent` or `mail.failed` (with the mail) follows. */
    'mail.send': { input: Outgoing; output: { ok: true; pending?: boolean; sendId?: string } }
  }
  interface PluginPanelEvents {
    'accounts.changed': { at: number }
    /** A reload landed; panels ask `inbox.load` for it (a post is capped at 256 KiB). */
    'inbox.reloaded': { loadedAt: number }
    /** A "Load older mail" page joined the rows after its answer gave up: panels take the whole copy. */
    'inbox.grew': { accountId: string }
    /** A message left the inbox (archived) or changed (read state) here or in another panel. */
    'mail.changed': { accountId: string; id: string; archived?: boolean; unread?: boolean }
    /** An archive or read change that answered before it finished failed later: undo it in the rows. */
    /** For a send: its `sendId`, the mail itself, and `maybeSent` when it may have gone out anyway. */
    'mail.failed': { accountId: string; id: string; action: 'archive' | 'read' | 'send'; error: string; outgoing?: Outgoing; sendId?: string; maybeSent?: boolean }
    /** A mail that was still on its way when mail.send answered has gone out (to the panel that sent it). */
    'mail.sent': { accountId: string; draft: boolean; sendId: string }
    /** A notification was clicked: open what it points at. */
    'notify.open': { target: NotifyTarget }
    /** A sign-in that the worker finished by itself, or that failed. */
    'account.flow': { flowId: string; ok: boolean; error?: string }
  }
}

/** applemail: an account of Apple Mail on the Mac that runs Orca, driven through Mail itself. */
export type Provider = 'gmail' | 'outlook' | 'zoho' | 'applemail'

export type Account = {
  /** provider + ':' + email, e.g. gmail:me@gmail.com. */
  id: string
  provider: Provider
  /** The login app it signed in with; its tokens renew only through that app. */
  appId: string
  email: string
  name: string
  storedIn: 'keychain' | 'storage'
  /** The colour you chose for its dot (#rrggbb); absent = the automatic one. */
  color?: string
  /** Apple Mail only: the account's name in Mail. */
  mailAccount?: string
  /** New mail of this mailbox shows a notification. */
  notify?: boolean
  /** Zoho only: its data centre (e.g. "zoho.eu") and its account id in Zoho Mail. */
  region?: string
  zohoAccountId?: string
}

/** Where a notification leads: a mail, or a mailbox's inbox (several new mails). */
export type NotifyTarget = { accountId: string; id?: string }

/** An account of Apple Mail, to add as a mailbox. */
export type AppleMailAccount = { name: string; emails: string[]; enabled: boolean }

/** A login app as the panel sees it: never the secret. */
export type LoginApp = {
  id: string
  provider: Exclude<Provider, 'applemail'>
  /** The name you gave it, e.g. "Personal" or "Acme Workspace". */
  label: string
  clientId: string
  /** Google and Zoho need a secret; Microsoft does not. */
  hasSecret: boolean
  /** Zoho only: the data centre where the app was made, e.g. "zoho.eu". */
  region?: string
}

export type AccountsState = {
  accounts: Account[]
  apps: LoginApp[]
}

export type AppInput = { id?: string; provider: Exclude<Provider, 'applemail'>; label: string; clientId: string; clientSecret?: string; region?: string }

export type Person = { name: string; email: string }

/** One row of an inbox. */
export type MailSummary = {
  accountId: string
  id: string
  threadId: string
  from: Person
  subject: string
  snippet: string
  /** ms since epoch. */
  date: number
  unread: boolean
  attachments: boolean
  /** Who it went to: rows of the Sent folder (and where the provider gives it). */
  to?: Person[]
  /** Sent rows: recipients left out of `to` (it keeps 5). */
  toMore?: number
}

export type MailFull = MailSummary & {
  to: Person[]
  cc: Person[]
  replyTo: Person[]
  /** One of the two; HTML wins when the mail has it. */
  html: string | null
  text: string | null
  /** For replies: Message-ID and References of this mail (Gmail threads by them). */
  messageId: string | null
  references: string | null
  /** `cid`: the file's Content-ID, when it has one: an HTML body that names it shows it inline. */
  files: { name: string; size: number; cid?: string }[]
}

export type InboxBox = {
  accountId: string
  mails: MailSummary[]
  /** Unread in the whole inbox, as the provider counts it; null when unknown. */
  unread: number | null
  /** Where the next page starts; null at the end. */
  next: string | null
  /** The last error of this mailbox's reload, shown on its row; null when it loaded. */
  error: string | null
  /** When older pages were last loaded ("Load older mail"); they stay 10 min after it. */
  moreAt?: number | null
  /** No more older rows fit in one answer: the panel points to search for older mail. */
  full?: boolean
}

export type InboxData = { boxes: InboxBox[]; loadedAt: number }

export type MailRef = { accountId: string; id: string }

export type Outgoing = {
  accountId: string
  to: string
  cc: string
  subject: string
  /** Plain text, typed in the panel. */
  body: string
  draft: boolean
  /** A reply: the mail it answers. `all` also answers everyone else on it. */
  reply?: { id: string; all: boolean }
}
