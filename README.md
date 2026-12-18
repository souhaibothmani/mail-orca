# Mail for Orca

Gmail, Outlook and Zoho Mail in Orca's right sidebar. Every inbox in one list, or one mailbox at a time.

1. **Inbox**: the name on top (**All inboxes**, or a mailbox) opens the switcher: All inboxes, each
   mailbox with its unread count, and **Manage mailboxes**. Rows are newest first; in All inboxes a
   coloured dot tells the mailboxes apart. Hover a row to mark it read or unread, or to archive it.
   **Load older mail** goes further back, every mailbox at once, until the rows of all mailboxes
   reach about 640 KB (some hundreds of mails); then the button offers **Search** for older mail.
   The pencil starts a new mail.
   **To read**: the bookmark (on a row, or on an open mail) puts a mail aside in a section on top of the inbox and makes it unread in the mailbox too; opening it, or its bookmark there, takes it out.
2. **Mail**: sender, To, Cc, date, the mailbox it is in, then the mail. **Reply**, **Reply all**,
   mark as unread, archive. Opening a mail marks it read, here and in Gmail or Outlook. Links open in
   your browser. Images always show: the worker downloads web images and reads the ones
   inside the mail (`cid:`). Only real PNG, JPEG, GIF, WebP, BMP or AVIF up to 8 MB (a big
   banner comes in pieces), at most 80 per mail, and never from this machine or the local network:
   every address a name resolves to is checked when the connection is made. Loading web images
   tells the sender that the mail was opened, as in most mail apps. **Attachments**: pictures show
   as small squares (a click opens them big, the corner button saves them); any other file is a
   card that saves it with Orca's save dialog. Pictures open up to 100 MB; Orca saves files up to
   64 MB (bigger ones: Copy mail, then paste in Finder); a long download may ask for a
   second click on Save. **Copy mail** (a row's copy button, or the open mail's): the whole
   conversation, oldest first, each message with From, To, Cc, date, file names and its own words
   as plain text (the quoted history under a reply is left out, as it is already there message by
   message); a mail alone is copied as itself. Messages that could not be read within 30 s are
   named as left out. On macOS the attached files of the whole conversation too, each file once
   (a forward that carries the same file again adds nothing), up to 20 files and 100 MB (the
   newest messages' files first; the rest by name only). With files, the text goes along as a
   .txt file named after the subject, and the clipboard holds files the way Finder does: pasted
   in Orca (its terminal or chat), Finder, Mail or a chat, everything comes as files; a plain
   text field gets only the file names. **Copy text** (the button beside it, on the open mail)
   copies the conversation as text only, for a text field.
   **Conversation**: a mail that is part of a longer conversation shows it as Gmail does, oldest
   first: the first message, "N more messages" (a click shows them), the last ones, and the
   opened mail in full. A click on a message opens it in place (and marks it read); a second
   click closes it. Gmail and Outlook give the conversation; Zoho its thread; Apple Mail has no
   conversation id, so its Inbox and Sent mails with the same subject (without Re:/Fwd:) make it.
3. **Compose**: From (for a new mail), To, Cc, Subject, the text. From the 4th letter in To or Cc,
   a list suggests people: at once from everyone seen in your inboxes, on mails you opened, and
   people you wrote to; a moment later also from the mailbox's own search (Gmail search, Outlook
   search). Arrows move, Enter or Tab picks, Esc closes. **Send** (or Ctrl/Cmd+Enter)
   sends; **Save as draft** puts it in the mailbox's real Drafts folder, so you can finish it in
   Gmail or Outlook. A reply quotes the original under your text and stays in its thread.
4. **Mailboxes**: your mailboxes (click a mailbox's dot to choose its colour), and your **login
   apps** (the setup below). Each login app has its
   own **Sign in**, **Edit** and **Remove**, under its kind in **Add a mailbox**.

**Archive** means what it means in each mailbox: in Gmail the mail leaves the Inbox (it stays in All
Mail); in Outlook it moves to the Archive folder; in Zoho Mail it gets Zoho's own Archive mark (it
leaves the Inbox list and stays findable). The plugin never deletes mail.

## Accents by holding a vowel

In every text box of the panel, hold a, e, i, o or u for a moment: the letter becomes à, è, ì, ò
or ù (Italian accents), and no "eeee" comes out. Hold e longer and è becomes é (perché). Capitals
work the same (È). A short press types the plain letter; Cmd+Z (Ctrl+Z on Linux) undoes one accent at a time.

