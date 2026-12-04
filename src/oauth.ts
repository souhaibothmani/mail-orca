// Sign-in for Google, Microsoft and Zoho: OAuth 2 with PKCE and a loopback redirect, as desktop apps do.
// The worker listens on 127.0.0.1 for the browser to come back; when it cannot (no server, a
// browser that will not reach it) the panel pastes the address the browser landed on.
import { createHash, randomBytes } from 'node:crypto'
import type { Provider } from './protocol'

/** The providers that sign in with OAuth (Apple Mail keeps its own sign-in). */
export type OAuthProvider = Exclude<Provider, 'applemail'>

export type OAuthApp = {
  clientId: string
  clientSecret?: string
  /** Zoho only: the data centre where the app was made, e.g. "zoho.eu" (see ZOHO_REGIONS). */
  region?: string
}

export type Tokens = { access: string; refresh: string | null; expiresAt: number }

type Fail = Error & { code?: string; status?: number }

export function fail(code: string, message: string, status?: number): Fail {
  const error: Fail = new Error(message)
  error.code = code
  if (status !== undefined) error.status = status
  return error
}

export const GMAIL_SCOPES = [
  'openid',
  'email',
  'profile',
  // Read, archive (labels), drafts and send. Not mail.google.com: the plugin never deletes for good.
  'https://www.googleapis.com/auth/gmail.modify'
]

export const OUTLOOK_SCOPES = [
  'openid',
  'email',
  'profile',
  'offline_access',
  'https://graph.microsoft.com/User.Read',
  'https://graph.microsoft.com/Mail.ReadWrite',
  'https://graph.microsoft.com/Mail.Send'
]

/** Read and change mail (read, archive, drafts, send), and see the account and its folders. */
export const ZOHO_SCOPES = ['ZohoMail.accounts.READ', 'ZohoMail.folders.READ', 'ZohoMail.messages.ALL']

/**
 * Zoho's data centres, by domain. Accounts live in one; the app is made in the console of one
 * (api-console.<domain>), and the sign-in starts there. Mail answers at mail.<domain>.
 */
export const ZOHO_REGIONS: Record<string, string> = {
  'zoho.eu': 'Europe',
  'zoho.com': 'United States',
  'zoho.in': 'India',
  'zoho.com.au': 'Australia',
  'zoho.jp': 'Japan',
  'zohocloud.ca': 'Canada',
  'zoho.sa': 'Saudi Arabia',
  'zoho.uk': 'United Kingdom',
  'zoho.com.cn': 'China'
}

/**
 * Zoho matches the redirect address exactly, port included: the app registers this one, and the
 * worker listens on this port (when it is taken, the panel takes the address by hand).
 */
export const ZOHO_PORT = 47913
export const ZOHO_REDIRECT = `http://localhost:${ZOHO_PORT}/`

/** A known Zoho region, or null: the token goes nowhere else. */
export function zohoRegion(value: string | null | undefined): string | null {
  return value && Object.hasOwn(ZOHO_REGIONS, value) ? value : null
}

/**
 * The region of the account that signed in: Zoho names its accounts server in the redirect
 * (`accounts-server=https://accounts.zoho.eu`) when it is not the app's own. Only a known one.
 */
export function zohoRegionFrom(redirect: string, fallback: string): string {
  try {
    const server = new URL(redirect.trim()).searchParams.get('accounts-server')
    if (!server) return fallback
    const u = new URL(server)
    const region = u.protocol === 'https:' && u.hostname.startsWith('accounts.') && !u.port ? zohoRegion(u.hostname.slice('accounts.'.length)) : null
    if (!region) throw fail('invalid_params', 'The sign-in came back from an unknown Zoho server. Start again.')
    return region
  } catch (e) {
    if ((e as Fail).code) throw e
    return fallback
  }
}

const ENDPOINTS: Record<Exclude<OAuthProvider, 'zoho'>, { auth: string; token: string; scopes: string[] }> = {
  gmail: {
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scopes: GMAIL_SCOPES
  },
  // `common`: personal accounts (outlook.com, hotmail) and work ones, when the app allows them.
  outlook: {
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: OUTLOOK_SCOPES
  }
}

