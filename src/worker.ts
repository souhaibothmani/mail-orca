// The plugin's worker: the only part that talks to Google and Microsoft (panel frames have no
// network). Orca starts it on the panel's first request; it is a plain Node process, so an
// unhandled rejection stops it: every promise started here ends in a catch.
import type { OrcaWorkerApi } from 'orca/worker'
import { idClaims, exchange, fail, codeFrom, listen, makeFlow, refresh as refreshTokens } from './oauth'
import type { Flow, Listener, OAuthApp, Tokens } from './oauth'
import { formatPerson, replyRecipients, replySubject, splitRecipients } from './mime'
import { call, gmail, outlook } from './providers'
import type { MailApi } from './providers'
import type {
  Account,
  AccountsState,
  InboxBox,
  InboxData,
  MailSummary,
  Outgoing,
  Provider,
  SetupInput
} from './protocol'

const ACCOUNTS_KEY = 'accounts'
const SETUP_KEY = 'setup'
const GOOGLE_SECRET_KEY = 'google.secret'
const INBOX_KEY = 'inbox'
const tokenKey = (accountId: string) => `token.${accountId}`

/** A copy younger than this answers alone; an older one answers too, with a reload behind it. */
const CACHE_MS = 30_000
/** Background reloads start at most this often, whatever the number of panels. */
const BACKGROUND_MS = 55_000
/** After a failed background reload, wait 1, 2, then 5 min. */
const BACKOFF_MS = [60_000, 120_000, 300_000]
/** Mails kept per mailbox, so the kept copy stays small (a panel answer is capped at 1 MiB). */
const KEPT_PER_BOX = 200
/** How long rows from "Load older mail" stay after a reload. */
const OLDER_KEPT_MS = 10 * 60_000

type Fail = Error & { code?: string; status?: number }
type Setup = { googleClientId: string; microsoftClientId: string }

function isInbox(value: unknown): value is InboxData {
  const d = value as InboxData | null
  return !!d && typeof d === 'object' && Array.isArray(d.boxes) && typeof d.loadedAt === 'number'
}

