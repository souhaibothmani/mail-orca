// Notifications with a click target (src/notify.ts), run by `orca plugin test .`.
import { assert, test } from 'orca/testing'
import * as N from './notify'

test('text: one line, no control characters, cut with an ellipsis', () => {
  assert.equal(N.clip('  Hi\nthere\t\u0007you  ', 50), 'Hi there you')
  assert.equal(N.clip('abcdefghij', 6), 'abcde…')
  assert.equal(N.clip('', 5), '')
})

test('alerter: title, subtitle, text, icon and group; a click is told apart from a close', () => {
  const args = N.alerterArgs(
    { title: 'Ruben Van Dam', subtitle: '#knowledge-foundation', body: 'Can you\nlook at this?', target: { chat: 'C1' }, group: 'C1' },
    '/plugins/slack/assets/notify.png',
    'slack-orca'
  )
  assert.deepEqual(args, [
    '--title=Ruben Van Dam',
    '--message=Can you look at this?',
    '--timeout=900',
    '--json',
    '--subtitle=#knowledge-foundation',
    '--app-icon=/plugins/slack/assets/notify.png',
    '--group=slack-orca:C1'
  ])
  // An empty title falls back to the plugin, an empty text to a space (alerter needs one).
  const bare = N.alerterArgs({ title: '', body: '', target: {} }, null, 'mail-orca')
  assert.deepEqual(bare.slice(0, 2), ['--title=mail-orca', '--message= '])
  // A text that starts with "-" stays a value, never an option.
  assert.equal(N.alerterArgs({ title: '-50% off', body: '--json', target: {} }, null, 'x')[0], '--title=-50% off')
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
      host: { call: async (_m, params) => void shown.push(params) },
      panels: { post: () => undefined },
      log: () => undefined
    },
    'mail-orca',
    null,
    { alerter: null }
  )
  await notifier.show({ title: 'Nora Vale', subtitle: 'Q1 plan', body: 'Hi Sam,\nthe numbers', target: { accountId: 'gmail:a', id: 'm1' } })
  assert.deepEqual(shown, [{ title: 'Nora Vale · Q1 plan', body: 'Hi Sam, the numbers' }])
  assert.deepEqual(notifier.takePending(), { accountId: 'gmail:a', id: 'm1' })
  assert.equal(notifier.takePending(), null, 'once')
  notifier.dispose()
})
