// The plugin's worker: the only part that talks to Google and Microsoft (panel frames have no
// network). Orca starts it on the panel's first request; it is a plain Node process, so an
// unhandled rejection stops it: every promise started here ends in a catch.
import { randomBytes } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { idClaims, exchange, fail, codeFrom, listen, makeFlow, refresh as refreshTokens, ZOHO_PORT, zohoRegion, zohoRegionFrom } from './oauth'
import type { Flow, Listener, OAuthApp, OAuthProvider, Tokens } from './oauth'
import { formatPerson, replyRecipients, replySubject, splitRecipients } from './mime'
import { MAX_IMAGE_BYTES, fetchImage, sniff, toDataUrl } from './images'
import { createNotifier, focusedWorktree, openInOrca } from './notify'
import type { NotifierOptions } from './notify'
import { remember, score, suggest } from './people'
import type { Index } from './people'
import { appleMail, listMailAccounts, mailRunning, osascriptRunner } from './applemail'
import type { Runner } from './applemail'
import { call, cidOf, gmail, outlook, threadOrder, zoho, zohoMailHost } from './providers'
import type { MailApi } from './providers'
import { clearCopies, copyToClipboard } from './clip'
import type { ClipFile } from './clip'
import { COPY_MAX_BYTES, COPY_MAX_FILES, fitName, pickFiles, threadText } from './copy'
import type {
  Account,
  AccountsState,
  InboxBox,
  InboxData,
  MailFull,
  MailRef,
  MailSummary,
  Outgoing,
  Provider,
  AppInput,
  LoginApp
} from './protocol'

const ACCOUNTS_KEY = 'accounts'
const APPS_KEY = 'apps'
const appSecretKey = (appId: string) => `app.${appId}.secret`
/** Before 0.2: one Google and one Microsoft app, kept here. Read once, then moved to APPS_KEY. */
const OLD_SETUP_KEY = 'setup'
const OLD_GOOGLE_SECRET_KEY = 'google.secret'
const INBOX_KEY = 'inbox'
const PEOPLE_KEY = 'people'
const NOTIFY_KEY = 'notify'
/** A kept copy older than this is not compared for news (see announce). */
const STALE_BASELINE_MS = 15 * 60_000
/** The worker reloads by itself this often (it keeps running: the plugin has a status bar item). */
const TICK_MS = 60_000
/** An archive or read change answers the panel after this long at most (see settle). */
let SETTLE_MS = 8_000
/** Tests: short limits, so a slow server needs no real wait. null = the real ones. */
export function useTimings(t: { settle: number; answer: number; reload: number; send: number; search: number; copy?: number; copyFiles?: number } | null): void {
  SETTLE_MS = t?.settle ?? 8_000
  COPY_ANSWER_MS = t?.copy ?? 100_000
  COPY_FILES_MS = t?.copyFiles ?? 70_000
  ANSWER_MS = t?.answer ?? 25_000
  RELOAD_ANSWER_MS = t?.reload ?? 22_000
  SEND_ANSWER_MS = t?.send ?? 20_000
  SEARCH_ANSWER_MS = t?.search ?? 15_000
}
/** A panel request that reads answers within this, or says the server is slow (Orca ends it at 30 s). */
let ANSWER_MS = 25_000
/** A reload the panel waits for: then it gets the copy and the rest by `inbox.reloaded`. */
let RELOAD_ANSWER_MS = 22_000
/** A send still on its way after this answers `pending`; `mail.sent` or `mail.failed` follows. */
let SEND_ANSWER_MS = 20_000
/** A mailbox's part of a search answers within this, or is left out (listed as failed). */
const SEARCH_MAIL_MS = 20_000
/** "Copy mail" answers within this (the panel waits 120 s, Orca's longest request). */
let COPY_ANSWER_MS = 100_000
/** Attached files not downloaded this long after a copy started go by name only. */
let COPY_FILES_MS = 70_000
/** The other messages of a conversation are read for "Copy mail" within this; later ones are left out. */
const COPY_THREAD_MS = 30_000
/** Files of one copy downloaded at once. */
const COPY_AT_ONCE = 3
/** A Sent folder read is shown again without a new read for this long. */
const SENT_KEPT_MS = 60_000
/** Results per mailbox for one search. */
const SEARCH_LIMIT = 25
/** A remote people search answers within this, else with the people already known. */
let SEARCH_ANSWER_MS = 15_000
/** A call to Google or Microsoft slower than this is logged, to find slow steps later. */
const SLOW_MS = 4_000
const COLORS_KEY = 'colors'
const tokenKey = (accountId: string) => `token.${accountId}`

/** A copy younger than this answers alone; an older one answers too, with a reload behind it. */
const CACHE_MS = 30_000
/** Background reloads start at most this often, whatever the number of panels. */
const BACKGROUND_MS = 55_000
/** After a failed background reload, wait 1, 2, then 5 min. */
const BACKOFF_MS = [60_000, 120_000, 300_000]
/**
 * The rows of all mailboxes together stay under this, kept and in one answer (a panel answer is
 * capped at 1 MiB): "Load older mail" stops there (`full`), and search finds older mail.
 */
const ROWS_BYTES = 640 * 1024
/** Past this a page that came does not join the rows: answers stay well under 1 MiB. */
const ROWS_MAX_BYTES = 900 * 1024
/** The size of the rows as they go to the panel. */
const rowsBytes = (boxes: InboxBox[]) => Buffer.from(JSON.stringify(boxes)).length
/** How long rows from "Load older mail" stay after a reload. */
const OLDER_KEPT_MS = 10 * 60_000
/** The kept inbox is written at most this often. */
const PERSIST_MS = 2_000
/** Opened mails kept in the worker (with what their files and images need), at most. */
const OPENED_MAX = 30
const OPENED_CHARS = 30 * 1024 * 1024
/** An Apple Mail or Zoho source holds every attachment: only the last few are kept. */
const SOURCES_KEPT = 3
/** A mail body bigger than this goes to the panel in pieces of this size (an answer is capped at 1 MiB). */
const BODY_PIECE_CHARS = 250_000
/** Unread mails read ahead after a reload, at most, and how many at once. */
const PREFETCH_MAX = 5
const PREFETCH_AT_ONCE = 2
/** After a "too many calls" answer, reading ahead waits this long. */
const PREFETCH_PAUSE_MS = 5 * 60_000

type Fail = Error & { code?: string; status?: number }
/** A login app as kept: the secret is not here, it is in the keychain. */
type StoredApp = { id: string; provider: OAuthProvider; label: string; clientId: string; region?: string }

function isInbox(value: unknown): value is InboxData {
  const d = value as InboxData | null
  return !!d && typeof d === 'object' && Array.isArray(d.boxes) && typeof d.loadedAt === 'number'
}

/** Where secrets live: the OS keychain when Orca has one, else the plugin's own storage; null = not known (ask again). */
async function useKeychain(orca: OrcaWorkerApi): Promise<boolean | null> {
  try {
    const { status } = await orca.host.call('secrets.protection')
    return status === 'os-keyring'
  } catch {
    return null
  }
}

/**
 * The clipboard: clip.ts (text, and files on macOS). Tests swap it for a fake, and say whether the
 * fake takes files (`files`), so no osascript runs.
 */
type Copier = (text: string, files: ClipFile[], dir: string, options?: { textFile?: string }) => Promise<{ files: boolean }>
let copier: Copier = copyToClipboard
let copiesFiles = () => process.platform === 'darwin'
export function useClipboard(fake: { copy: Copier; files: boolean } | null): void {
  copier = fake?.copy ?? copyToClipboard
  copiesFiles = fake ? () => fake.files : () => process.platform === 'darwin'
}
/** Where copied files are written for the clipboard (clip.ts deletes them after a day). */
async function copyDir(): Promise<string> {
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  return join(tmpdir(), 'mail-orca-copies')
}

let stopNotifier: (() => void) | null = null
let stopTick: (() => void) | null = null
let flushInbox: (() => Promise<unknown>) | null = null
/** Orca awaits it before the worker stops: the clock and waiting native notifications end with it; the kept inbox is written. */
export async function deactivate(): Promise<void> {
  stopNotifier?.()
  stopNotifier = null
  stopTick?.()
  stopTick = null
  const flush = flushInbox
  flushInbox = null
  await flush?.()
}

/** Tests keep notifications off alerter, also on a Mac that has it. */
let testNotify: NotifierOptions | null = null
export function useNotifyOptions(options: NotifierOptions | null): void {
  testNotify = options
}

/** Tests swap the osascript runner for a fake Apple Mail. */
let testRunner: Runner | null = null
export function useAppleMailRunner(runner: Runner | null): void {
  testRunner = runner
}

