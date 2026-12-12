// Notifications with a click target (src/notify.ts), run by `orca plugin test .`.
import { afterEach, assert, test } from 'orca/testing'
import * as N from './notify'

test('text: one line, no control characters, cut with an ellipsis', () => {
  assert.equal(N.clip('  Hi\nthere\t\u0007you  ', 50), 'Hi there you')
  assert.equal(N.clip('abcdefghij', 6), 'abcde…')
  assert.equal(N.clip('', 5), '')
})

test('alerter: the app, who and where, the text, icon and group; a click is told apart from a close', () => {
  const args = N.alerterArgs(
    { title: 'Ruben Van Dam', subtitle: '#knowledge-foundation', body: 'Can you\nlook at this?', target: { chat: 'C1' }, group: 'C1' },
    '/plugins/slack/assets/notify.png',
    'slack-orca',
    'Slack'
  )
  assert.deepEqual(args, [
    '--title=Slack',
    '--message=Can you look at this?',
    '--timeout=900',
    '--json',
    '--subtitle=Ruben Van Dam · #knowledge-foundation',
    '--app-icon=/plugins/slack/assets/notify.png',
    '--group=slack-orca:C1',
    '--sound=default'
  ])
  // The sound a person picked in Settings, or none at all.
  assert.ok(N.alerterArgs({ title: 'T', body: 'B', target: {} }, null, 'mail-orca', 'Mail', 'Glass').includes('--sound=Glass'))
  assert.ok(!N.alerterArgs({ title: 'T', body: 'B', target: {} }, null, 'mail-orca', 'Mail', 'none').some((a) => a.startsWith('--sound')))
  assert.equal(N.soundOf({ settings: { notificationSound: 'Hero' } }), 'Hero')
  assert.equal(N.soundOf({ settings: { notificationSound: 'nope' } }), 'default')
  // An empty title falls back to the plugin, an empty text to a space (alerter needs one).
  const bare = N.alerterArgs({ title: '', body: '', target: {} }, null, 'mail-orca', '')
  assert.deepEqual(bare.slice(0, 2), ['--title=mail-orca', '--message= '])
  // A text that starts with "-" stays a value, never an option.
  assert.equal(N.alerterArgs({ title: 'x', body: '--json', target: {} }, null, 'x', '-50% off')[0], '--title=-50% off')
  // The app's name is not repeated on the second line.
  assert.equal(N.noteLines({ title: 'Mail', subtitle: 'sam@acme.test', body: 'x', target: {} }, 'Mail').who, 'sam@acme.test')
  assert.equal(N.wasClicked('{"activationType":"contentsClicked","activationAt":"x"}'), true)
  assert.equal(N.wasClicked('{"activationType":"closed"}'), false)
  assert.equal(N.wasClicked('{"activationType":"timeout"}'), false)
  assert.equal(N.wasClicked('@CONTENTCLICKED\n'), true)
  assert.equal(N.wasClicked('@CLOSED'), false)
})

test("without alerter: Orca's notification, and the target waits once for a panel", async () => {
  const shown: { title: string; body?: string }[] = []
  const notifier = N.createNotifier(
    {
      host: { call: async (m: string, params: object) => void (m === 'notifications.show' && shown.push(params as { title: string; body?: string })) },
      panels: { post: () => undefined },
      log: () => undefined
    },
    'mail-orca',
    null,
    { alerter: null, app: 'Mail' }
  )
  await notifier.show({ title: 'Nora Vale', subtitle: 'Q1 plan', body: 'Hi Sam,\nthe numbers', target: { accountId: 'gmail:a', id: 'm1' } })
  assert.deepEqual(shown, [{ title: 'Mail', body: 'Nora Vale · Q1 plan\nHi Sam, the numbers' }])
  assert.deepEqual(notifier.takePending(), { accountId: 'gmail:a', id: 'm1' })
  assert.equal(notifier.takePending(), null, 'once')
  notifier.dispose()
})

/** A fake alerter: a shell script that answers like the real one would. */
const dirs: string[] = []
afterEach(async () => {
  const fs = await import('node:fs')
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

async function fakeAlerter(name: string, script: string): Promise<string> {
  const fs = await import('node:fs')
  const dir = fs.mkdtempSync(`${(await import('node:os')).tmpdir()}/alerter-`)
  dirs.push(dir)
  const path = `${dir}/${name}`
  fs.writeFileSync(path, `#!/bin/sh\n${script}\n`)
  fs.chmodSync(path, 0o755)
  return path
}

function host() {
  const shown: { title: string; body?: string }[] = []
  const posts: unknown[] = []
  const logs: string[] = []
  return {
    shown,
    posts,
    logs,
    api: {
      // Only notifications count; `settings.get` (the sound) answers nothing, as with no setting.
      host: { call: async (m: string, p: object) => void (m === 'notifications.show' && shown.push(p as { title: string; body?: string })) },
      panels: { post: (_e: 'notify.open', p: { target: N.Target }) => void posts.push(p) },
      log: (m: string) => void logs.push(m)
    }
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const note = (group: string, id: string): N.Note => ({ title: 'T', body: 'B', target: { id }, group })

test('alerter answers: a click opens, a bad exit or a quick silence falls back, a slow close does not', async () => {
  const clicked = host()
  const n1 = N.createNotifier(clicked.api, 'x', null, { alerter: await fakeAlerter('click', `echo '{"activationType":"contentsClicked"}'`) })
  await n1.show(note('g', '1'))
  await wait(300)
  assert.deepEqual(clicked.posts, [{ target: { id: '1' } }])
  assert.deepEqual(clicked.shown, [])

  const broken = host()
  const n2 = N.createNotifier(broken.api, 'x', null, { alerter: await fakeAlerter('bad', 'echo "Error: Unknown option" >&2; exit 64') })
  await n2.show(note('g', '2'))
  await wait(300)
  assert.equal(broken.shown.length, 1, 'an alerter that fails shows Orca’s notification instead')

  const quiet = host()
  const n3 = N.createNotifier(quiet.api, 'x', null, { alerter: await fakeAlerter('quiet', 'exit 0') })
  await n3.show(note('g', '3'))
  await wait(300)
  assert.equal(quiet.shown.length, 1, 'gone at once with nothing said: nothing was shown')

  const closed = host()
  const n4 = N.createNotifier(closed.api, 'x', null, { alerter: await fakeAlerter('closed', `sleep 2; echo '{"activationType":"closed"}'`) })
  await n4.show(note('g', '4'))
  await wait(2400)
  assert.deepEqual([closed.shown, closed.posts], [[], []], 'closed by the person: nothing else')
})

test('alerter: a newer note of the group and dispose end the waiting one without a fallback', async () => {
  // Like alerter 26: SIGTERM ends it with exit 1 and no output.
  // `exec`: the sleep is the process itself, so ending it leaves nothing behind.
  const slow = await fakeAlerter('slow', `exec sleep 30`)
  const h = host()
  const n = N.createNotifier(h.api, 'x', null, { alerter: slow })
  await n.show(note('chat-1', 'a'))
  await wait(200)
  await n.show(note('chat-1', 'b'))
  await wait(400)
  assert.deepEqual(h.shown, [], 'the replaced one is not shown again by Orca')
  n.dispose()
  await wait(400)
  assert.deepEqual(h.shown, [], 'dispose does not replay waiting notifications')
})
