// What "Add a mailbox" shows for each kind: the steps, and a prompt that hands the console work to
// Claude in Chrome. Pure text, no DOM: src/setup.test.ts checks the values the worker relies on.

export const HOME_URL = 'https://souhaibothmani.github.io/mail-orca/'
export const PRIVACY_URL = 'https://souhaibothmani.github.io/mail-orca/privacy.html'
/** Must stay equal to ZOHO_REDIRECT in src/oauth.ts (Zoho matches it exactly). */
export const ZOHO_REDIRECT = 'http://localhost:47913/'
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify'

/** The three kinds to pick from, in the order shown. */
export const KINDS = [
  { id: 'gmail', label: 'Gmail', sub: 'Gmail and Google Workspace' },
  { id: 'outlook', label: 'Outlook', sub: 'Outlook.com, Hotmail, Microsoft 365' },
  { id: 'zoho', label: 'Zoho Mail', sub: 'Zoho Mail, any region' },
  // Only when Orca runs on a Mac (the panel hides it elsewhere).
  { id: 'applemail', label: 'Apple Mail', sub: 'Any account already in Mail on this Mac' }
]

/** Zoho's data centres: the app is made in the API console of one of them. */
export const ZOHO_REGIONS = [
  ['zoho.eu', 'Europe'],
  ['zoho.com', 'United States'],
  ['zoho.in', 'India'],
  ['zoho.com.au', 'Australia'],
  ['zoho.jp', 'Japan'],
  ['zohocloud.ca', 'Canada'],
  ['zoho.sa', 'Saudi Arabia'],
  ['zoho.uk', 'United Kingdom'],
  ['zoho.com.cn', 'China']
]

export const zohoConsole = (region) => `https://api-console.${region}`

/** Steps to make the login app by hand, one action each. */
export function steps(kind, region = 'zoho.eu') {
  if (kind === 'gmail')
    return [
      'Open console.cloud.google.com and create a project, e.g. "Orca Mail".',
      'APIs & Services → Library: enable the Gmail API.',
      `Google Auth Platform → Branding: app name "Orca Mail", your email, home page ${HOME_URL}, privacy policy ${PRIVACY_URL}.`,
      'Audience: External (a Google Workspace that allows only its own apps: Internal).',
      `Data Access → Add or remove scopes: ${GMAIL_SCOPE}.`,
      'Audience → Publish app, so the status is "In production" (in Testing the sign-in ends every 7 days). Not for Internal.',
      'Clients → Create client → Desktop app. Copy the Client ID and the Client secret into the form below.',
      'At sign-in Google says the app is not verified (it is your own): Advanced → Go to Orca Mail.'
    ]
  if (kind === 'outlook')
    return [
      'Open entra.microsoft.com → App registrations → New registration. Name "Orca Mail".',
      'Supported account types: "Accounts in any organizational directory and personal Microsoft accounts".',
      'Redirect URI: platform "Public client/native (mobile & desktop)", value http://localhost. Register.',
      'API permissions → Add → Microsoft Graph → Delegated: Mail.ReadWrite, Mail.Send, User.Read, offline_access.',
      'Overview: copy the Application (client) ID into the form below. No secret is needed.'
    ]
  return [
    `Open ${zohoConsole(region)} (the console of the region where your Zoho account lives).`,
    'Add Client → Server-based Applications.',
    `Client name "Orca Mail", homepage URL ${HOME_URL}, authorized redirect URI exactly ${ZOHO_REDIRECT}. Create.`,
    'Copy the Client ID and the Client secret into the form below.'
  ]
}

/** Outlook without a login app: through the Mail app on this Mac. */
export const APPLE_STEPS = [
  'On this Mac, open Mail → Mail menu → Add Account… → Microsoft Exchange.',
  'Type your Outlook address, then Sign In: Microsoft opens its own sign-in page. Allow access.',
  'Wait until your Inbox shows in Mail.',
  'Here, click "Look in Apple Mail", then Add on your address. macOS asks once "Orca wants to control Mail": Allow.'
]