export default function activate(orca: OrcaWorkerApi): void {
  const log = (m: string) => orca.log(m)
  // Files copied more than a day ago go, even when nobody copies again.
  void copyDir().then((dir) => clearCopies(dir)).catch(() => undefined)
  const runner: Runner = testRunner ?? osascriptRunner(log)
  const notifier = createNotifier(
    orca as unknown as Parameters<typeof createNotifier>[0],
    'mail-orca',
    new URL('../assets/notify.png', import.meta.url),
    { app: 'Mail', ...testNotify }
  )
  stopNotifier = () => notifier.dispose()

  // ---------- secrets, setup, accounts ----------

  /** Asked once: the answer does not change while Orca runs. A failed ask counts as "no" and is asked again. */
  let keychain: boolean | null = null
  async function inKeychain(): Promise<boolean> {
    keychain ??= await useKeychain(orca)
    return keychain ?? false
  }

  /**
   * The mailbox list, the app list, the colours and the bells: read from storage once, then kept
   * here. Every write goes through `store`, so this copy is always the same as storage.
   */
  const memo = new Map<string, unknown>()
  async function stored<T>(k: string, ok: (v: unknown) => boolean, empty: T): Promise<T> {
    if (!memo.has(k)) {
      const v = await orca.storage.get(k)
      // A write landed while this read was on its way: that one is newer.
      if (!memo.has(k)) memo.set(k, ok(v) ? v : empty)
    }
    return memo.get(k) as T
  }
  async function store(k: string, v: unknown): Promise<void> {
    await orca.storage.set(k, v as never)
    memo.set(k, v)
  }
  const isMap = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v)

  async function putSecret(key: string, value: string): Promise<'keychain' | 'storage'> {
    if (await inKeychain()) {
      await orca.secrets.set(key, value)
      await orca.storage.delete(key)
      return 'keychain'
    }
    await orca.storage.set(key, value)
    return 'storage'
  }

  async function getSecret(key: string): Promise<string | null> {
    if (await inKeychain()) {
      const v = await orca.secrets.get(key)
      if (v) return v
    }
    const s = await orca.storage.get(key)
    return typeof s === 'string' && s ? s : null
  }

  async function dropSecret(key: string): Promise<void> {
    if (await inKeychain()) await orca.secrets.delete(key).catch(() => undefined)
    await orca.storage.delete(key)
  }

  /**
   * The login apps. The first read after 0.1 turns the old single setup into two apps
   * ("Google" and "Microsoft") and ties every mailbox of 0.1 to the one of its kind, so they keep
   * working. A cleanup that failed half way is finished on the next start.
   */
  let migrating: Promise<void> | null = null
  async function apps(): Promise<StoredApp[]> {
    migrating ??= (async () => {
      const old = (await orca.storage.get(OLD_SETUP_KEY)) as { googleClientId?: string; microsoftClientId?: string } | null
      if (Array.isArray(await orca.storage.get(APPS_KEY))) {
        if (old) {
          await orca.storage.delete(OLD_SETUP_KEY)
          await dropSecret(OLD_GOOGLE_SECRET_KEY)
        }
        return
      }
      const list: StoredApp[] = []
      if (old?.googleClientId) {
        list.push({ id: 'google-1', provider: 'gmail', label: 'Google', clientId: old.googleClientId })
        const secret = await getSecret(OLD_GOOGLE_SECRET_KEY)
        if (secret) await putSecret(appSecretKey('google-1'), secret)
      }
      if (old?.microsoftClientId) list.push({ id: 'microsoft-1', provider: 'outlook', label: 'Microsoft', clientId: old.microsoftClientId })
      // Mailboxes first: once APPS_KEY exists this step never runs again.
      // Apple Mail mailboxes have no login app (appId '').
      const tied = (await accounts()).map((a) =>
        a.appId || a.provider === 'applemail' ? a : { ...a, appId: a.provider === 'gmail' ? 'google-1' : 'microsoft-1' }
      )
      await store(ACCOUNTS_KEY, tied)
      await store(APPS_KEY, list)
      if (old) {
        await orca.storage.delete(OLD_SETUP_KEY)
        await dropSecret(OLD_GOOGLE_SECRET_KEY)
      }
    })().catch((e: Error) => {
      migrating = null
      throw e
    })
    await migrating
    return [...(await stored<StoredApp[]>(APPS_KEY, Array.isArray, []))]
  }

  /** The app id and secret for a sign-in or a renewal. */
  async function oauthApp(appId: string): Promise<{ app: StoredApp; oauth: OAuthApp }> {
    const app = (await apps()).find((a) => a.id === appId)
    if (!app) throw fail('invalid_params', 'This login app is gone. Add it again in Mailboxes, then sign in again.')
    if (app.provider === 'outlook') return { app, oauth: { clientId: app.clientId } }
    const secret = await getSecret(appSecretKey(app.id))
    if (!secret) throw fail('invalid_params', `The login app "${app.label}" has no client secret. Edit it in Mailboxes.`)
    return { app, oauth: { clientId: app.clientId, clientSecret: secret, ...(app.region ? { region: app.region } : {}) } }
  }

  /** A mailbox's login app: its tokens renew only through the app they were issued to. */
  async function appOf(account: Account): Promise<OAuthApp> {
    try {
      return (await oauthApp(account.appId)).oauth
    } catch (e) {
      // Only a missing app or secret means "add it again"; a keychain hiccup stays what it is.
      if ((e as Fail).code !== 'invalid_params') throw e
      throw fail('not_permitted', `${account.email}: ${(e as Error).message} Remove the mailbox and add it again.`)
    }
  }

  /** Writes to the app list one at a time, so two saves never drop each other. */
  let appsLock: Promise<unknown> = Promise.resolve()
  function withApps<T>(work: () => Promise<T>): Promise<T> {
    const run = appsLock.then(work)
    appsLock = run.catch(() => undefined)
    return run
  }

  async function accounts(): Promise<Account[]> {
    return [...(await stored<Account[]>(ACCOUNTS_KEY, Array.isArray, []))]
  }

  async function state(): Promise<AccountsState> {
    const list = await apps()
    const shown: LoginApp[] = []
    for (const a of list) shown.push({ ...a, hasSecret: a.provider === 'outlook' || !!(await getSecret(appSecretKey(a.id))) })
    const colors = await colorMap()
    const notify = await notifyMap()
    return {
      accounts: (await accounts()).map((a) => ({ ...a, ...(colors[a.id] ? { color: colors[a.id] } : {}), ...(notify[a.id] ? { notify: true } : {}) })),
      apps: shown
    }
  }

  /** The mailboxes whose new mail shows a notification (none at first). */
  async function notifyMap(): Promise<Record<string, boolean>> {
    return { ...(await stored<Record<string, boolean>>(NOTIFY_KEY, isMap, {})) }
  }

  /** Chosen dot colours, by mailbox; kept apart from the mailbox so a new sign-in keeps it. */
  async function colorMap(): Promise<Record<string, string>> {
    return { ...(await stored<Record<string, string>>(COLORS_KEY, isMap, {})) }
  }

  // ---------- people for the composer ----------

  let people: Promise<Index> | null = null
  const peopleIndex = () =>
    (people ??= orca.storage
      .get(PEOPLE_KEY)
      .then((v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as unknown as Index) : {}))
      .catch(() => ({}) as Index))

  let peopleTimer: ReturnType<typeof setTimeout> | null = null
  /** Adds people and writes the index a moment later (one write for many changes). */
  function learn(list: { name: string; email: string }[], weight: number, when = Date.now()): void {
    if (!list.length) return
    void peopleIndex().then((index) => {
      remember(index, list, weight, when)
      if (peopleTimer) return
      peopleTimer = setTimeout(() => {
        peopleTimer = null
        orca.storage.set(PEOPLE_KEY, index as unknown as never).catch((e: Error) => log(`people not kept: ${e.message}`))
      }, 2000)
    })
  }

  /** Remote answers per mailbox and query, for a minute: typing back and forth costs nothing. */
  const searched = new Map<string, { at: number; people: { name: string; email: string }[] }>()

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
        // Apple Mail keeps its own sign-in: no token here, ever.
        if (account.provider === 'applemail') throw fail('action_failed', 'Apple Mail mailboxes have no token.')
        const provider = account.provider
        const saved = await getSecret(tokenKey(account.id))
        if (!saved) throw fail('not_permitted', `${account.email}: sign in again.`)
        // Outside the try: a missing login app has its own message, not "access ended".
        const oauth = await appOf(account)
        let fresh: Tokens
        try {
          // Zoho renews where the account lives, which may not be where the app was made.
          fresh = await refreshTokens(provider, oauth, saved, account.region)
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
    const http = async <T>(method: string, url: string, body?: unknown, headers?: Record<string, string>, timeoutMs?: number): Promise<T> => {
      const started = Date.now()
      try {
        return await call<T>(await tokenFor(account), method, url, body, headers, timeoutMs)
      } catch (e) {
        if ((e as Fail).code !== 'expired') throw e
        return call<T>(await tokenFor(account, true), method, url, body, headers, timeoutMs)
      } finally {
        const ms = Date.now() - started
        // Host and the first two path parts only: no ids, no tokens in the log.
        // Long segments (ids) become ":id"; no query (search words), no tokens.
        const path = new URL(url).pathname.replace(/\/[^/]{16,}/g, '/:id')
        if (ms > SLOW_MS) log(`slow ${method} ${new URL(url).host}${path}: ${ms} ms`)
      }
    }
    const me = { name: account.name, email: account.email }
    if (account.provider === 'applemail') return appleMail(account.id, account.mailAccount ?? account.name, me, runner)
    if (account.provider === 'zoho') {
      if (!account.zohoAccountId || !zohoRegion(account.region)) throw fail('not_permitted', `${account.email}: remove it and add it again.`)
      return zoho(account.id, account.zohoAccountId, account.region as string, me, http)
    }
    return account.provider === 'gmail' ? gmail(account.id, me, http) : outlook(account.id, http)
  }

  // ---------- sign-in ----------

  type Pending = { flow: Flow; app: OAuthApp; appId: string; listener: Listener | null; finishing: Promise<AccountsState> | null }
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
    // Zoho: the account's own data centre, which the redirect names when it is not the app's.
    const region = p.flow.provider === 'zoho' ? zohoRegionFrom(redirect, p.app.region ?? '') : undefined
    const tokens = await exchange(p.flow, p.app, code, region)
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
    let zohoAccountId: string | undefined
    if (p.flow.provider === 'zoho' && region) {
      // Zoho Mail's own account: its id is in every mail address of the API.
      const list = await call<{ data?: { accountId?: string | number; primaryEmailAddress?: string; displayName?: string; isDefaultAccount?: boolean; type?: string }[] }>(
        tokens.access,
        'GET',
        `${zohoMailHost(region)}/api/accounts`
      )
      const all = (list?.data ?? []).filter((a) => a.accountId && a.primaryEmailAddress)
      const main = all.find((a) => a.isDefaultAccount) ?? all.find((a) => a.type === 'ZOHO_ACCOUNT') ?? all[0]
      if (main) {
        zohoAccountId = String(main.accountId)
        who = { email: String(main.primaryEmailAddress), name: main.displayName ?? '' }
      }
    }
    if (!who?.email) throw fail('action_failed', 'The sign-in did not say which mailbox it is.')
    const id = `${p.flow.provider}:${who.email.toLowerCase()}`
    const email = who.email
    const name = who.name
    const refreshToken = tokens.refresh
    // Under the app lock: app.remove cannot pass between this check and the mailbox being saved.
    const storedIn = await withApps(async () => {
      // The login app removed or given another client ID meanwhile: its tokens would not renew.
      const app = (await apps()).find((a) => a.id === p.appId)
      if (!app || app.clientId !== p.app.clientId) throw fail('conflict', 'The login app changed during sign-in. Start again.')
      const kept = await putSecret(tokenKey(id), refreshToken)
      const account: Account = { id, provider: p.flow.provider, appId: p.appId, email, name, storedIn: kept, ...(zohoAccountId ? { region, zohoAccountId } : {}) }
      const list = (await accounts()).filter((a) => a.id !== id)
      await store(ACCOUNTS_KEY, [...list, account])
      return kept
    })
    access.set(id, tokens)
    orca.panels.post('accounts.changed', { at: Date.now() })
    log(`connected ${id}, token kept in ${storedIn}`)
    // Its inbox comes now, not at the next background turn.
    refreshInbox().catch((e: Error) => log(`reload after connect: ${e.message}`))
    return state()
  }

  orca.panels.handle('accounts.list', () => state())

  /** A new app id, never one already used (two apps saved in the same millisecond included). */
  function newAppId(provider: Provider, list: StoredApp[]): string {
    const prefix = provider === 'gmail' ? 'google' : provider === 'zoho' ? 'zoho' : 'microsoft'
    let id = ''
    do id = `${prefix}-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
    while (list.some((a) => a.id === id))
    return id
  }

  orca.panels.handle('app.save', (input: AppInput) =>
    withApps(async () => {
      const list = await apps()
      const label = (input.label ?? '').trim()
      const clientId = (input.clientId ?? '').trim()
      const secret = (input.clientSecret ?? '').trim()
      if (!label) throw fail('invalid_params', 'Give the login app a name, e.g. "Personal" or "Acme Workspace".')
      if (input.provider !== 'gmail' && input.provider !== 'outlook' && input.provider !== 'zoho') throw fail('invalid_params', 'Pick Google, Microsoft or Zoho.')
      const region = input.provider === 'zoho' ? zohoRegion(input.region) : null
      if (input.provider === 'zoho' && !region) throw fail('invalid_params', 'Pick the region where the Zoho app was made.')
      const before = input.id ? list.find((a) => a.id === input.id) : undefined
      if (input.id && !before) throw fail('conflict', 'This login app is gone.')
      if (before && before.provider !== input.provider) throw fail('invalid_params', 'A login app cannot change its kind. Add a new one.')
      if (!before && !clientId) throw fail('invalid_params', 'Paste the client ID.')
      if (!before && input.provider !== 'outlook' && !secret) throw fail('invalid_params', `A ${input.provider === 'zoho' ? 'Zoho' : 'Google'} login app needs its client secret too.`)
      const newId = before && clientId && clientId !== before.clientId
      if (newId) {
        // Tokens belong to the client ID that issued them: a new one would break every mailbox.
        const users = (await accounts()).filter((a) => a.appId === before.id)
        if (users.length) throw fail('invalid_params', `Remove its mailboxes first to change the client ID: ${users.map((u) => u.email).join(', ')}.`)
        if (before.provider !== 'outlook' && !secret) throw fail('invalid_params', 'A new client ID needs its own client secret too.')
      }
      const next: StoredApp = before
        ? { ...before, label, clientId: clientId || before.clientId, ...(region ? { region } : {}) }
        : { id: newAppId(input.provider, list), provider: input.provider, label, clientId, ...(region ? { region } : {}) }
      const same = list.find((a) => a.id !== next.id && a.provider === next.provider && a.clientId === next.clientId)
      if (same) throw fail('invalid_params', `This client ID is already in the login app "${same.label}".`)
      if (next.provider !== 'outlook' && secret) await putSecret(appSecretKey(next.id), secret)
      // An edit keeps the app in its place.
      await store(APPS_KEY, (before ? list.map((a) => (a.id === next.id ? next : a)) : [...list, next]))
      orca.panels.post('accounts.changed', { at: Date.now() })
      return state()
    })
  )

  orca.panels.handle('applemail.accounts', () =>
    within(
      listMailAccounts(runner).then((accounts) => ({ accounts })),
      ANSWER_MS,
      slowAnswer
    )
  )

  orca.panels.handle('applemail.add', async ({ name, email }) => {
    const found = (await within(listMailAccounts(runner), ANSWER_MS, slowAnswer)).find((a) => a.name === name)
    if (!found) throw fail('conflict', 'Apple Mail has no account with this name any more.')
    if (!found.emails.some((e) => e.toLowerCase() === email.toLowerCase())) throw fail('invalid_params', `${email} is not an address of ${name} in Apple Mail.`)
    const id = `applemail:${email.toLowerCase()}`
    const account: Account = { id, provider: 'applemail', appId: '', email, name: '', mailAccount: name, storedIn: 'storage' }
    await withApps(async () => {
      const list = (await accounts()).filter((a) => a.id !== id)
      await store(ACCOUNTS_KEY, [...list, account])
    })
    orca.panels.post('accounts.changed', { at: Date.now() })
    log(`added ${id} (Apple Mail account "${name}")`)
    refreshInbox().catch((e: Error) => log(`reload after adding Apple Mail: ${e.message}`))
    return state()
  })

  orca.panels.handle('app.remove', ({ appId }) =>
    withApps(async () => {
      const list = await apps()
      if (!list.some((a) => a.id === appId)) return state()
      const users = (await accounts()).filter((a) => a.appId === appId)
      if (users.length) throw fail('invalid_params', `Remove its mailboxes first: ${users.map((u) => u.email).join(', ')}.`)
      await store(APPS_KEY, list.filter((a) => a.id !== appId))
      await dropSecret(appSecretKey(appId))
      orca.panels.post('accounts.changed', { at: Date.now() })
      return state()
    })
  )

  orca.panels.handle('account.start', async ({ appId }) => {
    const { app, oauth } = await oauthApp(appId)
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
      (params) => state !== '' && params.get('state') === state,
      // Zoho matches the redirect address exactly, port included.
      app.provider === 'zoho' ? ZOHO_PORT : 0
    )
    // No local server: any free-looking port; the browser will not reach it and the panel pastes.
    let flow: Flow
    try {
      flow = makeFlow(app.provider, oauth, listener?.port ?? 53682)
    } catch (e) {
      // Zoho's port is fixed: never keep it after a start that failed.
      listener?.close()
      throw e
    }
    flowId = flow.id
    state = flow.state
    flows.set(flow.id, { flow, app: oauth, appId: app.id, listener, finishing: null })
    return { flowId: flow.id, url: flow.url }
  })

  orca.panels.handle('account.finish', ({ flowId, redirect }) => finish(flowId, redirect))

  orca.panels.handle('account.remove', async ({ accountId }) => {
    // The 0.1 upgrade rewrites the mailbox list once: let it end first.
    await apps()
    await hydrate()
    await dropSecret(tokenKey(accountId))
    access.delete(accountId)
    await store(ACCOUNTS_KEY, (await accounts()).filter((a) => a.id !== accountId))
    const colors = await colorMap()
    if (colors[accountId]) {
      delete colors[accountId]
      await store(COLORS_KEY, colors)
    }
    const notify = await notifyMap()
    if (notify[accountId]) {
      delete notify[accountId]
      await store(NOTIFY_KEY, notify)
    }
    if (inbox) {
      inbox = { ...inbox, boxes: inbox.boxes.filter((b) => b.accountId !== accountId) }
      void persist()
    }
    for (const k of [...opened.keys(), ...openedReads.keys()]) if (k.startsWith(`${accountId}\n`)) dropOpened(k)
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

  /**
   * The kept inbox is written at most once every PERSIST_MS: a burst of archives makes one write,
   * not one each. The last change is always written (at the latest when the worker stops).
   */
  let writing: Promise<unknown> = Promise.resolve()
  let writtenAt = 0
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  function writeInbox(): Promise<unknown> {
    writtenAt = Date.now()
    writing = writing
      .then(() => (inbox ? orca.storage.set(INBOX_KEY, inbox as unknown as never) : orca.storage.delete(INBOX_KEY)))
      .catch((e: Error) => log(`inbox not kept: ${e.message}`))
    return writing
  }
  function persist(): void {
    if (persistTimer) return
    const wait = writtenAt + PERSIST_MS - Date.now()
    if (wait <= 0) {
      void writeInbox()
      return
    }
    persistTimer = setTimeout(() => {
      persistTimer = null
      void writeInbox()
    }, wait)
    // The timer alone must not hold a process (tests) open.
    ;(persistTimer as unknown as { unref?: () => void }).unref?.()
  }
  flushInbox = () => {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
      void writeInbox()
    }
    return writing
  }

  /** Changes made here while a reload is on its way; put back on top of its answer. */
  type Changes = { archived: Set<string>; read: Map<string, boolean>; removed: Set<string> }
  let during: Changes | null = null
  const key = (accountId: string, id: string) => `${accountId}\n${id}`

  let loading: Promise<InboxData> | null = null
  let loadingFull = false
  /** When every mailbox was last reloaded (a partial reload of the clock does not count). */
  let fullAt = 0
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
        // Older rows fit before; only the few new ones of this page come on top.
        mails: [...page.mails, ...older],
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
  /**
   * `only`: the worker's own clock reloads just the mailboxes with the bell on; the others keep
   * their rows. A full reload (the panel's) waits for a partial one on its way, then runs.
   */
  function refreshInbox(only?: Set<string>): Promise<InboxData> {
    if (loading && (only || loadingFull)) return loading
    if (loading) return loading.catch(() => undefined).then(() => refreshInbox())
    loadingFull = !only
    const changes: Changes = { archived: new Set(), read: new Map(), removed: new Set() }
    during = changes
    // Read in `finally` only, after the first await: by then it holds this very reload.
    let mine: Promise<InboxData> | undefined
    mine = (async () => {
      try {
        await hydrate()
        const list = await accounts()
        const before = inbox
        const boxes = (
          await Promise.all(
            list.map((a) => {
              const kept = inbox?.boxes.find((b) => b.accountId === a.id)
              if (only && !only.has(a.id)) return kept ?? null
              return loadBox(a, kept)
            })
          )
        ).filter((b): b is InboxBox => b !== null)
        inbox = applyChanges({ boxes, loadedAt: Date.now() }, changes)
        announce(before, inbox, list).catch((e: Error) => log(`notifications: ${e.message}`))
        void badge()
        if (!only) {
          fullAt = inbox.loadedAt
          failures = 0
          nextBackground = Date.now() + BACKGROUND_MS
        }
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

  /**
   * New mail since the last reload, for the mailboxes with notifications on: unread, not seen in
   * the last copy, and not older than its newest row (older pages are not news). A mailbox seen
   * for the first time only sets the baseline. More than 3 at once become one summary.
   */
  async function announce(before: InboxData | null, after: InboxData, list: Account[]): Promise<void> {
    // A copy from long ago (Orca was closed, the Mac slept) is a baseline, not news to replay.
    if (!before || after.loadedAt - before.loadedAt > STALE_BASELINE_MS) return
    const on = await notifyMap()
    const several = after.boxes.filter((b) => on[b.accountId]).length > 1
    for (const box of after.boxes) {
      if (!on[box.accountId] || box.error) continue
      // A failed reload keeps the old rows, so an old box with an error is still a good baseline.
      const old = before.boxes.find((b) => b.accountId === box.accountId)
      if (!old) continue
      const seen = new Set(old.mails.map((m) => m.id))
      const newest = Math.max(0, ...old.mails.map((m) => m.date))
      const fresh = box.mails.filter((m) => m.unread && !seen.has(m.id) && m.date >= newest).sort((a, b) => a.date - b.date)
      if (!fresh.length) continue
      const account = list.find((a) => a.id === box.accountId)
      const where = account?.email ?? ''
      if (fresh.length > 3) {
        await notifier.show({
          title: `${fresh.length} new mails`,
          subtitle: where,
          body: fresh
            .slice(-3)
            .reverse()
            .map((m) => `${m.from.name || m.from.email}: ${m.subject || '(no subject)'}`)
            .join(' · '),
          target: { accountId: box.accountId },
          group: box.accountId
        })
        continue
      }
      for (const m of fresh)
        await notifier.show({
          title: m.from.name || m.from.email || 'New mail',
          // Who, then where: the subject, and the mailbox when more than one has its bell on.
          subtitle: [m.subject || '(no subject)', several ? where : ''].filter(Boolean).join(' · '),
          body: m.snippet || (several ? '' : where),
          target: { accountId: box.accountId, id: m.id },
          group: `${box.accountId}:${m.id}`
        })
    }
  }

  /**
   * The status bar item: unread mail of the mailboxes with the bell on, hidden at none. Declaring
   * it also keeps this worker running while the plugin is enabled, so new mail is found without
   * a panel open.
   */
  /** null until the first update, so a start with nothing unread still hides the item. */
  let shownBadge: string | null = null
  async function badge(): Promise<void> {
    const on = await notifyMap()
    const boxes = (inbox?.boxes ?? []).filter((b) => on[b.accountId])
    const n = boxes.reduce((sum, b) => sum + (b.unread ?? b.mails.filter((m) => m.unread).length), 0)
    const text = n > 0 ? `✉ ${n > 999 ? '999+' : n}` : ''
    if (text === shownBadge) return
    shownBadge = text
    await orca.host
      .call('statusBar.update', text ? { id: 'unread', text, visible: true, tooltip: `${n} unread in the mailboxes with the bell on` } : { id: 'unread', visible: false })
      .catch((e: Error) => log(`status bar: ${e.message}`))
  }

  // The worker's own clock: a reload behind the kept copy every minute (same limits as a panel's).
  // Only the mailboxes with the bell on, and Apple Mail only while Mail is open: with no bell on,
  // the clock calls nothing at all.
  const tick = setInterval(() => {
    void (async () => {
      // A full reload (a visible panel's) just happened: it already covered these mailboxes.
      if (Date.now() - fullAt < BACKGROUND_MS) return
      const on = await notifyMap()
      const ids = new Set<string>()
      let mail: boolean | null = null
      for (const a of await accounts()) {
        if (!on[a.id]) continue
        if (a.provider === 'applemail') {
          // Asked once per tick, for every Apple Mail mailbox.
          mail ??= await mailRunning(runner)
          if (!mail) continue
        }
        ids.add(a.id)
      }
      if (!ids.size || loading) return
      await hydrate()
      await refreshInbox(ids)
    })().catch((e: Error) => log(`tick: ${e.message}`))
  }, TICK_MS)
  // Orca's worker lives on anyway; the clock alone must not hold a process (tests) open.
  ;(tick as unknown as { unref?: () => void }).unref?.()
  stopTick = () => clearInterval(tick)
  void hydrate().then(() => badge()).catch(() => undefined)

  orca.panels.handle('account.notify', async ({ accountId, on }) => {
    await accountOf(accountId)
    const map = await notifyMap()
    if (on) map[accountId] = true
    else delete map[accountId]
    await store(NOTIFY_KEY, map)
    orca.panels.post('accounts.changed', { at: Date.now() })
    void badge()
    return state()
  })

  orca.panels.handle('notify.pending', () => ({ target: notifier.takePending() as { accountId: string; id?: string } | null }))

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
    // The opened copy follows: gone when archived, its read state when changed.
    const kept = opened.get(k)
    if (change.archived) dropOpened(k)
    else if (kept && change.unread !== undefined) kept.mail = { ...kept.mail, unread: change.unread }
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
    void badge()
  }

  /** A reload the panel waits for, at most RELOAD_ANSWER_MS: then the copy now, the rest by inbox.reloaded. */
  const reloadWithin = () => within(refreshInbox(), RELOAD_ANSWER_MS, () => inbox ?? { boxes: [], loadedAt: 0 })

  /** The copy the panel already has (same `loadedAt`) is not sent again: a short "unchanged" instead. */
  const answerInbox = (data: InboxData, since: number | undefined) =>
    since !== undefined && since === data.loadedAt && data.loadedAt !== 0 ? { boxes: [], loadedAt: data.loadedAt, unchanged: true as const } : withFull(data)
  /** When no more rows fit, the boxes with older mail say so, and the panel offers search. */
  const withFull = (data: InboxData): InboxData =>
    rowsBytes(data.boxes) > ROWS_BYTES ? { ...data, boxes: data.boxes.map((b) => (b.next ? { ...b, full: true } : b)) } : data

  orca.panels.handle('inbox.load', async ({ fresh, since }) => {
    await hydrate()
    if (fresh || !inbox) return answerInbox(await reloadWithin(), since)
    // A mailbox added or removed since the copy was made: reload now.
    const ids = (await accounts()).map((a) => a.id).sort().join(',')
    if (ids !== inbox.boxes.map((b) => b.accountId).sort().join(',')) return answerInbox(await reloadWithin(), since)
    // The clock reloads only some mailboxes: the panel's copy is as old as the last full reload.
    if (Date.now() - (fullAt || inbox.loadedAt) >= CACHE_MS) background()
    return answerInbox(inbox, since)
  })

  // ---------- Sent ----------

  /** Each mailbox's Sent folder as last read: in memory only, a minute, so going back and forth is quick. */
  const sentKept = new Map<string, { at: number; box: InboxBox }>()
  /** Rises at each send of a mailbox: a read that started before it is not kept. */
  const sentGen = new Map<string, number>()
  /**
   * When each mailbox last sent. Outlook and Apple Mail put the copy in Sent a few seconds after
   * the send: a read soon after one is kept only briefly, so the next look reads again.
   */
  const sentAt = new Map<string, number>()
  const keptSince = (accountId: string) => (Date.now() - (sentAt.get(accountId) ?? 0) < 30_000 ? Date.now() - SENT_KEPT_MS + 5_000 : Date.now())
  /** A Sent row as kept: unread never, at most 5 recipients (the panel shows 2 and "+n"). */
  const sentRows = (mails: MailSummary[]) =>
    mails.map((m) => ({ ...m, unread: false, ...(m.to && m.to.length > 5 ? { to: m.to.slice(0, 5), toMore: m.to.length - 5 } : {}) }))

  orca.panels.handle('sent.load', async ({ fresh }) => {
    const list = await accounts()
    for (const id of sentKept.keys()) if (!list.some((a) => a.id === id)) sentKept.delete(id)
    const boxes = await Promise.all(
      list.map(async (a): Promise<InboxBox> => {
        const kept = sentKept.get(a.id)
        if (!fresh && kept && Date.now() - kept.at < SENT_KEPT_MS) return kept.box
        const stale = { accountId: a.id, mails: kept?.box.mails ?? [], unread: null, next: kept?.box.next ?? null }
        try {
          // Every mailbox at once, each within the time a panel request has.
          const gen = sentGen.get(a.id) ?? 0
          const page = await within(apiFor(a).listSent(null), RELOAD_ANSWER_MS, () => null)
          if (!page) return { ...stale, error: 'The mail server is slow right now. Try again in a moment.' }
          const box: InboxBox = { accountId: a.id, mails: sentRows(page.mails), unread: null, next: page.next, error: null }
          if ((sentGen.get(a.id) ?? 0) === gen) sentKept.set(a.id, { at: keptSince(a.id), box })
          return box
        } catch (e) {
          return { ...stale, error: (e as Error).message }
        }
      })
    )
    return { boxes, loadedAt: Date.now() }
  })

  /** "Load older sent mail" on its way, per mailbox: a second ask joins it, nothing is read twice. */
  const sentMore = new Map<string, Promise<InboxData & { only: string }>>()

  orca.panels.handle('sent.more', async ({ accountId }) => {
    const running = sentMore.get(accountId)
    if (running) return within(running, ANSWER_MS, slowAnswer)
    const account = await accountOf(accountId)
    const kept = sentKept.get(accountId)
    // Already at its end: nothing more to read.
    if (kept && !kept.box.next) return { boxes: [kept.box], loadedAt: Date.now(), only: accountId }
    const sentBoxes = () => [...sentKept.values()].map((k) => k.box)
    // No more rows fit in the Sent answer: search finds older mail.
    if (kept && rowsBytes(sentBoxes()) > ROWS_BYTES) return { boxes: [{ ...kept.box, full: true }], loadedAt: Date.now(), only: accountId }
    // Another ask started meanwhile (two panels): join it.
    const started = sentMore.get(accountId)
    if (started) return within(started, ANSWER_MS, slowAnswer)
    const gen = sentGen.get(accountId) ?? 0
    const work = (async () => {
      // Nothing kept (a send, a restart): the first page again, which the panel puts in place.
      const page = await apiFor(account).listSent(kept ? kept.box.next : null)
      const before = kept?.box.mails ?? []
      const seen = new Set(before.map((m) => m.id))
      const box: InboxBox = {
        accountId,
        mails: [...before, ...sentRows(page.mails).filter((m) => !seen.has(m.id))],
        unread: null,
        next: page.next,
        error: null
      }
      // Too big a page (huge subjects): it stays out, and search finds older mail.
      if (kept && rowsBytes([...sentBoxes().filter((b) => b.accountId !== accountId), box]) > ROWS_MAX_BYTES) return { boxes: [{ ...kept.box, full: true }], loadedAt: Date.now(), only: accountId }
      if ((sentGen.get(accountId) ?? 0) === gen) sentKept.set(accountId, { at: kept?.at ?? keptSince(accountId), box })
      return { boxes: [box], loadedAt: Date.now(), only: accountId }
    })()
    sentMore.set(accountId, work)
    work.then(
      () => sentMore.get(accountId) === work && sentMore.delete(accountId),
      () => sentMore.get(accountId) === work && sentMore.delete(accountId)
    )
    return within(work, ANSWER_MS, slowAnswer)
  })

  /** Only the one mailbox, when the panel can put it in its own copy (`only`); else the whole inbox. */
  const oneBox = (data: InboxData, box: InboxBox) => ({ boxes: [box], loadedAt: data.loadedAt, only: box.accountId })

  /**
   * "Load older mail" on its way, per mailbox: a second ask joins it, nothing is read twice.
   * `late`: an answer gave up on it; when its page joins the rows, the panels hear `inbox.grew`.
   */
  const inboxMore = new Map<string, { work: Promise<InboxData & { only?: string }>; late: boolean }>()

  orca.panels.handle('inbox.more', async ({ accountId }) => {
    const running = inboxMore.get(accountId)
    const giveUp = (entry: { late: boolean }) => () => {
      entry.late = true
      return slowAnswer()
    }
    if (running) return within(running.work, ANSWER_MS, giveUp(running))
    await hydrate()
    const account = await accountOf(accountId)
    const box = inbox?.boxes.find((b) => b.accountId === accountId)
    if (!inbox || !box?.next) return withFull(inbox ?? (await refreshInbox()))
    // No more rows fit in one answer: search finds older mail.
    if (rowsBytes(inbox.boxes) > ROWS_BYTES) return oneBox(inbox, { ...box, full: true })
    // Another ask started meanwhile (two panels): join it.
    const started = inboxMore.get(accountId)
    if (started) return within(started.work, ANSWER_MS, giveUp(started))
    const entry = { work: null as unknown as Promise<InboxData & { only?: string }>, late: false }
    entry.work = (async () => {
      // The rows already kept are passed on: Gmail and Apple Mail skip what they already have.
      const page = await apiFor(account).list(box.next, new Map(box.mails.map((m) => [m.id, m] as const)))
      // Read the box again: a reload, an archive or a removal may have landed meanwhile.
      const now = inbox?.boxes.find((b) => b.accountId === accountId)
      if (!inbox || !now) return inbox ?? refreshInbox()
      // A reload moved the box meanwhile: this page may not follow its rows any more.
      if (now.next !== box.next) return oneBox(inbox, now)
      const seen = new Set(now.mails.map((m) => m.id))
      const mails: MailSummary[] = [...now.mails, ...page.mails.filter((m) => !seen.has(m.id))]
      const grown: InboxBox = { ...now, mails, next: page.next, moreAt: Date.now() }
      const boxes = inbox.boxes.map((b) => (b.accountId === accountId ? grown : b))
      // Too big a page (huge subjects): it stays out, and search finds older mail.
      if (rowsBytes(boxes) > ROWS_MAX_BYTES) return oneBox(inbox, { ...now, full: true })
      inbox = { ...inbox, boxes }
      void persist()
      // The panel stopped waiting: it takes the whole copy again.
      if (entry.late) orca.panels.post('inbox.grew', { accountId })
      return oneBox(inbox, grown)
    })()
    inboxMore.set(accountId, entry)
    const done = () => inboxMore.get(accountId) === entry && inboxMore.delete(accountId)
    entry.work.then(done, done)
    return within(entry.work, ANSWER_MS, giveUp(entry))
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

  // ---------- opened mails ----------

  /**
   * Mails opened (or read ahead) lately, newest last, with what the provider needs for their files
   * and images (`raw`): opening one again, replying, or showing its files reads nothing again.
   */
  type Opened = { mail: MailFull; raw: unknown; size: number }
  const opened = new Map<string, Opened>()
  /** Reads on their way, so an open and a read ahead of the same mail make one call. */
  const openedReads = new Map<string, Promise<Opened>>()
  const charsOf = (v: unknown) => (typeof v === 'string' ? v.length : v ? JSON.stringify(v).length : 0)

  function dropOpened(k: string): void {
    opened.delete(k)
    openedReads.delete(k)
  }

  /** Keeps one opened mail as the newest; the oldest go when there are too many or they are too big. */
  function keepOpened(k: string, entry: Opened): void {
    opened.delete(k)
    opened.set(k, entry)
    let sources = 0
    for (const [, e] of [...opened].reverse()) {
      if (typeof e.raw !== 'string') continue
      sources += 1
      if (sources <= SOURCES_KEPT) continue
      // The mail stays; its files are read again when asked for.
      e.size -= charsOf(e.raw)
      e.raw = undefined
    }
    let total = [...opened.values()].reduce((sum, e) => sum + e.size, 0)
    for (const [kk, e] of opened) {
      if (opened.size <= OPENED_MAX && total <= OPENED_CHARS) break
      // The newest stays, even alone over the limit: its body may still be on its way in pieces.
      if (kk === k) continue
      opened.delete(kk)
      total -= e.size
    }
  }

  /** One mail in full: the kept copy, else one read (an open and a read ahead share it). */
  function fullMail(account: Account, id: string): Promise<Opened> {
    const k = key(account.id, id)
    const hit = opened.get(k)
    if (hit) {
      opened.delete(k)
      opened.set(k, hit)
      return Promise.resolve(hit)
    }
    let reading = openedReads.get(k)
    if (!reading) {
      const read: Promise<Opened> = onMail(account.id, id, () => apiFor(account).get(id))
        .then(({ raw, ...mail }) => {
          const entry: Opened = { mail, raw, size: charsOf(mail.html) + charsOf(mail.text) + charsOf(raw) }
          // Archived or removed while on its way: not kept.
          if (openedReads.get(k) === read) keepOpened(k, entry)
          return entry
        })
        .finally(() => {
          if (openedReads.get(k) === read) openedReads.delete(k)
        })
      openedReads.set(k, read)
      reading = read
    }
    return reading
  }

  /** What the provider kept of an opened mail for its files and images, if it is still kept. */
  const rawOf = (accountId: string, id: string) => opened.get(key(accountId, id))?.raw

  // ---------- conversations ----------

  /** A mail's conversation as last read, a minute (the panel asks on every open). */
  const threads = new Map<string, { at: number; rows: MailSummary[] }>()
  const THREAD_KEPT_MS = 60_000
  /** A row of a conversation: no body, no files, nothing heavy. */
  const rowOf = (m: MailSummary): MailSummary => ({
    accountId: m.accountId,
    id: m.id,
    threadId: m.threadId,
    from: m.from,
    subject: m.subject,
    snippet: m.snippet,
    date: m.date,
    unread: m.unread,
    attachments: m.attachments,
    ...(m.to ? { to: m.to.slice(0, 10) } : {})
  })

  /** The conversation of a mail, oldest first, the mail included; the mail alone when it cannot be read. */
  async function threadOf(account: Account, id: string): Promise<MailSummary[]> {
    const k = key(account.id, id)
    const hit = threads.get(k)
    if (hit && Date.now() - hit.at < THREAD_KEPT_MS) return hit.rows
    const { mail } = await fullMail(account, id)
    let rows: MailSummary[]
    try {
      rows = await apiFor(account).thread(mail)
    } catch (e) {
      log(`thread on ${kindOf(account.id)}: ${(e as Error).message}`)
      rows = []
    }
    if (!rows.some((r) => r.id === id)) rows = threadOrder([...rows, mail])
    rows = rows.map(rowOf)
    threads.set(k, { at: Date.now(), rows })
    // A small map: the oldest go first.
    while (threads.size > 100) threads.delete(threads.keys().next().value as string)
    return rows
  }

  orca.panels.handle('mail.thread', async ({ accountId, id }) => {
    const account = await accountOf(accountId)
    return { mails: await within(threadOf(account, id), ANSWER_MS, slowAnswer) }
  })

  orca.panels.handle('mail.open', ({ accountId, id, unread }) => within(openMail(accountId, id, unread === true), ANSWER_MS, slowAnswer))

  /** `shownUnread`: the panel's row says unread (a search hit may not be among the kept rows). */
  async function openMail(accountId: string, id: string, shownUnread = false) {
    const account = await accountOf(accountId)
    const { mail } = await fullMail(account, id)
    // Everyone on an opened mail, but not your own mailboxes.
    const mine = new Set((await accounts()).map((a) => a.email.toLowerCase()))
    learn([mail.from, ...mail.to, ...mail.cc, ...mail.replyTo].filter((p) => !mine.has(p.email.toLowerCase())), 1, mail.date)
    // The kept copy may be from before a change elsewhere: the inbox row counts too.
    const row = inbox?.boxes.find((b) => b.accountId === accountId)?.mails.find((m) => m.id === id)
    if (mail.unread || row?.unread || shownUnread) {
      // Opening marks it read, as mail apps do. The mail shows even if this call fails.
      apiFor(account)
        .setRead(id, true)
        .then(() => changeMail(accountId, id, { unread: false }))
        .catch((e: Error) => log(`mark read failed: ${e.message}`))
    }
    const out: MailFull = { ...mail, unread: false }
    // A body over one answer goes in pieces (mail.bodyPiece), from the kept copy.
    const field: 'html' | 'text' | null = (out.html?.length ?? 0) > BODY_PIECE_CHARS ? 'html' : (out.text?.length ?? 0) > BODY_PIECE_CHARS ? 'text' : null
    if (!field) return { mail: out }
    const pieces = Math.ceil((out[field] ?? '').length / BODY_PIECE_CHARS)
    // The panel shows the HTML when there is one: the text would only make the answer bigger.
    return { mail: { ...out, [field]: '', ...(field === 'html' ? { text: null } : {}) }, body: { field, pieces } }
  }

  orca.panels.handle('mail.bodyPiece', async ({ accountId, id, field, index }) => {
    const text = opened.get(key(accountId, id))?.mail[field === 'html' ? 'html' : 'text']
    if (!text || !Number.isInteger(index) || index < 0 || index * BODY_PIECE_CHARS >= text.length) return { piece: null }
    return { piece: text.slice(index * BODY_PIECE_CHARS, (index + 1) * BODY_PIECE_CHARS) }
  })

  /**
   * Reads ahead the newest unread mails the panel shows, so they open at once. Gmail and Outlook
   * only: Apple Mail answers one script at a time, and Zoho gives a mail only as its whole source,
   * files included. PREFETCH_AT_ONCE at a time, one run at a time, and it stops at the first "too
   * many calls". A read does not mark a mail read (Gmail format=full, Graph GET).
   */
  let prefetching = false
  let prefetchPausedUntil = 0
  orca.panels.handle('mail.prefetch', async ({ mails }) => {
    if (prefetching || Date.now() < prefetchPausedUntil || !Array.isArray(mails)) return { ok: true as const }
    prefetching = true
    void (async () => {
      const list = await accounts()
      const todo: { account: Account; id: string }[] = []
      for (const ref of mails.slice(0, PREFETCH_MAX)) {
        const account = list.find((a) => a.id === ref?.accountId)
        if (!account || (account.provider !== 'gmail' && account.provider !== 'outlook') || typeof ref.id !== 'string') continue
        const k = key(account.id, ref.id)
        if (!opened.has(k) && !openedReads.has(k)) todo.push({ account, id: ref.id })
      }
      const next = async () => {
        for (let t = todo.shift(); t && Date.now() >= prefetchPausedUntil; t = todo.shift()) {
          await fullMail(t.account, t.id).catch((e: Fail) => {
            if (e.code === 'rate_limited' || e.status === 429) prefetchPausedUntil = Date.now() + PREFETCH_PAUSE_MS
          })
        }
      }
      await Promise.all(Array.from({ length: PREFETCH_AT_ONCE }, next))
    })()
      .catch((e: Error) => log(`read ahead: ${e.message}`))
      .finally(() => (prefetching = false))
    return { ok: true as const }
  })

  /**
   * An archive or read change the panel already shows as done. It answers when it is done, or
   * after SETTLE_MS at most: then it goes on behind, and only a failure is told to the panels
   * (`mail.failed`), so a slow mail server never runs into Orca's 30 s limit for a request.
   */
  async function settle(accountId: string, id: string, action: 'archive' | 'read', work: () => Promise<void>): Promise<{ ok: true }> {
    const first = await within(work().then(() => 'done' as const), SETTLE_MS, () => 'slow' as const, (e: Error) => {
      log(`${action} on ${kindOf(accountId)} failed after the answer: ${e.message}`)
      orca.panels.post('mail.failed', { accountId, id, action, error: e.message })
    })
    if (first === 'slow') log(`${action} on ${kindOf(accountId)} still running after ${SETTLE_MS} ms; it goes on behind`)
    return { ok: true }
  }

  /**
   * `work`, or after `ms` the `late` answer, so the panel hears back before Orca's 30 s limit.
   * Work that ends after that is left to finish; a later failure goes to `lateFailure` (or the log).
   */
  async function within<T>(work: Promise<T>, ms: number, late: () => T, lateFailure?: (e: Error) => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const out = await Promise.race([
      work.then(
        (value) => ({ value }),
        (error: Error) => ({ error })
      ),
      new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))
    ])
    clearTimeout(timer)
    if (out === null) {
      work.catch((e: Error) => {
        try {
          if (lateFailure) lateFailure(e)
          else log(`late: ${String(e?.message ?? e)}`)
        } catch {}
      })
      return late()
    }
    if ('error' in out) throw out.error
    return out.value
  }

  /** The kind of a mailbox for the log, never its address. */
  const kindOf = (accountId: string) => accountId.split(':')[0]

  const slowAnswer = () => {
    throw fail('unavailable', 'The mail server is slow right now. Try again in a moment.')
  }

  orca.panels.handle('mail.archive', async ({ accountId, id }) => {
    const api = apiFor(await accountOf(accountId))
    return settle(accountId, id, 'archive', async () => {
      await onMail(accountId, id, () => api.archive(id))
      changeMail(accountId, id, { archived: true })
    })
  })

  orca.panels.handle('mail.setRead', async ({ accountId, id, read }) => {
    const api = apiFor(await accountOf(accountId))
    return settle(accountId, id, 'read', async () => {
      await onMail(accountId, id, () => api.setRead(id, read))
      changeMail(accountId, id, { unread: !read })
    })
  })

  /**
   * A failed send whose mail may still have gone out: the connection broke or timed out after the
   * request left. The panel asks before sending it again.
   */
  const unclear = (e: Fail) => e.code === 'unavailable'

  orca.panels.handle('mail.send', async (out: Outgoing, context) => {
    const account = await accountOf(out.accountId)
    const to = splitRecipients(out.to)
    const cc = splitRecipients(out.cc)
    const bad = [...to.bad, ...cc.bad]
    if (bad.length) throw fail('invalid_params', `Not an email address: ${bad.join(', ')}`)
    if (!out.draft && to.people.length === 0 && cc.people.length === 0) throw fail('invalid_params', 'Add at least one recipient.')
    const api = apiFor(account)
    const sendId = randomBytes(6).toString('hex')
    // The answer and its follow-up go to the panel that sent, not to every open panel.
    const panel = { panel: context.panel.id }
    // Set just before the send call: a failure before it (token, the original's read) is a sure "not sent".
    let posted = false
    const maybeSent = (e: Fail) => posted && unclear(e)
    const work = (async () => {
      const reply = out.reply ? { mail: (await fullMail(account, out.reply.id)).mail, all: out.reply.all } : undefined
      posted = true
      await api.send({ to: to.people, cc: cc.people, subject: out.subject, text: out.body, reply }, out.draft)
      // A conversation shown again shows this mail too.
      threads.clear()
      // The Sent folder changed: the next look reads it again.
      if (!out.draft) {
        sentKept.delete(out.accountId)
        sentGen.set(out.accountId, (sentGen.get(out.accountId) ?? 0) + 1)
        sentAt.set(out.accountId, Date.now())
      }
      // People you write to are the best suggestions next time.
      learn([...to.people, ...cc.people], 3)
      return false
    })()
    let pending: boolean
    try {
      // Never an error while it may still go out: the panel would invite a second send.
      pending = await within(work, SEND_ANSWER_MS, () => true, (e: Fail) => {
        log(`send on ${kindOf(out.accountId)} failed after the answer: ${e.message}`)
        orca.panels.post('mail.failed', { accountId: out.accountId, id: out.reply?.id ?? '', action: 'send', error: e.message, outgoing: out, sendId, maybeSent: maybeSent(e) }, panel)
      })
    } catch (e) {
      if (maybeSent(e as Fail))
        throw fail(
          'unavailable',
          out.draft
            ? `Maybe saved: ${(e as Error).message} Check Drafts before you save it again.`
            : `Maybe sent: ${(e as Error).message} Check Sent before you send it again.`
        )
      throw e
    }
    if (pending) {
      work.then(() => orca.panels.post('mail.sent', { accountId: out.accountId, draft: out.draft, sendId }, panel)).catch(() => undefined)
      return { ok: true as const, pending: true, sendId }
    }
    return { ok: true as const }
  })

  orca.panels.handle('people.suggest', async ({ accountId, query, remote, exclude }) => {
    const q = query.trim()
    if (q.length < 2) return { people: [] }
    const index = await peopleIndex()
    // The rows of every kept inbox count too (who wrote to you).
    for (const b of inbox?.boxes ?? []) remember(index, b.mails.map((m) => m.from), 0, 0)
    if (remote) {
      const key = `${accountId}\n${q.toLowerCase()}`
      let hit = searched.get(key)
      if (!hit || Date.now() - hit.at > 60_000) {
        const account = await accountOf(accountId)
        // A search hit is found, not seen: only the people who match what is typed are kept, at
        // weight 0, so lists and newsletters on those mails do not crowd the suggestions.
        const mine = new Set((await accounts()).map((a) => a.email.toLowerCase()))
        // A slow search gives the people already known now; it is not kept, so the next ask retries.
        const raw = await within(apiFor(account).searchPeople(q), SEARCH_ANSWER_MS, () => null)
        if (raw === null) return { people: suggest(index, q, 8, exclude) }
        const found = raw.filter((p) => !mine.has(p.email.toLowerCase()) && score(p, q) > 0)
        hit = { at: Date.now(), people: found }
        searched.set(key, hit)
        if (searched.size > 200) searched.delete(searched.keys().next().value as string)
        learn(found, 0)
        remember(index, found, 0, 0)
      }
    }
    return { people: suggest(index, q, 8, exclude) }
  })

  orca.panels.handle('account.color', async ({ accountId, color }) => {
    if (color !== null && !/^#[0-9a-f]{6}$/i.test(color)) throw fail('invalid_params', 'A colour is #rrggbb.')
    await accountOf(accountId)
    const colors = await colorMap()
    if (color) colors[accountId] = color.toLowerCase()
    else delete colors[accountId]
    await store(COLORS_KEY, colors)
    orca.panels.post('accounts.changed', { at: Date.now() })
    return state()
  })

  /**
   * Images already asked for, by address (web) or mail and Content-ID (cid:). The promise is kept,
   * so the same image asked many times at once is fetched once. A "not now" answer is forgotten,
   * so it is tried again next time. Bounded by count and size.
   */
  const images = new Map<string, Promise<string | null>>()
  const imageSize = new Map<string, number>()
  let imageBytes = 0
  const IMAGE_CACHE_BYTES = 40 * 1024 * 1024
  const keep = (key: string, data: string | null) => {
    // Pushed out while it was on its way: nothing to count.
    if (!images.has(key)) return
    imageSize.set(key, data?.length ?? 0)
    imageBytes += data?.length ?? 0
    for (const k of images.keys()) {
      if (imageBytes <= IMAGE_CACHE_BYTES && images.size <= 500) break
      images.delete(k)
      imageBytes -= imageSize.get(k) ?? 0
      imageSize.delete(k)
    }
  }
  /**
   * The cid: images of recent mails, fetched once per mail. Each one leaves its mail's copy once it
   * is a data: URL in `images` (`done`), so it is not held twice.
   */
  const inlineByMail = new Map<string, { all: Promise<Record<string, string>>; done: Set<string> }>()

  /** One answer carries at most this much of an image's data: URL; a bigger one comes in pieces. */
  const PIECE_CHARS = 700_000
  const imageKey = (accountId: string, id: string, src: string) => {
    const clean = src.trim()
    return /^cid:/i.test(clean) ? `${accountId}\n${id}\n${clean.toLowerCase()}` : clean
  }

  /**
   * Attached files, downloaded once on the first ask and kept for a few mails: the panel then takes
   * them in pieces (one answer each), to show a picture or save a file.
   */
  const FILE_MAX_BYTES = 100 * 1024 * 1024
  type FileJob = { name: string; type: string; base64: string; image: string | null; size: number } | null
  const fileJobs = new Map<string, Promise<FileJob>>()
  /** Characters of base64 held per finished job; unfinished jobs are never pushed out. */
  const fileChars = new Map<string, number>()
  const FILE_CACHE_CHARS = 25 * 1024 * 1024
  /** When the panel last read a piece of each file: a file being read stays, however big. */
  const fileRead = new Map<string, number>()
  const FILE_READING_MS = 30_000
  const trimFiles = () => {
    let total = [...fileChars.values()].reduce((a, b) => a + b, 0)
    // The newest stays, however big (up to 100 MB): the panel still takes it in pieces.
    const newest = [...fileChars.keys()].pop()
    for (const [k, n] of fileChars) {
      if (k === newest) break
      if (total <= FILE_CACHE_CHARS && fileJobs.size <= 8) break
      if (Date.now() - (fileRead.get(k) ?? 0) < FILE_READING_MS) continue
      fileRead.delete(k)
      fileJobs.delete(k)
      fileChars.delete(k)
      total -= n
    }
  }

  /** The download of one attached file: the one already on its way or done, else a new one. */
  /**
   * `cap`: the largest file taken (the panel's FILE_MAX_BYTES; Copy mail takes bigger ones).
   * `raw`: the mail's source when the caller holds it (Apple Mail, Zoho), so it is not read again.
   */
  function fileJob(account: Account, id: string, index: number, cap = FILE_MAX_BYTES, raw?: unknown): Promise<FileJob> {
    const accountId = account.id
    const key = `${accountId}\n${id}\n${index}${cap === FILE_MAX_BYTES ? '' : `\n${cap}`}`
    let job = fileJobs.get(key)
    if (!job) {
      job = apiFor(account)
        .attachment(id, index, cap, raw ?? rawOf(accountId, id))
        .then((f): FileJob => {
          if (!f) return null
          // A picture is shown only when its bytes say so (never SVG or HTML).
          const head = Buffer.from(f.base64.slice(0, 64), 'base64')
          const pad = f.base64.endsWith('==') ? 2 : f.base64.endsWith('=') ? 1 : 0
          return { ...f, image: sniff(head), size: Math.floor((f.base64.length * 3) / 4) - pad }
        })
      fileJobs.set(key, job)
      job.then(
        (f) => {
          // Finished: it now counts against the cache, oldest finished out first.
          if (fileJobs.get(key) !== job) return
          fileChars.set(key, f?.base64.length ?? 0)
          trimFiles()
        },
        // A failed download is tried again on the next ask.
        () => fileJobs.get(key) === job && fileJobs.delete(key)
      )
    }
    return job
  }

  orca.panels.handle('mail.file', async ({ accountId, id, index }) => {
    if (!Number.isInteger(index) || index < 0 || index > 200) throw new Error('Unknown attachment.')
    const job = fileJob(await accountOf(accountId), id, index)
    // Still downloading: the panel asks again in a moment (Orca ends a request after 30 s).
    const f = await within<FileJob | 'wait'>(job, ANSWER_MS, () => 'wait')
    if (f === 'wait') return { wait: true as const }
    if (!f) return { missing: true as const }
    return { name: f.name, type: f.type, image: f.image, size: f.size, pieces: Math.ceil(f.base64.length / PIECE_CHARS) }
  })

  orca.panels.handle('mail.filePiece', async ({ accountId, id, index, piece }) => {
    const k = `${accountId}\n${id}\n${index}`
    fileRead.set(k, Date.now())
    const f = await (fileJobs.get(k) ?? Promise.resolve(null)).catch(() => null)
    if (!f || !Number.isInteger(piece) || piece < 0 || piece * PIECE_CHARS >= f.base64.length) return { data: null }
    return { data: f.base64.slice(piece * PIECE_CHARS, (piece + 1) * PIECE_CHARS) }
  })

  /** A piece of an image already fetched for `mail.image` (a newsletter banner of a few MB). */
  orca.panels.handle('mail.imagePiece', async ({ accountId, id, src, index }) => {
    const data = await (images.get(imageKey(accountId, id, src)) ?? Promise.resolve(null)).catch(() => null)
    if (!data || !Number.isInteger(index) || index < 0 || index * PIECE_CHARS >= data.length) return { piece: null }
    return { piece: data.slice(index * PIECE_CHARS, (index + 1) * PIECE_CHARS) }
  })

  orca.panels.handle('mail.image', async ({ accountId, id, src }) => {
    const account = await accountOf(accountId)
    const clean = src.trim()
    const isCid = /^cid:/i.test(clean)
    const key = imageKey(accountId, id, src)
    let pending = images.get(key)
    if (!pending) {
      pending = (async (): Promise<string | null> => {
        if (isCid) {
          const mailKey = `${accountId}\n${id}`
          let cid = clean.slice(4)
          try {
            cid = decodeURIComponent(cid)
          } catch {}
          const wanted = cidOf(cid)
          let entry = inlineByMail.get(mailKey)
          // Given out before and pushed out of `images` since: the mail's images are read again.
          if (entry?.done.has(wanted)) {
            inlineByMail.delete(mailKey)
            entry = undefined
          }
          if (!entry) {
            const all = apiFor(account).inlineImages(id, MAX_IMAGE_BYTES, rawOf(accountId, id))
            const made = { all, done: new Set<string>() }
            entry = made
            inlineByMail.set(mailKey, made)
            // A few mails only: their images are held whole until the next mails push them out.
            if (inlineByMail.size > 2) inlineByMail.delete(inlineByMail.keys().next().value as string)
            // A failed read is tried again next time.
            all.catch(() => inlineByMail.get(mailKey) === made && inlineByMail.delete(mailKey))
          }
          const record = await entry.all
          const found = record[wanted]
          const data = found ? toDataUrl(Buffer.from(found, 'base64')) : null
          // Now held as a data: URL in `images`: the mail's copy lets it go.
          if (found) {
            delete record[wanted]
            entry.done.add(wanted)
          }
          keep(key, data)
          return data
        }
        if (!/^https?:/i.test(clean)) {
          keep(key, null)
          return null
        }
        const r = await fetchImage(clean)
        if (r.final) keep(key, r.data)
        else images.delete(key)
        return r.data
      })()
      images.set(key, pending)
      pending.catch(() => images.delete(key))
    }
    // Too slow (a hop chain, a big mail): no image now; the fetch may still land in the cache.
    const LATE = Symbol('late')
    const data = await within<string | null | typeof LATE>(pending, ANSWER_MS, () => LATE).catch(() => null)
    // Still on its way: the panel may ask once more (a "no" is final and not asked again).
    if (data === LATE) return { data: null, later: true }
    // Bigger than one answer: the panel asks for the pieces.
    if (data && data.length > PIECE_CHARS) return { data: null, pieces: Math.ceil(data.length / PIECE_CHARS) }
    return { data }
  })

  /** What a reply starts with: who it goes to and its subject. The panel fills its fields with it. */
  /** A web link in Orca's own browser (the panel asked the person where to open it). */
  orca.panels.handle('clipboard.copy', async ({ text }) => {
    if (typeof text !== 'string' || !text || text.length > 20_000) throw fail('invalid_params', 'Nothing to copy.')
    await copier(text, [], await copyDir())
    return { ok: true as const }
  })

  /**
   * "Copy mail": the mail as text, and on macOS its attached files, on the clipboard. Files not
   * downloaded by COPY_FILES_MS go by name only, so the answer comes within COPY_ANSWER_MS (the
   * panel waits 120 s). Too late, or the panel gone: the clipboard is left alone.
   */
  orca.panels.handle('mail.copy', async ({ accountId, id, textOnly }, context) => {
    let late = false
    try {
      return await within(copyMail(accountId, id, Date.now(), () => late || context?.signal?.aborted === true, textOnly === true), COPY_ANSWER_MS, () => {
        late = true
        throw fail('unavailable', 'Copying took too long. Try again in a moment.')
      })
    } finally {
      // Answered (or failed): nothing is copied after this.
      late = true
    }
  })

  /**
   * The messages of "Copy mail": the whole conversation, oldest first, each one read in full (for
   * its text and its files). Messages not read by COPY_THREAD_MS are counted in `missing`.
   */
  async function readConversation(account: Account, mail: MailFull, started: number): Promise<{ parts: { id: string; mail: MailFull }[]; missing: number }> {
    const deadline = started + COPY_THREAD_MS
    const rows = (await within(threadOf(account, mail.id).catch(() => null), Math.max(0, deadline - Date.now()), () => null)) ?? [mail]
    const read = new Map<string, MailFull>([[mail.id, mail]])
    const queue = rows.filter((r) => r.id !== mail.id)
    const next = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const left = deadline - Date.now()
        if (left <= 0) return
        // Read without keeping it, so the mails kept for the panel (and the copied mail's source,
        // for its files) stay kept.
        const kept = opened.get(key(account.id, r.id))?.mail
        const m = kept ?? (await within(apiFor(account).get(r.id).then(({ raw: _raw, ...full }) => full as MailFull).catch(() => null), left, () => null))
        if (m) read.set(r.id, m)
      }
    }
    // Apple Mail and Zoho read one source at a time.
    const atOnce = account.provider === 'gmail' || account.provider === 'outlook' ? 3 : 1
    await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, next))
    const parts = rows.flatMap((r) => (read.has(r.id) ? [{ id: r.id, mail: read.get(r.id) as MailFull }] : []))
    return { parts: parts.length ? parts : [{ id: mail.id, mail }], missing: parts.length ? rows.length - parts.length : 0 }
  }

  async function copyMail(accountId: string, id: string, started: number, stopped: () => boolean, onlyText = false): Promise<{ files: number; skipped: number; textOnly: boolean }> {
    const account = await accountOf(accountId)
    const { mail } = await within(fullMail(account, id), ANSWER_MS, slowAnswer)
    const { parts, missing } = await readConversation(account, mail, started)
    // Every message's attached files (not the pictures inside a body), each file once: a forward
    // carries the same files again. The newest messages first, so their files fit the limits.
    type Wanted = { mailId: string; index: number; name: string; size: number }
    const names = new Map<string, string[]>()
    const wanted: Wanted[] = []
    const seen = new Set<string>()
    for (const p of [...parts].reverse()) {
      const files = p.mail.files ?? []
      const inline = pickFiles(files, p.mail.html).inline
      names.set(p.id, files.filter((_, i) => !inline.includes(i)).map((f) => f.name))
      files.forEach((f, index) => {
        if (inline.includes(index)) return
        const same = `${f.name.toLowerCase()}\n${f.size}`
        // Two files of one name are one only when the size says so too (a size of 0 is not known).
        if (f.size > 0 && seen.has(same)) return
        seen.add(same)
        wanted.push({ mailId: p.id, index, name: f.name, size: f.size })
      })
    }
    const text = threadText(parts.map((p) => ({ mail: p.mail, files: names.get(p.id) ?? [] })), missing)
    const plan = pickFiles(wanted, null, { maxFiles: COPY_MAX_FILES, maxBytes: COPY_MAX_BYTES, perFile: COPY_MAX_BYTES })
    const hasFiles = wanted.length > 0
    const dir = await copyDir()
    // "Copy text": the text alone, for a text field (with files, the clipboard's text is their names).
    if (onlyText || !copiesFiles() || !plan.take.length) {
      if (stopped()) throw fail('cancelled', 'Copy stopped.')
      await copier(text, [], dir)
      return { files: 0, skipped: copiesFiles() && !onlyText ? plan.skipped.length : 0, textOnly: hasFiles && !onlyText && !copiesFiles() }
    }
    // Apple Mail and Zoho read a file out of the mail's whole source: one read per mail, not per file.
    const sources = account.provider === 'applemail' || account.provider === 'zoho'
    let held: { id: string; raw: unknown } | null = null
    const sourceOf = async (mailId: string): Promise<unknown> => {
      if (!sources || rawOf(account.id, mailId) !== undefined) return undefined
      if (held?.id !== mailId) {
        held = null
        const raw = await apiFor(account).get(mailId).then((m) => m.raw).catch(() => undefined)
        held = { id: mailId, raw }
      }
      return held.raw
    }
    // A few downloads at once; each one shared with the panel's own (mail.file).
    const deadline = started + COPY_FILES_MS
    const got = new Map<number, ClipFile>()
    let bytes = 0
    const queue = [...plan.take]
    const next = async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        const left = deadline - Date.now()
        if (left <= 0 || stopped()) return
        const w = wanted[i]
        const f = await within(
          sourceOf(w.mailId).then((raw) => fileJob(account, w.mailId, w.index, COPY_MAX_BYTES, raw)).catch(() => null),
          left,
          () => null
        )
        if (!f || bytes + f.size > COPY_MAX_BYTES) continue
        bytes += f.size
        got.set(i, { name: fitName(w.name || f.name), data: Buffer.from(f.base64, 'base64') })
      }
    }
    // Zoho and Apple Mail read each file out of the whole source: one at a time, to hold one copy.
    const atOnce = account.provider === 'gmail' || account.provider === 'outlook' ? COPY_AT_ONCE : 1
    await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, next))
    // The last mail's source is not needed any more (it can be 100 MB and more).
    held = null
    // On the clipboard in the conversation's order (oldest message first).
    const order = [...plan.take].sort((a, b) => parts.findIndex((p) => p.id === wanted[a].mailId) - parts.findIndex((p) => p.id === wanted[b].mailId) || wanted[a].index - wanted[b].index)
    const files = order.flatMap((i) => (got.has(i) ? [got.get(i) as ClipFile] : []))
    if (stopped()) throw fail('cancelled', 'Copy stopped.')
    // The files could not be written (disk full, a name the disk refuses): the text still goes.
    // The text goes as a file too, named after the subject: pasted in Orca everything comes as files.
    const textFile = `${(parts[parts.length - 1]?.mail.subject || 'mail').replace(/^\s*((re|fw|fwd|r|i|aw|wg|tr|rv|sv)\s*:\s*)+/i, '').slice(0, 120) || 'mail'}.txt`
    const done = await copier(text, files, dir, { textFile }).catch(async (e: Error) => {
      // No clipboard at all: trying the text again would only fail again.
      if (!files.length || stopped() || (e as Fail).code === 'unavailable') throw e
      log(`copy: files not copied: ${e.message}`)
      return copier(text, [], dir)
    })
    if (!done.files && files.length) return { files: 0, skipped: 0, textOnly: true }
    return { files: done.files ? files.length : 0, skipped: plan.skipped.length + plan.take.length - files.length, textOnly: false }
  }

  orca.panels.handle('link.orca', async ({ url }) => {
    await openInOrca(String(url ?? ''), undefined, await focusedWorktree(() => orca.host.call('workspace.readContext')))
    return { ok: true as const }
  })

  /**
   * Search across mailboxes, all at once. Each mailbox answers within SEARCH_MAIL_MS or is listed
   * in `failed`; the others still show. Newest first, at most SEARCH_LIMIT per mailbox.
   */
  orca.panels.handle('mail.search', async ({ query, view }) => {
    const q = query.trim().slice(0, 200)
    if (q.length < 2) return { results: [], failed: [] }
    await hydrate()
    const list = (await accounts()).filter((a) => view === 'all' || a.id === view)
    const failed: string[] = []
    const found = await Promise.all(
      list.map((a) => {
        const known = new Map((inbox?.boxes.find((b) => b.accountId === a.id)?.mails ?? []).map((m) => [m.id, m] as const))
        return within(apiFor(a).searchMail(q, SEARCH_LIMIT, known), SEARCH_MAIL_MS, () => null)
          .catch((e: Error) => {
            log(`search on ${kindOf(a.id)}: ${e.message}`)
            return null
          })
          .then((rows) => {
            if (rows === null) failed.push(a.email)
            return rows ?? []
          })
      })
    )
    return { results: found.flat().sort((x, y) => y.date - x.date), failed }
  })

  orca.panels.handle('mail.replyTo', ({ accountId, id, all }) =>
    within(
      (async () => {
        const account = await accountOf(accountId)
        const { mail } = await fullMail(account, id)
        const { to, cc } = replyRecipients(mail, account.email, all)
        return { to: to.map(formatPerson).join(', '), cc: cc.map(formatPerson).join(', '), subject: replySubject(mail.subject) }
      })(),
      ANSWER_MS,
      slowAnswer
    )
  )
}
