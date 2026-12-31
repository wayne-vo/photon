# Changelog

All notable changes to Photon. Versions follow [Semantic Versioning](https://semver.org); images are published as
`ghcr.io/wayne-vo/photon:<version>`.

## [Unreleased]

### Added
- Remote access: AI apps can open attachments (new tool `get_attachment`). Pictures arrive as pictures, made smaller where
  needed and including iPhone photos (HEIC); PDFs and text files as text; every file also as a download link valid for 15 minutes.
- Claude translates opened mails: a hint on mails in another language, the button in the toolbar or a right click. The layout,
  links and pictures stay, the original is one tap away, and 17 target languages can be picked. When writing, texts can now
  be translated into the same languages, not only German and English.
- Conversations can show the newest message on top (Settings → Mail → "Newest message on top", or "…" in an open conversation).
- Experimental: Outlook.com through a browser on the server. An optional Chromium container opens the Outlook website, you
  sign in there on a live picture inside Photon, and Photon shows the inbox like any other mailbox (reading only).

### Fixed
- Microsoft sign-in: Photon now says that IMAP has to be switched on at Outlook.com first, checks sending as well when
  connecting (Microsoft blocks it for many new personal accounts) and uses Microsoft's server for personal accounts.
- A mailbox with several folders for the same thing ("Sent", "Sent Messages", "Gesendete Elemente" left behind by other apps)
  showed only the first one, often empty. Their mails now appear together, for sent, drafts, archive, trash and junk;
  emptying the trash empties all of them. New mails go to the provider's own folder (iCloud: "Sent Messages", "Deleted Messages").

## [0.3.0] – 2026-12-22

### Added
- Remote access for AI apps (Settings → Fernzugriff): Photon is now an MCP server at `/mcp`. Add it as a custom
  connector in the Claude app and Claude can list, search and read your mail and calendar, tidy up (move, archive,
  trash, mark, folders), save drafts, file PDFs in Paperless and – if you allow it – send mail. Sign-in through
  Photon's login (OAuth with dynamic registration and PKCE); per connection you choose the permissions, and you can
  change or disconnect it any time. Access keys for clients with a fixed header. Every call is logged. Deleting for
  good is never possible from outside; sent mail waits 30 seconds in the outbox.
- Mac: "Open links in" (Settings → Mail) now appears on the Mac too – default browser, Safari, Chrome or Edge.
  Brave and Firefox register no link scheme on macOS; they get links when they are the default browser.

### Changed
- Faster with big mailboxes: inbox and counters are read from a narrow index (40,000 mails: inbox 166 → 48 ms, a
  folder 62 → 7 ms), and open apps reload their lists only when something changed instead of every minute.
- Smaller downloads: app files and lists are sent compressed (start script 695 → 176 KB).

### Security
- HTML mails are cleaned with a real HTML parser. A crafted 200 KB mail could keep the server busy for 15 seconds.
- Pictures, sender logos and unsubscribe links are only fetched from public addresses, checked while connecting and
  with a size limit. Sender logos could point at addresses in the home network before.
- The sign-in limit can no longer be dodged with a made-up `X-Forwarded-For` header or many tries at once.
- The app page has a Content Security Policy: only Photon's own scripts run.

### Fixed
- iPhone: swiping in from the left edge of the mail list no longer ends in "Something went wrong" – it opens the
  mailboxes, and it does so however the list was reached (back from a mail, from a notification, a folder picked in the
  mailboxes). A mail opened from a notification at app start goes back to its list with the same swipe.
- Mac web app ("Add to Dock"): links opened from Photon's buttons (unsubscribe pages, Paperless, …) no longer open
  another web-app window but go to the browser.
- Dark mode: no more black band and blue gradient at the top – the page background is one flat colour.
- iPad and other touch screens: mails can be dragged onto folders with a finger – long press until the mail lifts,
  then drag it onto a folder (selected mails move together). Letting go without moving still opens the menu; on the
  iPhone, where no folder is in sight, the long press opens the menu as before.
- When the folder column is out of sight (narrower window, column hidden), it slides in while mails are dragged and
  goes away again after the drop – with the finger and with mouse or trackpad.

## [0.2.1] – 2026-12-19

### Fixed
- iPhone/iPad: the keyboard no longer pushes the whole page up (mail header and search left the screen). The window
  stays put and the mail view, the composer and dialogs end right above the keyboard – the composer's toolbar sits
  on top of it instead of underneath; the tab bar steps aside while typing.

## [0.2.0] – 2026-12-19

### Added
- File viewer for attachments: Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and OpenDocument (.odt/.ods/.odp),
  HEIC photos from the iPhone (converted in the browser where Safari isn't there to show them), CSV as a table,
  HTML (sandboxed, outside pictures only on request) and Markdown as a page or as source, source code with colours
  and line numbers (about 70 languages), text files in any common encoding, JSON indented, video and audio, mails
  inside mails (.eml, with their attachments) and ZIP archives (folder list, files open from inside). Text size
  − / +, line wrapping and "Back" for files opened from a ZIP or mail. Old .doc/.xls/.ppt and unknown files say so
  and can be shared/saved; unknown files that are really text are shown as text
- Claude automations (Settings → Claude): a free instruction that runs on its own – daily, on chosen weekdays,
  monthly or every few hours. Each run is a chat; optionally Claude carries out its proposals right away (moving,
  archiving, deleting to the trash, Paperless), and a push notification brings its summary. Run now, pause, edit and
  delete via the list or right click

### Changed
- Claude assistant: chats run on the server – leave the page, lock the phone or reload, Claude keeps working and the
  chat picks up where it is. Old chats are listed beside the chat (phone: history button), with rename and delete on
  right click; a note appears when a chat finishes while you are elsewhere
- Claude assistant: live progress – every step (searching, reading, counting folders, preparing changes) shows up as it
  happens, with a running timer and a warning when Anthropic has not answered for a while
- Claude can now reorganise mailboxes: folder overview with sizes and main senders, proposals that create or delete
  folders and pick mails by sender/subject/folder/date (up to 2000 per step) – still only after you confirm
- With one mailbox picked, the folder column no longer repeats the mailbox name as a heading
- iPhone: the mailbox switcher (long press on the mail tab) opens as a bubble above the tab bar with a tail pointing at
  the tab, so the thumb no longer covers it
- An empty mail list shows one of 30 quotes about calm (Seneca, Laozi, Goethe, Thoreau, …), picked at random each
  time, instead of a bare "No mail"

### Fixed
- Claude assistant: applying a proposal failed with "Not found" when an earlier proposal had already moved some of
  its mails (moved mails get new ids). Proposals now carry each mail's Message-ID and find the mails where they are
  now; mails that are really gone are skipped and counted instead of stopping everything
- iPhone web app: a long press on a chat in Claude's chat list (or on a mail shown in a chat) opened the menu and
  also started selecting text
- Claude assistant: the next message in a chat could fail with "Invalid signature in thinking block" – Claude's
  thinking from earlier turns is no longer sent back (existing chats are cleaned when they go on)
- Claude assistant could stop silently after "I'll look at your folders first": long answers were cut off and the turn
  ended without a word, and Claude forgot its own tool work between messages
- "About Photon" showed `main-<commit>` instead of a version on images built from `main` (`:latest`); it now shows
  the version (plus the short commit for `main` builds), release images show just the version
- Computer/iPad: picking another mailbox in the sidebar while a folder was open jumped straight back to the old
  mailbox, and that mailbox could stay unreachable from the sidebar

## [0.1.1] – 2026-12-19

### Changed
- The button that folds the sidebar has a fixed place right above Settings (it used to sit next to the logo when the
  sidebar was wide and below the entries when it was narrow)

### Fixed
- Release tags without a leading "v" (e.g. `0.1.1`) now build the versioned images and fill in the release notes too –
  0.1.0 was tagged that way and got neither

## [0.1.0] – 2026-12-19

The first release.

### Mail
- Several users, each with several mailboxes: iCloud (aliases, custom domains, default sender), Gmail, Outlook /
  Microsoft 365 (device sign-in, no password stored), any IMAP/SMTP account, disposable addresses (mail.tm)
- Each mailbox opens on its own from the sidebar (only its folders, lists and counters), or all together; the picked
  mailbox and the last folder in each are remembered
- Conversations, smart mailboxes and categories, full-text search, newsletter corner
- New mail within seconds (IMAP IDLE), web push incl. iPhone home screen, VIP/quiet hours
- Writing with signatures per address, templates, undo send, send later, follow-ups, offline outbox
- Rules on the server, drag & drop, configurable swipe gestures, undo for everything, right-click menus everywhere
- Customisable sidebar (Settings → Sidebar or right click): reorder and hide sections and mailboxes; mailboxes fold
  under "Mail" and get a symbol in the app's line style (from the provider, or picked by hand); the iPhone tab bar
  follows the order and its mail tab shows the picked mailbox – long press switches
- Phishing hints (with "trust this sender / domain" to silence them), tracking pixels removed, images through Photon,
  sender pictures and sender card

### Contacts, calendar, tasks
- CardDAV/CalDAV with Nextcloud, iCloud and any DAV server; month/week/list views, repeats, reminders
- CalDAV tasks, birthdays, invitations answered into the calendar, mail → event/task, "Today" page

### Files
- Nextcloud: attach files, share links, big attachments as links, store mails (PDF) and attachments
- Paperless-ngx: send attachments or mails with title/correspondent/type/tags, attach archived documents,
  rule action "send PDF attachments to Paperless", nothing is sent twice
- Own file viewer (PDF, images, text) with share/save, Nextcloud and Paperless – safe in the iPhone app

### Claude (optional)
- Summaries, to-dos, reply ideas, writing help, tidy-up proposals, plain-language rule conditions
- Assistant with tools over mail and calendar; files "the PDFs of the last N days" into Paperless after confirmation
- Never changes, sends or files anything without your confirmation

### Accounts and operations
- Password, TOTP two-factor and passkeys; emergency CLI (reset password / 2FA)
- One Docker image (amd64/arm64), SQLite in `/data`, automatic updates with health check and rollback

[0.2.1]: https://github.com/wayne-vo/photon/releases/tag/0.2.1
[0.2.0]: https://github.com/wayne-vo/photon/releases/tag/0.2.0
[0.1.1]: https://github.com/wayne-vo/photon/releases/tag/0.1.1
[0.1.0]: https://github.com/wayne-vo/photon/releases/tag/0.1.0
