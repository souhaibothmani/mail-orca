// Notifications that open the right place on click. Shared by the Orca plugins (mail, Slack,
// WhatsApp, calendar): copy this file as it is; each plugin passes its own icon and target.
//
// Orca's own notifications (notifications.show) carry a title and a plain body, put the plugin id
// in front, and tell the plugin nothing about a click. So, on a Mac with `alerter`
// (brew install vjeantet/tap/alerter), the worker shows a native notification itself: the
// plugin's icon, a title, a subtitle, the text. A click brings Orca to the front and posts
// `notify.open` with the target to the plugin's panels. Without alerter (or off a Mac), Orca's
// notification is shown and the target waits: a panel that comes back within a minute opens it.
// Nothing in Orca is changed.

/** Where to go on a click; each plugin decides its shape (a chat id, a mail, a meeting). */
export type Target = { [key: string]: string | number | boolean | null }

export type Note = {
  /** Who or what, e.g. "Ruben Van Dam". */
  title: string
  /** Where, e.g. "#knowledge-foundation · BOI" or the mailbox. */
  subtitle?: string
  /** The text itself, one or two lines. */
  body: string
  target: Target
  /** Notifications of one group replace each other (one chat, one meeting). */
  group?: string
}

/** What the worker needs from Orca. */
type Host = {
  host: { call(method: 'notifications.show', params: { title: string; body?: string }): Promise<unknown> }
  panels: { post(event: 'notify.open', payload: { target: Target }): void }
  log(message: string): void
}

/** Where Homebrew puts alerter, on Apple silicon and on Intel. */
const ALERTER_PATHS = ['/opt/homebrew/bin/alerter', '/usr/local/bin/alerter']
/** A native notification waits this long for a click, then its process ends. */
const WAIT_S = 900
/** At most this many native notifications wait at once; the oldest gives way. */
const MAX_WAITING = 8
/** A target from the fallback opens if a panel comes back within this time. */
const PENDING_MS = 60_000

/** One line, no control characters, at most `max` characters, with an ellipsis when cut. */
export function clip(text: string, max: number): string {
  const one = text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

/** The alerter command line for a note (exported for tests). */
export function alerterArgs(note: Note, icon: string | null, sender: string): string[] {
  const args = ['-title', clip(note.title, 80) || sender, '-message', clip(note.body, 300) || ' ', '-timeout', String(WAIT_S), '-json']
  if (note.subtitle) args.push('-subtitle', clip(note.subtitle, 80))
  if (icon) args.push('-appIcon', icon)
  if (note.group) args.push('-group', `${sender}:${note.group}`.slice(0, 120))
  return args
}

/** Whether alerter's answer is a click on the notification (JSON, or the older @WORDS form). */
export function wasClicked(stdout: string): boolean {
  const out = stdout.trim()
  try {
    const json = JSON.parse(out) as { activationType?: string }
    return json.activationType === 'contentsClicked' || json.activationType === 'actionClicked'
  } catch {
    return out === '@CONTENTCLICKED' || out === '@ACTIONCLICKED'
  }
}

export type Notifier = {
  show(note: Note): Promise<void>
  /** The target a fallback notification left, once, if it is recent. */
  takePending(): Target | null
  dispose(): void
}

/**
 * @param sender a short name for groups and logs, e.g. "mail-orca"
 * @param iconUrl the plugin's PNG icon, e.g. new URL('../assets/notify.png', import.meta.url)
 * @param appName the app a click brings to the front (Orca's name in /Applications)
 */
export function createNotifier(orca: Host, sender: string, iconUrl: URL | null, appName = 'Orca'): Notifier {
  let alerter: Promise<string | null> | null = null
  const waiting: { kill(): void }[] = []
  let pending: { target: Target; at: number } | null = null

  const findAlerter = () =>
    (alerter ??= (async () => {
      if (process.platform !== 'darwin') return null
      const fs = await import('node:fs')
      for (const p of ALERTER_PATHS) {
        try {
          await fs.promises.access(p, fs.constants.X_OK)
          return p
        } catch {}
      }
      return null
    })().catch(() => null))

  const iconPath = async (): Promise<string | null> => {
    if (!iconUrl) return null
    try {
      const { fileURLToPath } = await import('node:url')
      return fileURLToPath(iconUrl)
    } catch {
      return null
    }
  }

  /** Brings Orca to the front and tells the panels where to go. */
  const open = async (target: Target) => {
    try {
      const { execFile } = await import('node:child_process')
      execFile('/usr/bin/open', ['-a', appName], {}, () => undefined)
    } catch {}
    pending = { target, at: Date.now() }
    orca.panels.post('notify.open', { target })
  }

  const native = async (bin: string, note: Note) => {
    const { spawn } = await import('node:child_process')
    const child = spawn(bin, alerterArgs(note, await iconPath(), sender), { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout?.on('data', (c: Uint8Array) => (out += Buffer.from(c).toString('utf8')))
    const entry = { kill: () => child.kill() }
    waiting.push(entry)
    while (waiting.length > MAX_WAITING) waiting.shift()?.kill()
    child.on('error', (e: Error) => orca.log(`alerter: ${e.message}`))
    child.on('close', () => {
      const i = waiting.indexOf(entry)
      if (i >= 0) waiting.splice(i, 1)
      if (wasClicked(out)) void open(note.target)
    })
  }

  return {
    async show(note) {
      const bin = await findAlerter()
      if (bin) {
        try {
          await native(bin, note)
          return
        } catch (e) {
          orca.log(`native notification failed, using Orca's: ${(e as Error).message}`)
        }
      }
      // Orca's own: title and body only. The target waits for a panel to come back.
      const title = clip(note.subtitle ? `${note.title} · ${note.subtitle}` : note.title, 110)
      pending = { target: note.target, at: Date.now() }
      await orca.host.call('notifications.show', { title, body: clip(note.body, 300) }).catch((e: Error) => orca.log(`notification failed: ${e.message}`))
    },
    takePending() {
      const p = pending
      pending = null
      return p && Date.now() - p.at < PENDING_MS ? p.target : null
    },
    dispose() {
      for (const w of waiting.splice(0)) w.kill()
    }
  }
}