/** Any account already in Apple Mail. */
export const APPLE_STEPS_ANY = [
  'Check that the account shows in Mail on this Mac (Mail → Settings → Accounts to add one).',
  'Click "Look in Apple Mail", then Add on the address. macOS asks once "Orca wants to control Mail": Allow.'
]

const RULES = [
  'Rules:',
  '- Work only in this browser tab and the console named above. Do not change anything else in my account.',
  '- If a step looks different from what I wrote, find the closest match and tell me what you did.',
  '- Stop and ask me before anything that costs money, needs a payment method, or asks to verify the app with the provider.',
  '- Do not send the IDs or the secret anywhere. Only show them to me in your last message.'
]

/** A prompt to paste into Claude in Chrome: it does the console steps and hands back the IDs. */
export function claudePrompt(kind, region = 'zoho.eu') {
  if (kind === 'gmail')
    return [
      'Set up a Google OAuth client for "Orca Mail", a mail app I run on my own computer. I am signed in to Google in this browser.',
      '',
      'Steps, in https://console.cloud.google.com:',
      '1. Create a project named "Orca Mail" and select it. If it already exists, select it.',
      '2. APIs & Services → Library: enable "Gmail API".',
      '3. Google Auth Platform → Get started / Branding:',
      '   - App name: Orca Mail',
      '   - User support email and developer contact email: my own address (pick it from the list).',
      `   - Application home page: ${HOME_URL}`,
      `   - Application privacy policy link: ${PRIVACY_URL}`,
      '4. Audience: User type "External". If my account is a Google Workspace account and External is not allowed, choose "Internal".',
      `5. Data Access → Add or remove scopes: add ${GMAIL_SCOPE} (paste it in "Manually add scopes"). Update, then Save.`,
      '6. Audience: if the user type is External, click "Publish app" and confirm, so the publishing status is "In production". Do not start a verification.',
      '7. Clients → Create client: application type "Desktop app", name "Orca Mail". Create.',
      '8. In your last message, give me the Client ID and the Client secret, each in its own code block.',
      '',
      ...RULES
    ].join('\n')
  if (kind === 'outlook')
    return [
      'Register a Microsoft app for "Orca Mail", a mail app I run on my own computer. I am signed in to Microsoft in this browser.',
      '',
      'Steps, in https://entra.microsoft.com:',
      '1. Applications → App registrations → New registration.',
      '   - Name: Orca Mail',
      '   - Supported account types: "Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)".',
      '   - Redirect URI: platform "Public client/native (mobile & desktop)", value http://localhost',
      '   - Register.',
      '2. API permissions → Add a permission → Microsoft Graph → Delegated permissions: Mail.ReadWrite, Mail.Send, User.Read, offline_access. Add permissions. (No admin consent is needed.)',
      '3. Do not create a client secret: the app is a public client.',
      '4. In your last message, give me the "Application (client) ID" from Overview, in a code block.',
      '',
      'If Entra says I cannot register apps, or that my account has no directory (a personal Outlook.com often has none), stop and tell me.',
      '',
      ...RULES
    ].join('\n')
  const name = ZOHO_REGIONS.find(([r]) => r === region)?.[1] ?? region
  return [
    'Create a Zoho OAuth client for "Orca Mail", a mail app I run on my own computer. I am signed in to Zoho in this browser.',
    '',
    `Steps, in ${zohoConsole(region)} (Zoho's ${name} data centre):`,
    '1. Click "Add Client" (or "Get Started").',
    '2. Choose "Server-based Applications".',
    '   - Client Name: Orca Mail',
    `   - Homepage URL: ${HOME_URL}`,
    `   - Authorized Redirect URIs: ${ZOHO_REDIRECT} (exactly this, with the slash at the end)`,
    '   - Create.',
    '3. In your last message, give me the Client ID and the Client Secret, each in its own code block.',
    '',
    `If the console says my account is in another data centre than ${name}, stop and tell me which one.`,
    '',
    ...RULES
  ].join('\n')
}