On a Mac, holding a key opens macOS's own accent menu by default instead of repeating it. For the
plugin's direct accents, turn that off once and restart Orca:

```sh
defaults write -g ApplePressAndHoldEnabled -bool false
```

(`-bool true` brings the menu back.)

## Sent

The paper plane on top shows the **Sent** folder of the mailboxes shown (All inboxes, or the one
chosen in the switcher): who each mail went to, newest first, 25 per mailbox and **Load older sent
mail** for more. A click opens the mail as usual; the paper plane again (or Back from a mail, then
the paper plane) goes back to the Inbox. Each mailbox's own Sent folder: Gmail's SENT label,
Outlook's Sent Items, Zoho's Sent, and in Apple Mail the account's Sent folder by its usual names
(Sent, Sent Messages, Sent Items, Posta inviata, …). The list is kept a minute; the refresh button
reads it again, and a mail you send makes its mailbox read again.

## Search

**Cmd+F** (Ctrl+F), **/**, or the magnifier on top searches the mailboxes shown: All inboxes, or the
one chosen in the switcher. The mails already loaded that match show at once; a moment after you
stop typing, each mailbox's own search adds what it finds in every folder, older and archived mail
included (Gmail's words like `from:`, `subject:` or `has:attachment` work too; Outlook leaves out
Deleted Items and Junk, as Gmail leaves out Trash and Spam; Zoho Mail looks for every word anywhere
in the mail, and its own `sender:`, `subject:`, `has:attachment` work too; Apple Mail searches its Inbox, every
word in the subject or the sender, one search at a time). Up to 25 per mailbox, newest first; each mailbox's finds show as soon as it answers. Enter opens the newest, Esc
closes the search; Back from a mail keeps it. A mailbox that does not answer within 20 s is named
under the search box, the others still show. If Orca keeps Cmd+F for itself, use **/** or the
magnifier.

## Notifications of new mail

Each mailbox has a bell, in the switcher on top and in **Mailboxes**: off at first, so only the
mailboxes you choose ever notify. With the bell on, a new unread mail (not one from an older page)
shows a notification in three lines: Mail, then the sender · the subject (· the mailbox, when more
than one mailbox has its bell on), then the first words. More than 3 at once become one
"N new mails". News is what came since the last reload; a copy older than 15 minutes (Orca was
closed, the Mac slept) only sets the starting point, so nothing old is replayed.

The status bar shows **✉ N**, the unread mail of the mailboxes with the bell on (hidden at none).
It also keeps the plugin running while it is enabled, so mail is checked every minute without the
panel open. Orca opens no panel from the status bar: the notification is the way to the mail.