/** Where a provider signs in and renews; Zoho's depend on the region. */
function endpoints(provider: OAuthProvider, region: string | undefined): { auth: string; token: string; scopes: string[]; sep: string } {
  if (provider !== 'zoho') return { ...ENDPOINTS[provider], sep: ' ' }
  const r = zohoRegion(region)
  if (!r) throw fail('invalid_params', 'This Zoho login app has no region. Edit it and pick where it was made.')
  return { auth: `https://accounts.${r}/oauth/v2/auth`, token: `https://accounts.${r}/oauth/v2/token`, scopes: ZOHO_SCOPES, sep: ',' }
}

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export type Flow = {
  id: string
  provider: OAuthProvider
  verifier: string
  state: string
  redirectUri: string
  url: string
  /** Zoho: the app's region, where the sign-in started. */
  region?: string
}

/**
 * The browser address for a sign-in. Google wants 127.0.0.1 with the port; Microsoft matches the
 * registered http://localhost on any port; Zoho matches its one address exactly (ZOHO_REDIRECT).
 */
export function makeFlow(provider: OAuthProvider, app: OAuthApp, port: number): Flow {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))
  const redirectUri = provider === 'gmail' ? `http://127.0.0.1:${port}/` : provider === 'zoho' ? ZOHO_REDIRECT : `http://localhost:${port}/`
  const e = endpoints(provider, app.region)
  const params = new URLSearchParams({
    client_id: app.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: e.scopes.join(e.sep),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  })
  if (provider === 'gmail' || provider === 'zoho') {
    // A refresh token every time, so a mailbox added again keeps working.
    params.set('access_type', 'offline')
    params.set('prompt', 'consent')
  } else {
    params.set('prompt', 'select_account')
  }
  return { id: b64url(randomBytes(9)), provider, verifier, state, redirectUri, url: `${e.auth}?${params}`, ...(provider === 'zoho' ? { region: app.region } : {}) }
}

/** The code from the address the browser landed on, checked against the flow's state. */
export function codeFrom(flow: Flow, redirect: string): string {
  let url: URL
  try {
    url = new URL(redirect.trim())
  } catch {
    throw fail('invalid_params', 'Paste the whole address from the browser bar (it starts with http://).')
  }
  // The state first: a request that is not this sign-in's says nothing about it.
  if (url.searchParams.get('state') !== flow.state) throw fail('invalid_params', 'This address is from another sign-in. Start again.')
  const error = url.searchParams.get('error')
  if (error) throw fail('not_permitted', `Sign-in refused: ${url.searchParams.get('error_description') ?? error}`)
  const code = url.searchParams.get('code')
  if (!code) throw fail('invalid_params', 'The address has no code. Paste the address the browser shows after you allow access.')
  return code
}

async function tokenCall(provider: OAuthProvider, app: OAuthApp, body: Record<string, string>): Promise<Tokens & { idToken?: string }> {
  const url = endpoints(provider, app.region).token
  const form = new URLSearchParams({ client_id: app.clientId, ...body })
  if (app.clientSecret) form.set('client_secret', app.clientSecret)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      // Short: a renewal happens inside a panel request, which Orca ends after 30 s.
      signal: AbortSignal.timeout(12_000)
    })
  } catch (error) {
    throw fail('unavailable', `Cannot reach the sign-in server: ${(error as Error).message}`)
  }
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>
  // Zoho answers 200 with {"error": …} when it refuses.
  if (!response.ok || (typeof json.error === 'string' && !json.access_token)) {
    const why = String(json.error_description ?? json.error ?? response.status).split('\n')[0].slice(0, 300)
    // invalid_grant: the refresh token was revoked or expired. The mailbox must sign in again.
    const code = json.error === 'invalid_grant' || json.error === 'invalid_code' ? 'not_permitted' : 'action_failed'
    throw fail(code, `Sign-in failed: ${why}`, response.status)
  }
  return {
    access: String(json.access_token),
    refresh: typeof json.refresh_token === 'string' ? json.refresh_token : null,
    expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    idToken: typeof json.id_token === 'string' ? json.id_token : undefined
  }
}

