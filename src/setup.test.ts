// "Add a mailbox" (panel/setup.js): the values the prompts and steps give must be the ones the
// worker signs in with.
import { assert, test } from 'orca/testing'
import * as S from '../panel/setup.js'
import { GMAIL_SCOPES, OUTLOOK_SCOPES, ZOHO_REDIRECT, ZOHO_REGIONS } from './oauth'

test('the setup texts use the worker’s redirect, scopes and regions', () => {
  assert.equal(S.ZOHO_REDIRECT, ZOHO_REDIRECT)
  assert.ok(GMAIL_SCOPES.includes(S.GMAIL_SCOPE))
  assert.deepEqual(S.ZOHO_REGIONS.map(([r]: string[]) => r).sort(), Object.keys(ZOHO_REGIONS).sort())
  const outlook = S.claudePrompt('outlook')
  for (const scope of OUTLOOK_SCOPES.filter((x) => x.startsWith('https://graph')).map((x) => x.split('/').pop() as string)) assert.ok(outlook.includes(scope), scope)
  assert.ok(outlook.includes('offline_access'))
  assert.ok(outlook.includes('http://localhost'))
})

test('each kind: steps by hand and a prompt for Claude with what it needs', () => {
  const gmail = S.claudePrompt('gmail')
  assert.ok(gmail.includes('Desktop app') && gmail.includes(S.HOME_URL) && gmail.includes(S.PRIVACY_URL) && gmail.includes('Publish app'))
  const zoho = S.claudePrompt('zoho', 'zoho.in')
  assert.ok(zoho.includes('https://api-console.zoho.in') && zoho.includes('Server-based Applications') && zoho.includes(ZOHO_REDIRECT))
  assert.ok(S.steps('zoho', 'zoho.in')[0].includes('https://api-console.zoho.in'))
  for (const k of ['gmail', 'outlook', 'zoho']) {
    assert.ok(S.steps(k).length >= 4)
    // Never an address of the person: Claude picks it in the console.
    assert.ok(!/@[a-z]/i.test(S.claudePrompt(k)))
  }
})
