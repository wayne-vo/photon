# Photon

A self-hosted mail client as a web app. Several users, each with their own mailboxes (iCloud, Gmail,
Outlook / Microsoft 365 and any IMAP/SMTP mailbox) in one interface – three columns on a computer or iPad,
an app on the iPhone home screen.

Mails stay with your providers (IMAP). Photon keeps headers, previews and opened messages cached.

## Features

- **Users:** several accounts on one server, sign-in with password, two-factor codes and passkeys (Face ID / Touch ID).
- **Mailboxes:** iCloud, Gmail, Outlook / Microsoft 365 (sign-in with Microsoft, no password stored) and any IMAP/SMTP
  mailbox. Type the address, Photon finds the servers (known providers, MX records of own domains, Thunderbird directory).
  Disposable addresses (receive only) via mail.tm.
- **Contacts and calendars:** CardDAV/CalDAV with Nextcloud, iCloud (contacts and calendars switch on separately per iCloud
  mailbox, using its app password) and any other DAV server. Month, week and list views, repeating events, reminders;
  contacts editable without losing fields other apps stored; address book entries suggested when writing.
- **Tasks, invitations, today:** CalDAV task lists (e.g. Nextcloud Tasks), invitations in mails answered straight into the
  calendar (with a reply to the organizer), mail → event/task, birthdays from the contacts, a "Today" overview as optional start page.
- **Files and archive:** attach files from Nextcloud or insert share links, send big attachments as links, store mails
  (PDF + attachments) in Nextcloud; send attachments or whole mails to Paperless-ngx (tags, correspondent, type – Claude
  can fill them in) and attach archived Paperless documents to new mails.
- **Rules, signatures, safety:** server-side mail rules, signatures per sender address with pictures, drag & drop onto folders,
  forgotten-attachment check, phishing hints (misleading links, faked company names).
- **Right click everywhere:** sidebar, lists, mails, people, attachments, contacts and events have context menus (long press on touch).
- **Senders and aliases:** several sender addresses per mailbox (e.g. iCloud+ custom domains) with a default; replies go out
  from the address the mail was sent to.
- **Reading:** unified inbox, conversations, smart mailboxes (today, unread, VIP, flagged, later, invoices, attachments),
  categories, full-text search (also on the server), attachments, tracking pixels removed, images through Photon,
  light mails darkened in dark mode, one-tap unsubscribe.
- **Writing:** reply below the mail, rich text, attachments, undo send, send later, drafts, templates, follow-up reminders.
- **Organising:** swipe (gestures configurable), archive, move, snooze, VIP, block, mute, everything with undo; step through
  mails without going back to the list; keyboard shortcuts.
- **Claude (optional, Anthropic API key):** summaries with key facts, to-dos and one-tap reply ideas; "write with Claude"
  and rewrites (shorter, friendlier, formal, spelling, translate) in the editor and the quick reply; "tidy up" proposals for a
  list; rules with a plain-language condition ("Claude decides"); an assistant that searches and reads your mail and
  calendar, proposes changes and drafts mails. Two models to choose (fast / writing), token usage per feature. Claude never
  changes or sends anything without your confirmation.
- **Notifications:** new mail within seconds (IMAP IDLE), web push, also on iPhone when added to the home screen.

## Run it

```bash
mkdir photon && cd photon
curl -fsSL https://raw.githubusercontent.com/wayne-vo/photon/main/docker-compose.yml -o docker-compose.yml
# set PHOTON_SECRET (openssl rand -hex 32) and PUBLIC_URL, e.g. in a .env file next to it
docker compose up -d
```

Open `PUBLIC_URL`. The first account you create becomes the administrator; more users are added under
Settings → Users. Put Photon behind HTTPS (reverse proxy) – passkeys and push notifications need it.

| Variable | Meaning |
|---|---|
| `PHOTON_SECRET` | Required. Encrypts stored mailbox passwords. Never change it after the first start. |
| `PUBLIC_URL` | The address users open Photon at, e.g. `https://mail.example.com`. |
| `PHOTON_PORT` | Host port (compose file only), default 3000. |
| `PHOTON_TZ` | Time zone for calendar times without one ("floating"), default `Europe/Berlin`. |
| `PHOTON_ANTHROPIC_KEY` | Optional. An Anthropic API key for every user who hasn't entered an own one (Settings → Claude). |

All data lives in the volume `/data` (`photon.db`). Back it up.

### Automatic updates

Photon can update itself from GitHub without Watchtower: a systemd timer checks `main` every minute,
pulls the matching image, restarts the container and rolls back if it does not become healthy.

```bash
curl -fsSL https://raw.githubusercontent.com/wayne-vo/photon/main/deploy/auto-update-einrichten.sh | bash -s /path/to/photon
journalctl -u photon-update -n 50
```

### Locked out?

```bash
docker exec -it photon node server/dist/cli.js reset-2fa <username>       # turn off two-factor
docker exec -it photon node server/dist/cli.js reset-password <username>  # prints a temporary password
docker exec -it photon node server/dist/cli.js list-users
```

## Development

```bash
npm install
npm run dev        # API on :3000, web app on :5173
npm run typecheck && npm run build
```

## Credits

Ideas for the mail features come from [Post](https://github.com/StephanBaartz/post) by Stephan Baartz (MIT).
The interface follows [Intersphere](https://github.com/wayne-vo/intersphere).

## License

MIT, see `LICENSE`.
