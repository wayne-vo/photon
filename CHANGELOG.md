# Changelog

All notable changes to Photon. Versions follow [Semantic Versioning](https://semver.org); images are published as
`ghcr.io/wayne-vo/photon:<version>`.

## [Unreleased]

### Added
- Mailboxes in the app sidebar: each opens on its own (only its folders, lists and counters); "All mailboxes" stays as an option. The picked mailbox and the last list in each are remembered.
- Customisable sidebar (Settings → Sidebar or right click): reorder, hide and show pages and mailboxes; the phone's tab bar follows the order.

## [0.1.0] – 2026-12-19

The first release.

### Mail
- Several users, each with several mailboxes: iCloud (aliases, custom domains, default sender), Gmail, Outlook /
  Microsoft 365 (device sign-in, no password stored), any IMAP/SMTP account, disposable addresses (mail.tm)
- Unified inbox, conversations, smart mailboxes and categories, full-text search, newsletter corner
- New mail within seconds (IMAP IDLE), web push incl. iPhone home screen, VIP/quiet hours
- Writing with signatures per address, templates, undo send, send later, follow-ups, offline outbox
- Rules on the server, drag & drop, configurable swipe gestures, undo for everything, right-click menus everywhere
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

[0.1.0]: https://github.com/wayne-vo/photon/releases/tag/v0.1.0