On a Mac with **alerter** (`brew install vjeantet/tap/alerter`, once; macOS then asks to allow
notifications from alerter), the notification is a native one with the Mail icon, and a click
brings Orca to the front with that mail open (several new mails: that mailbox's inbox). Without
alerter, Orca shows its own notification ("Mail" as the title, sender · subject over the first
words), and the panel opens the mail if you come
back to it within a minute. Nothing in Orca is changed; updates work as before.
Pick the sound (or none) in Orca's **Settings**, under the plugin: **Notification sound**. Without alerter the sound is the one macOS gives Orca.

**Links** ask where to open: **Open in Orca** (Orca's own browser, through Orca's `orca` command line: on a Mac Orca installs it in /usr/local/bin from its Settings; on Linux the desktop app's own copy is used) or **Open in your browser**; tick **Always** to stop asking, Alt (Option) + click to choose again. Without the `orca` command, links open in your browser with a short note.

## What is kept between starts

The inbox rows (no bodies) are kept in the plugin's storage, so the panel
shows them at once. When they are older than 30 s, the worker reloads every mailbox in the
background and the panel takes the new rows when they land. While the panel is shown it asks every
minute; reloads start at most once every 55 s, and after a failure wait 1, 2, then 5 minutes. A
mailbox that fails keeps its rows and shows why on top of the list.

Gmail costs little per reload: two list calls, the unread count, and one call per mail it has not
seen yet. Outlook costs two calls.

## Set up (once)

The plugin signs in with OAuth, as a desktop mail app does. You need your own **login app** from
Google, Microsoft or Zoho. You can add as many as you need: one Google login app signs in any
number of Gmail mailboxes, but a Google Workspace whose admin allows only its own apps needs an
"Internal" login app made in that Workspace. Each mailbox renews its sign-in through the login app
it was added with. Client IDs stay in the plugin's storage, Google and Zoho secrets in the OS keychain.

### Google (Gmail and Google Workspace)

1. Open https://console.cloud.google.com and create a project, for example "Orca Mail".
2. **APIs & Services → Library**: enable the **Gmail API**.
3. **Google Auth Platform → Branding**: app name and your email. **Audience**: External.
4. **Data Access → Add or remove scopes**: add `https://www.googleapis.com/auth/gmail.modify`.
5. **Audience → Publish app** (status "In production"). In "Testing" Google ends the sign-in
   every 7 days. No review is needed for your own use: at sign-in Google says the app is not
   verified; choose **Advanced → Go to Orca Mail**.
6. **Clients → Create client → Desktop app**. Copy the **Client ID** and the **Client secret**.

A Google Workspace mailbox: if its admin blocks apps that are not verified, the admin must trust
this client id (Admin console → Security → API controls → App access control).

### Microsoft (outlook.com, hotmail.com)

1. Open https://entra.microsoft.com → **App registrations → New registration**, in a directory you
   control. Name: "Orca Mail". Supported account types: **Accounts in any organizational directory
   and personal Microsoft accounts**.
2. **Authentication → Add a platform → Mobile and desktop applications**. Custom redirect URI:
   `http://localhost`. Save.
3. **API permissions → Add → Microsoft Graph → Delegated**: `Mail.ReadWrite`, `Mail.Send`,
   `User.Read`, `offline_access`.
4. Copy the **Application (client) ID** from Overview. No secret is needed.

### Zoho Mail

1. Open the API console of the region where your Zoho account lives: https://api-console.zoho.eu
   (Europe), https://api-console.zoho.com (United States), `.in`, `.com.au`, `.jp`, and so on.
2. **Add Client → Server-based Applications**. Client name: "Orca Mail". Homepage URL:
   `https://souhaibothmani.github.io/mail-orca/`. Authorized redirect URI, exactly:
   `http://localhost:47913/`. **Create**.
3. Copy the **Client ID** and the **Client secret**.
4. In the panel, pick **Zoho** and the same region as the console. If you sign in mailboxes of
   other regions with this app, turn them on in the console: **Settings → Multi-DC**.

The plugin asks for `ZohoMail.accounts.READ`, `ZohoMail.folders.READ` and `ZohoMail.messages.ALL`.
Zoho gives no unread count: the plugin counts the unread mails of the Inbox, up to 200.
Port 47913 must be free during the sign-in; if it is not, paste the address as in step 4 below.

### Apple Mail (any account already in Mail on this Mac, Outlook.com included)

When you cannot make a login app (a personal Outlook.com with no Azure access, for example), add
the account to Apple Mail on the Mac that runs Orca, then:

1. **Mailboxes → Add a mailbox → Apple Mail** (or **Outlook → Through Apple Mail**), then **Look in
   Apple Mail**. macOS asks once: "Orca wants to control Mail". Allow.
   (Later: System Settings → Privacy & Security → Automation → Orca → Mail.)
2. Click **Add** on the address. It joins All inboxes like the others.

The plugin drives Mail with JavaScript for Automation (`osascript`): reading the Inbox, opening a
mail (its raw source, parsed here), mark read or unread, archive (to the account's Archive folder),
reply, reply all, new mail and drafts, all through Mail. Mail starts by itself when needed. It is
slower than Gmail or Outlook (a reload takes a few seconds), works only when Orca runs on a Mac,
and the To/Cc suggestions use the people already seen, not a search of the mailbox. Each reload
starts Mail if it is closed. If macOS never asks for the Automation permission and Orca is not in
that list, the Orca build itself does not allow controlling other apps: then this route is closed.

### In the panel

1. **Mailboxes → Add a mailbox**: pick **Gmail**, **Outlook**, **Zoho Mail**, or (on a Mac)
   **Apple Mail** for any account already in Mail.
2. A login app of that kind already there: **Sign in** on it. Else the setup opens:
   - **Let Claude do it**: **Copy the prompt**, open the console in Chrome, open Claude in Chrome
     (the browser extension) and paste it. Claude makes the login app with the exact values
     (redirect, scopes, home page) and gives you the client ID (and secret).
   - **Or do it by hand**: the same steps, one by one (also in the sections above).
   - Zoho: pick the region first; the prompt and the steps follow it.
3. Paste the client ID (and secret), **Save and sign in**. The browser opens; sign in and allow
   access.
4. The browser comes back to a local address (`http://127.0.0.1:…` or `http://localhost:…`) that
   the plugin listens on for 10 minutes, and says "Mailbox connected". If the browser shows "can't
   connect" instead, copy the whole address from its address bar into the panel and press
   **Finish**.
5. **Outlook** offers two routes. **Through Apple Mail** (first for a personal Outlook.com or
   Hotmail, which cannot make a login app without Azure; shown only when Orca runs on a Mac): add
   the account in Mail on this Mac, then **Look in Apple Mail → Add**. **With a Microsoft login
   app**: as above.
6. Each mailbox's refresh token stays in the OS keychain (plugin storage when the machine has no
   keychain). **Remove** forgets it; the mailbox itself is not touched. Each login app shows
   under its kind in **Add a mailbox**: **Edit** changes its name, client ID or secret (empty
   fields keep the old value); an app with mailboxes cannot be removed.

From 0.1, the single setup becomes two login apps, "Google" and "Microsoft", on the first start;
mailboxes added before keep working with them.

## Install and update

```sh
orca plugin install souhaibothmani/mail-orca --ref main
```

Orca has no Update button for a plugin installed from a Git URL, and `update` follows release tags
(`vX.Y.Z`), not the last commit. Do **not** use Remove: it deletes the plugin's data folder
(mailboxes, tokens, kept inbox).

```sh
orca plugin update souhaibothmani.mail-orca
```

If it asks for approval, run it again with `--approve ap1-…` and the code it prints. Then close and
open the panel.

## How it works

- `panel/index.html`, `panel/app.js`, `panel/style.css`: the screens, plain DOM in Orca's sandboxed
  frame, coloured from the `--orca-*` theme variables. The frame has no network; it asks the worker.
- `panel/mailbody.js`: an HTML mail is rebuilt from an allowlist (plain HTML text and table
  elements, no SVG or MathML, no handlers, links only to http(s) and mailto) and drawn on a white
  sheet in a shadow root, inside a wrapper that keeps even fixed elements in its box. Images are
  asked from the worker one by one (`mail.image`) and shown only as `data:image/...` URLs.
- `src/images.ts`: downloads web images for the panel with node:http(s) and a guarded DNS lookup
  (a public name that resolves to a private address is refused, also after a redirect), type
  taken from the bytes (no SVG or HTML), size capped while reading.
- `panel/logic.js`: order, unread counts, dates.
- `src/worker.ts`: the only part that calls Google and Microsoft. It runs on the machine where the
  Orca app runs (your desktop), not on an SSH host.
- `src/oauth.ts`: PKCE sign-in and the one-shot local server for the browser's return.
- `src/providers.ts`: Gmail API, Microsoft Graph and Zoho Mail's API behind one shape. Zoho's
  message ids are longer than a JS number keeps exact: its JSON is read with them as strings,
  and they go back as numbers. A Zoho mail is opened from its raw source, parsed in `src/mime.ts`.
- `src/applemail.ts`: Apple Mail through `osascript`, behind the same shape; `src/mime.ts` parses
  the raw messages it gives.
- `src/mime.ts`: addresses, encoded headers, the raw message Gmail sends, reply quoting.
- `src/protocol.ts`: the request and event types both sides share.

## Not in this version

- The mailbox search behind the suggestions works on whole words (Gmail does not match "rube" to
  "ruben"); the people already seen match on any start of a word. The people list is shared by
  all mailboxes and stays after you remove one.
- Suggestions for colleagues you never exchanged mail with: that needs the Google directory or
  Microsoft people permissions, and a new sign-in of each mailbox.
- Folders other than the Inbox, labels, adding attachments, forwarding.
- HTML in what you write: mail goes out as plain text.
- Work or school Microsoft 365 mailboxes may need their admin to approve the app.

## Develop

```sh
orca plugin test .        # mime, panel logic, and the worker over a fake Gmail, Outlook and Zoho
orca plugin validate .
orca plugin dev watch .   # load into Orca, reload on save
python3 -m http.server 8790 --bind 127.0.0.1 --directory .   # dev/harness.html with dev/mock.js
CHROME=/path/to/chrome-headless-shell node dev/xss-check.mjs  # attacks the mail body under the panel's CSP
PORT=8790 CHROME=/path/to/chrome-headless-shell node dev/copy-check.mjs  # Copy mail buttons, against the mock
```

Run `dev/xss-check.mjs` after any change to `panel/mailbody.js`: the panel frame can reach every
mailbox through the worker, so a mail must never run code there.