/** Where secrets live: the OS keychain when Orca has one, else the plugin's own storage. */
async function useKeychain(orca: OrcaWorkerApi): Promise<boolean> {
  try {
    const { status } = await orca.host.call('secrets.protection')
    return status === 'os-keyring'
  } catch {
    return false
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const log = (m: string) => orca.log(m)

  // ---------- secrets, setup, accounts ----------

  async function putSecret(key: string, value: string): Promise<'keychain' | 'storage'> {
    if (await useKeychain(orca)) {
      await orca.secrets.set(key, value)
      await orca.storage.delete(key)
      return 'keychain'
    }
    await orca.storage.set(key, value)
    return 'storage'
  }

  async function getSecret(key: string): Promise<string | null> {
    if (await useKeychain(orca)) {
      const v = await orca.secrets.get(key)
      if (v) return v
    }
    const s = await orca.storage.get(key)
    return typeof s === 'string' && s ? s : null
  }

  async function dropSecret(key: string): Promise<void> {
    if (await useKeychain(orca)) await orca.secrets.delete(key).catch(() => undefined)
    await orca.storage.delete(key)
  }

  async function setup(): Promise<Setup> {
    const s = (await orca.storage.get(SETUP_KEY)) as Partial<Setup> | null
    return { googleClientId: s?.googleClientId ?? '', microsoftClientId: s?.microsoftClientId ?? '' }
  }

  async function app(provider: Provider): Promise<OAuthApp> {
    const s = await setup()
    if (provider === 'gmail') {
      const secret = await getSecret(GOOGLE_SECRET_KEY)
      if (!s.googleClientId || !secret) throw fail('invalid_params', 'Set up the Google app first (Accounts → Setup).')
      return { clientId: s.googleClientId, clientSecret: secret }
    }
    if (!s.microsoftClientId) throw fail('invalid_params', 'Set up the Microsoft app first (Accounts → Setup).')
    return { clientId: s.microsoftClientId }
  }

  async function accounts(): Promise<Account[]> {
    const v = await orca.storage.get(ACCOUNTS_KEY)
    return Array.isArray(v) ? (v as unknown as Account[]) : []
  }

  async function state(): Promise<AccountsState> {
    const s = await setup()
    return {
      accounts: await accounts(),
      setup: { gmail: !!s.googleClientId && !!(await getSecret(GOOGLE_SECRET_KEY)), outlook: !!s.microsoftClientId }
    }
  }

  // ---------- access tokens ----------

  /** Access tokens live in memory only; the refresh token is the secret that is kept. */
  const access = new Map<string, Tokens>()
  const renewing = new Map<string, Promise<string>>()

  async function accountOf(accountId: string): Promise<Account> {
    const a = (await accounts()).find((x) => x.id === accountId)
    if (!a) throw fail('conflict', 'This mailbox is no longer connected.')
    return a
  }

  /** A valid access token; renews it a minute before it ends. One renewal at a time per mailbox. */
  async function tokenFor(account: Account, force = false): Promise<string> {
    const t = access.get(account.id)
    if (!force && t && t.expiresAt - 60_000 > Date.now()) return t.access
    let pending = renewing.get(account.id)
    if (!pending) {
      pending = (async () => {
        const saved = await getSecret(tokenKey(account.id))
        if (!saved) throw fail('not_permitted', `${account.email}: sign in again.`)
        let fresh: Tokens
        try {
          fresh = await refreshTokens(account.provider, await app(account.provider), saved)
        } catch (e) {
          if ((e as Fail).code === 'not_permitted') throw fail('not_permitted', `${account.email}: access ended. Remove it and add it again.`)
          throw e
        }
        // Removed while this renewal was on its way: keep nothing of it.
        if (!(await accounts()).some((a) => a.id === account.id)) throw fail('conflict', 'This mailbox is no longer connected.')
        access.set(account.id, fresh)
        // Microsoft sends a new refresh token each time; keep the newest.
        if (fresh.refresh && fresh.refresh !== saved) await putSecret(tokenKey(account.id), fresh.refresh)
        return fresh.access
      })().finally(() => renewing.delete(account.id))
      renewing.set(account.id, pending)
    }
    return pending
  }

  function apiFor(account: Account): MailApi {
    const http = async <T>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<T> => {
      try {
        return await call<T>(await tokenFor(account), method, url, body, headers)
      } catch (e) {
        if ((e as Fail).code !== 'expired') throw e
        return call<T>(await tokenFor(account, true), method, url, body, headers)
      }
    }
    const me = { name: account.name, email: account.email }
    return account.provider === 'gmail' ? gmail(account.id, me, http) : outlook(account.id, http)
  }

  // ---------- sign-in ----------

  type Pending = { flow: Flow; app: OAuthApp; listener: Listener | null; finishing: Promise<AccountsState> | null }
  const flows = new Map<string, Pending>()

  async function finish(flowId: string, redirect: string): Promise<AccountsState> {
    const p = flows.get(flowId)
    if (!p) throw fail('conflict', 'This sign-in ended. Start again.')
    // The browser and a paste can both arrive: one finish runs, the other waits for it. A failed
    // one frees the flow, so a second paste can try again.
    if (!p.finishing) {
      const run = connectWith(p, redirect)
      p.finishing = run
      run.then(
        () => {
          p.listener?.close()
          flows.delete(flowId)
          orca.panels.post('account.flow', { flowId, ok: true })
        },
        (e: Error) => {
          if (p.finishing === run) p.finishing = null
          orca.panels.post('account.flow', { flowId, ok: false, error: e.message })
        }
      )
    }
    return p.finishing
  }

  async function connectWith(p: Pending, redirect: string): Promise<AccountsState> {
    const code = codeFrom(p.flow, redirect)
    const tokens = await exchange(p.flow, p.app, code)
    if (!tokens.refresh)
      throw fail('action_failed', 'The sign-in gave no refresh token. Remove the app access in your account settings, then add the mailbox again.')
    let who = idClaims(tokens.idToken)
    if (!who && p.flow.provider === 'outlook') {
      const me = await call<{ mail?: string; userPrincipalName?: string; displayName?: string }>(
        tokens.access,
        'GET',
        'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName'
      )
      who = { email: me.mail ?? me.userPrincipalName ?? '', name: me.displayName ?? '' }
    }
    if (!who?.email) throw fail('action_failed', 'The sign-in did not say which mailbox it is.')
    const id = `${p.flow.provider}:${who.email.toLowerCase()}`
    const storedIn = await putSecret(tokenKey(id), tokens.refresh)
    access.set(id, tokens)
    const account: Account = { id, provider: p.flow.provider, email: who.email, name: who.name, storedIn }
    const list = (await accounts()).filter((a) => a.id !== id)
    await orca.storage.set(ACCOUNTS_KEY, [...list, account] as unknown as never)
    orca.panels.post('accounts.changed', { at: Date.now() })
    log(`connected ${id}, token kept in ${storedIn}`)
    // Its inbox comes now, not at the next background turn.
    refreshInbox().catch((e: Error) => log(`reload after connect: ${e.message}`))
    return state()
  }

  orca.panels.handle('accounts.list', () => state())

  orca.panels.handle('setup.save', async (input: SetupInput) => {
    const s = await setup()
    const next: Setup = {
      googleClientId: input.googleClientId?.trim() || s.googleClientId,
      microsoftClientId: input.microsoftClientId?.trim() || s.microsoftClientId
    }
    await orca.storage.set(SETUP_KEY, next as unknown as never)
    if (input.googleClientSecret?.trim()) await putSecret(GOOGLE_SECRET_KEY, input.googleClientSecret.trim())
    return state()
  })

  orca.panels.handle('account.start', async ({ provider }) => {
    const oauthApp = await app(provider)
    // One sign-in at a time is enough; an old one stops listening.
    for (const [id, p] of flows) {
      p.listener?.close()
      flows.delete(id)
    }
    let flowId = ''
    let state = ''
    const listener = await listen(
      async (url) => {
        try {
          await finish(flowId, url)
          return null
        } catch (e) {
          return (e as Error).message
        }
      },
      log,
      (params) => state !== '' && params.get('state') === state
    )
    // No local server: any free-looking port; the browser will not reach it and the panel pastes.
    const flow = makeFlow(provider, oauthApp, listener?.port ?? 53682)
    flowId = flow.id
    state = flow.state
    flows.set(flow.id, { flow, app: oauthApp, listener, finishing: null })
    return { flowId: flow.id, url: flow.url }
  })

  orca.panels.handle('account.finish', ({ flowId, redirect }) => finish(flowId, redirect))

  orca.panels.handle('account.remove', async ({ accountId }) => {
    await hydrate()
    await dropSecret(tokenKey(accountId))
    access.delete(accountId)
    await orca.storage.set(ACCOUNTS_KEY, (await accounts()).filter((a) => a.id !== accountId) as unknown as never)
    if (inbox) {
      inbox = { ...inbox, boxes: inbox.boxes.filter((b) => b.accountId !== accountId) }
      void persist()
    }
    during?.removed.add(accountId)
    orca.panels.post('accounts.changed', { at: Date.now() })
    orca.panels.post('inbox.reloaded', { loadedAt: inbox?.loadedAt ?? 0 })
    return state()
  })

  // ---------- the kept inbox ----------

  let inbox: InboxData | null = null
  let hydrated: Promise<void> | null = null
  function hydrate(): Promise<void> {
    hydrated ??= orca.storage
      .get(INBOX_KEY)
      .then((v) => {
        if (!inbox && isInbox(v)) inbox = v
      })
      .catch((e: Error) => log(`kept inbox not read: ${e.message}`))
    return hydrated
  }

  let writing: Promise<unknown> = Promise.resolve()
  function persist(): Promise<unknown> {
    writing = writing
      .then(() => (inbox ? orca.storage.set(INBOX_KEY, inbox as unknown as never) : orca.storage.delete(INBOX_KEY)))
      .catch((e: Error) => log(`inbox not kept: ${e.message}`))
    return writing
  }

  /** Changes made here while a reload is on its way; put back on top of its answer. */
  type Changes = { archived: Set<string>; read: Map<string, boolean>; removed: Set<string> }
  let during: Changes | null = null
  const key = (accountId: string, id: string) => `${accountId}\n${id}`

  let loading: Promise<InboxData> | null = null
  let nextBackground = 0
  let failures = 0

  function applyChanges(data: InboxData, c: Changes): InboxData {
    return {
      ...data,
      boxes: data.boxes
        .filter((b) => !c.removed.has(b.accountId))
        .map((b) => ({
          ...b,
          mails: b.mails
            .filter((m) => !c.archived.has(key(m.accountId, m.id)))
            .map((m) => {
              const r = c.read.get(key(m.accountId, m.id))
              return r === undefined ? m : { ...m, unread: !r }
            })
        }))
    }
  }

  async function loadBox(account: Account, before: InboxBox | undefined): Promise<InboxBox> {
    const api = apiFor(account)
    try {
      const known = new Map((before?.mails ?? []).map((m) => [m.id, m] as const))
      const [page, unread] = await Promise.all([api.list(null, known), api.unread().catch(() => null)])
      // Older pages loaded with "Load older mail" stay below the fresh first page for a while (a
      // reload reads only the first page, so they are not kept in step for long).
      const oldest = page.mails.length ? Math.min(...page.mails.map((m) => m.date)) : Infinity
      const seen = new Set(page.mails.map((m) => m.id))
      const recent = before?.moreAt != null && Date.now() - before.moreAt < OLDER_KEPT_MS
      const older = recent && page.next ? (before?.mails ?? []).filter((m) => m.date < oldest && !seen.has(m.id)) : []
      const next = older.length ? (before?.next ?? null) : page.next
      return {
        accountId: account.id,
        mails: [...page.mails, ...older].slice(0, KEPT_PER_BOX),
        unread,
        next,
        error: null,
        moreAt: older.length ? (before?.moreAt ?? null) : null
      }
    } catch (e) {
      log(`${account.id}: ${(e as Error).message}`)
      // The old rows stay, with the reason on the mailbox.
      return { accountId: account.id, mails: before?.mails ?? [], unread: before?.unread ?? null, next: before?.next ?? null, error: (e as Error).message }
    }
  }

  /** Every mailbox's first page, in parallel. A mailbox that fails keeps its old rows. */
  function refreshInbox(): Promise<InboxData> {
    if (loading) return loading
    const changes: Changes = { archived: new Set(), read: new Map(), removed: new Set() }
    during = changes
    // Read in `finally` only, after the first await: by then it holds this very reload.
    let mine: Promise<InboxData> | undefined
    mine = (async () => {
      try {
        await hydrate()
        const list = await accounts()
        const boxes = await Promise.all(list.map((a) => loadBox(a, inbox?.boxes.find((b) => b.accountId === a.id))))
        inbox = applyChanges({ boxes, loadedAt: Date.now() }, changes)
        failures = 0
        nextBackground = Date.now() + BACKGROUND_MS
        void persist()
        orca.panels.post('inbox.reloaded', { loadedAt: inbox.loadedAt })
        return inbox
      } finally {
        if (during === changes) during = null
        if (loading === mine) loading = null
      }
    })()
    loading = mine
    return loading
  }

  /** A reload behind the kept copy: one at a time for every panel, slower after failures. */
  function background(): void {
    if (loading || Date.now() < nextBackground) return
    nextBackground = Date.now() + BACKGROUND_MS
    refreshInbox()
      .then((data) => {
        // Every mailbox failing (no network) counts as a failure, for the backoff.
        if (data.boxes.length && data.boxes.every((b) => b.error)) {
          nextBackground = Date.now() + BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]
          failures += 1
        }
      })
      .catch((e: Error) => {
        nextBackground = Date.now() + BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]
        failures += 1
        log(`background reload failed: ${e.message}`)
      })
  }

  /** Changes the kept rows of one mail and tells every panel. */
  function changeMail(accountId: string, id: string, change: { archived?: boolean; unread?: boolean }): void {
    const k = key(accountId, id)
    if (change.archived) during?.archived.add(k)
    if (change.unread !== undefined) during?.read.set(k, !change.unread)
    if (inbox) {
      inbox = {
        ...inbox,
        boxes: inbox.boxes.map((b) => {
          if (b.accountId !== accountId) return b
          const was = b.mails.find((m) => m.id === id)
          const mails = change.archived
            ? b.mails.filter((m) => m.id !== id)
            : b.mails.map((m) => (m.id === id && change.unread !== undefined ? { ...m, unread: change.unread } : m))
          // Keep the mailbox's unread count in step with what happened here.
          let unread = b.unread
          if (unread !== null && was?.unread && (change.archived || change.unread === false)) unread = Math.max(0, unread - 1)
          if (unread !== null && was && !was.unread && change.unread === true) unread += 1
          return { ...b, mails, unread }
        })
      }
      void persist()
    }
    orca.panels.post('mail.changed', { accountId, id, ...change })
  }

  orca.panels.handle('inbox.load', async ({ fresh }) => {
    await hydrate()
    if (fresh || !inbox) return refreshInbox()
    // A mailbox added or removed since the copy was made: reload now.
    const ids = (await accounts()).map((a) => a.id).sort().join(',')
    if (ids !== inbox.boxes.map((b) => b.accountId).sort().join(',')) return refreshInbox()
    if (Date.now() - inbox.loadedAt >= CACHE_MS) background()
    return inbox
  })

  orca.panels.handle('inbox.more', async ({ accountId }) => {
    await hydrate()
    const account = await accountOf(accountId)
    const box = inbox?.boxes.find((b) => b.accountId === accountId)
    if (!inbox || !box?.next) return inbox ?? refreshInbox()
    const page = await apiFor(account).list(box.next, new Map())
    // Read the box again: a reload, an archive or a removal may have landed meanwhile.
    const now = inbox?.boxes.find((b) => b.accountId === accountId)
    if (!inbox || !now) return inbox ?? refreshInbox()
    // A reload moved the box meanwhile: this page may not follow its rows any more.
    if (now.next !== box.next) return inbox
    const seen = new Set(now.mails.map((m) => m.id))
    const mails: MailSummary[] = [...now.mails, ...page.mails.filter((m) => !seen.has(m.id))].slice(0, KEPT_PER_BOX)
    inbox = {
      ...inbox,
      boxes: inbox.boxes.map((b) => (b.accountId === accountId ? { ...b, mails, next: page.next, moreAt: Date.now() } : b))
    }
    void persist()
    return inbox
  })

  /** A mail gone at the provider (moved or deleted elsewhere) leaves the rows too. */
  async function onMail<T>(accountId: string, id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (e) {
      if ((e as Fail).status === 404) changeMail(accountId, id, { archived: true })
      throw e
    }
  }

  orca.panels.handle('mail.open', async ({ accountId, id }) => {
    const api = apiFor(await accountOf(accountId))
    const mail = await onMail(accountId, id, () => api.get(id))
    if (mail.unread) {
      // Opening marks it read, as mail apps do. The mail shows even if this call fails.
      api
        .setRead(id, true)
        .then(() => changeMail(accountId, id, { unread: false }))
        .catch((e: Error) => log(`mark read failed: ${e.message}`))
    }
    return { mail: { ...mail, unread: false } }
  })

  orca.panels.handle('mail.archive', async ({ accountId, id }) => {
    const api = apiFor(await accountOf(accountId))
    await onMail(accountId, id, () => api.archive(id))
    changeMail(accountId, id, { archived: true })
    return { ok: true as const }
  })

  orca.panels.handle('mail.setRead', async ({ accountId, id, read }) => {
    const api = apiFor(await accountOf(accountId))
    await onMail(accountId, id, () => api.setRead(id, read))
    changeMail(accountId, id, { unread: !read })
    return { ok: true as const }
  })

  orca.panels.handle('mail.send', async (out: Outgoing) => {
    const account = await accountOf(out.accountId)
    const to = splitRecipients(out.to)
    const cc = splitRecipients(out.cc)
    const bad = [...to.bad, ...cc.bad]
    if (bad.length) throw fail('invalid_params', `Not an email address: ${bad.join(', ')}`)
    if (!out.draft && to.people.length === 0 && cc.people.length === 0) throw fail('invalid_params', 'Add at least one recipient.')
    const api = apiFor(account)
    const reply = out.reply ? { mail: await api.get(out.reply.id), all: out.reply.all } : undefined
    await api.send({ to: to.people, cc: cc.people, subject: out.subject, text: out.body, reply }, out.draft)
    return { ok: true as const }
  })

  /** What a reply starts with: who it goes to and its subject. The panel fills its fields with it. */
  orca.panels.handle('mail.replyTo', async ({ accountId, id, all }) => {
    const account = await accountOf(accountId)
    const mail = await onMail(accountId, id, () => apiFor(account).get(id))
    const { to, cc } = replyRecipients(mail, account.email, all)
    return { to: to.map(formatPerson).join(', '), cc: cc.map(formatPerson).join(', '), subject: replySubject(mail.subject) }
  })
}