/** `region`: Zoho, where the account lives (its token server); the app's own by default. */
export function exchange(flow: Flow, app: OAuthApp, code: string, region?: string) {
  return tokenCall(flow.provider, region ? { ...app, region } : app, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: flow.redirectUri,
    code_verifier: flow.verifier,
    ...(flow.provider === 'outlook' ? { scope: OUTLOOK_SCOPES.join(' ') } : {})
  })
}

/** `region`: Zoho, where the account lives. */
export function refresh(provider: OAuthProvider, app: OAuthApp, refreshToken: string, region?: string) {
  return tokenCall(provider, region ? { ...app, region } : app, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    ...(provider === 'outlook' ? { scope: OUTLOOK_SCOPES.join(' ') } : {})
  })
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const PAGE = (title: string, line: string) =>
  `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title>` +
  `<body style="font:16px system-ui;background:#1b1b1b;color:#e8e8e8;display:grid;place-items:center;height:90vh">` +
  `<div><h2>${escape(title)}</h2><p>${escape(line)}</p></div>`

export type Listener = { port: number; close(): void }

/**
 * A server on 127.0.0.1 (and ::1, as some browsers resolve localhost there first) that hands each
 * request with a code or an error to `onRedirect` until one signs in; then it closes. A request
 * that fails (another sign-in's state, a refusal) does not end it. Null when Node's http is not
 * there: the panel then asks for the address by hand.
 */
export async function listen(
  onRedirect: (url: string) => Promise<string | null>,
  log: (m: string) => void,
  /** Whether a request belongs to this sign-in (its state); others get a 404 and change nothing. */
  accepts: (params: URLSearchParams) => boolean,
  /** A fixed port (Zoho); 0 = any free one. */
  fixedPort = 0
): Promise<Listener | null> {
  let http: typeof import('node:http')
  try {
    http = await import('node:http')
  } catch {
    return null
  }
  const servers: import('node:http').Server[] = []
  let done = false
  const close = () => {
    for (const s of servers) s.close()
  }
  const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    const url = `http://127.0.0.1${req.url ?? '/'}`
    let params: URLSearchParams
    try {
      params = new URL(url).searchParams
    } catch {
      // A throw here would be uncaught and stop the worker.
      res.writeHead(400).end()
      return
    }
    if (done || (!params.has('code') && !params.has('error')) || !accepts(params)) {
      res.writeHead(404).end()
      return
    }
    onRedirect(url)
      .then((problem) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        if (problem) {
          res.end(PAGE('Not connected', problem))
          return
        }
        done = true
        res.end(PAGE('Mailbox connected', 'You can close this tab and go back to Orca.'))
        setTimeout(close, 500)
      })
      .catch((e: Error) => {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(PAGE('Not connected', e.message))
      })
  }
  const start = (host: string, port: number) =>
    new Promise<number>((resolve, reject) => {
      const server = http.createServer(handler)
      server.once('error', reject)
      server.listen(port, host, () => {
        // The worker process stays up for Orca anyway; the port alone must not keep it alive.
        server.unref()
        servers.push(server)
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  try {
    // A fixed port may still be held a moment by the sign-in just closed: one more try.
    const port = await start('127.0.0.1', fixedPort).catch(async (e: Error) => {
      if (!fixedPort) throw e
      await new Promise((r) => setTimeout(r, 400))
      return start('127.0.0.1', fixedPort)
    })
    // ::1 on the same port is a bonus: a machine without IPv6 just skips it.
    await start('::1', port).catch((e: Error) => log(`no ::1 listener: ${e.message}`))
    // Ten minutes to sign in, then the port closes.
    const timer = setTimeout(close, 10 * 60_000) as unknown as { unref?: () => void }
    timer.unref?.()
    return { port, close }
  } catch (e) {
    log(`loopback server failed: ${(e as Error).message}`)
    close()
    return null
  }
}

/** The email and name inside a Google or Microsoft id_token (already trusted: it came over TLS). */
export function idClaims(idToken: string | undefined): { email: string; name: string } | null {
  if (!idToken) return null
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
    const email = payload.email ?? payload.preferred_username
    return email ? { email: String(email), name: String(payload.name ?? '') } : null
  } catch {
    return null
  }
}
