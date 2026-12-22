<div align="center">

<img src="web/public/icons/favicon.svg" width="96" alt="Photon logo" />

# Photon

**A self-hosted mail client for the whole household – fast, private, and with Claude built in.**

All your mailboxes in one place: three columns on the computer and iPad, an app on the iPhone home screen.

[![Release](https://img.shields.io/github/v/release/wayne-vo/photon?color=2563eb&label=release)](https://github.com/wayne-vo/photon/releases)
[![Build](https://github.com/wayne-vo/photon/actions/workflows/docker.yml/badge.svg)](https://github.com/wayne-vo/photon/actions/workflows/docker.yml)
[![Image](https://img.shields.io/badge/ghcr.io-wayne--vo%2Fphoton-0ea5e9?logo=docker&logoColor=white)](https://github.com/wayne-vo/photon/pkgs/container/photon)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

<img src="docs/screenshots/desktop-light.jpg" alt="Photon on the desktop: mailboxes in the sidebar, the iCloud inbox and a mail with Claude's summary" />

</div>

---

## Why Photon?

- **One app for every mailbox.** iCloud (with aliases and custom domains), Gmail, Outlook / Microsoft 365, any IMAP/SMTP account – and throwaway addresses. Each mailbox opens on its own from the sidebar, or all together.
- **Arranged your way.** Reorder and hide everything in the sidebar, give each mailbox its symbol – the iPhone's tab bar follows.
- **Yours.** One Docker container on your own server. Mails stay with your providers; Photon only caches what you read.
- **For several people.** Every user signs in with their own password, two-factor code or passkey (Face ID / Touch ID) and only sees their own mailboxes.
- **Feels like an app.** Install it on the iPhone or iPad home screen: swipe gestures, push notifications, offline writing, dark mode.
- **Claude, if you want it.** Summaries, reply ideas, writing help, tidy-up proposals and an assistant that knows your mail – and never changes anything without asking.

## Screenshots

<table>
  <tr>
    <td width="68%"><img src="docs/screenshots/desktop-dark.jpg" alt="Dark mode with an invoice and its PDF attachment" /></td>
    <td width="32%"><img src="docs/screenshots/phone-list.jpg" alt="The iCloud inbox on the iPhone – the mail tab shows the picked mailbox" /></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/claude-paperless.jpg" alt="Claude proposes PDFs to file in Paperless-ngx" /></td>
    <td><img src="docs/screenshots/phone-reader.jpg" alt="Reading a mail on the iPhone" /></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/sidebar-settings.jpg" alt="Settings → Sidebar: reorder and hide sections and mailboxes" /></td>
    <td><img src="docs/screenshots/phone-mailboxes.jpg" alt="Switching mailboxes on the iPhone" /></td>
  </tr>
</table>

<details>
<summary>More screenshots</summary>

<table>
  <tr>
    <td width="68%"><img src="docs/screenshots/icon-picker.jpg" alt="Picking a symbol for a mailbox" /></td>
    <td width="32%"><img src="docs/screenshots/phone-list-dark.jpg" alt="Inbox on the iPhone in dark mode" /></td>
  </tr>
</table>

</details>

## Features

<details open>
<summary><b>Mail</b></summary>

- Every mailbox on its own in the sidebar (with its folders and counters) – or all of them together; Photon remembers which one and which folder you had open
- Conversations, smart mailboxes (today, unread, VIP, flagged, later, invoices, attachments, newsletters) and categories
- New mail within seconds (IMAP IDLE) and web push – also on the iPhone home screen
- Type an address, Photon finds the servers (known providers, MX records of your own domain, Thunderbird directory); Microsoft sign-in without storing a password
- Several sender addresses per mailbox with a default; replies go out from the address the mail was sent to
- Writing: rich text, signatures per address (with pictures), templates, undo send, send later, follow-up reminders, forgotten-attachment check, offline outbox
- Reading: tracking pixels removed, remote images through Photon, light mails darkened in dark mode, phishing hints, one-tap unsubscribe
- Organising: swipe gestures (configurable), archive, move, snooze, VIP, block, mute – everything with undo; server-side rules; drag & drop; keyboard shortcuts
- Right click (or long press) everywhere
- A sidebar you arrange yourself: order and hide sections and mailboxes, a symbol per mailbox (Apple, Google, Microsoft, Yahoo or one of many more); on the iPhone the first four sections become the tabs, and long-pressing the mail tab switches mailbox

</details>

<details>
<summary><b>Contacts, calendar, tasks</b></summary>

- CardDAV / CalDAV with Nextcloud, iCloud and any DAV server
- Month, week and list views, repeating events, reminders, CalDAV task lists, birthdays from your contacts
- Invitations in mails answered straight into the calendar; any mail → event or task
- A "Today" page with what's coming up and what's unread

</details>

<details>
<summary><b>Files: Nextcloud and Paperless-ngx</b></summary>

- Attach files from Nextcloud, insert share links, send big attachments as links automatically
- Store a mail (as PDF) and its attachments in a Nextcloud folder
- Send attachments or whole mails to **Paperless-ngx** with title, correspondent, type and tags – Claude can fill them in from your existing lists
- Let Claude go through "the last 30 days" and propose every PDF worth keeping, or file them automatically with a rule
- Attach archived Paperless documents to new mails
- Attachments open in Photon's own viewer – no dead ends in the iPhone app

</details>

<details>
<summary><b>Claude (optional, bring your own Anthropic API key)</b></summary>

- Summaries with key facts, to-dos and one-tap reply ideas
- "Write with Claude" and rewrites (shorter, friendlier, formal, spelling, translate) in the editor and the quick reply
- Tidy-up proposals for a whole list, rules with a plain-language condition ("Claude decides")
- An assistant that searches and reads your mail and calendar, proposes changes, drafts mails and files documents
- Two models to choose (fast / writing), token usage per feature
- Claude only *proposes* – nothing is changed, sent or filed before you confirm

</details>

<details>
<summary><b>Remote access for AI apps (MCP)</b></summary>

- Photon is an MCP server at `https://<your-photon>/mcp` – add it as a custom connector in the Claude app (or any MCP client)
  and Claude can search, read and tidy up your mail from there, also in its scheduled tasks
- Sign-in with OAuth (Photon's own login, 2FA and passkeys); you choose per connection what it may do:
  read, tidy up, Paperless, send
- Access keys for clients that send a fixed `Authorization: Bearer` header (e.g. Claude Code)
- Never possible from outside: deleting mail for good, deleting folders that still hold mail; sent mail waits 30 s in the outbox
- Every call is logged in Settings → Remote access, where connections can be changed or disconnected

</details>

## Quick start

```bash
mkdir photon && cd photon
curl -fsSL https://raw.githubusercontent.com/wayne-vo/photon/main/docker-compose.yml -o docker-compose.yml
echo "PHOTON_SECRET=$(openssl rand -hex 32)" > .env
echo "PUBLIC_URL=https://mail.example.com" >> .env
docker compose up -d
```

Open `PUBLIC_URL`. **The first account you create becomes the administrator**; more users are added under
Settings → Users. Put Photon behind HTTPS – passkeys and push notifications need it.

| Variable | Meaning |
|---|---|
| `PHOTON_SECRET` | **Required.** Encrypts stored mailbox passwords and tokens. Never change it after the first start. |
| `PUBLIC_URL` | The address users open Photon at, e.g. `https://mail.example.com`. |
| `PHOTON_PORT` | Host port (compose file only), default `3000`. |
| `PHOTON_TZ` | Time zone for calendar times without one ("floating"), default `Europe/Berlin`. |
| `PHOTON_ANTHROPIC_KEY` | Optional. An Anthropic API key for every user who hasn't entered their own (Settings → Claude). |
| `PHOTON_BROWSER_URL` | Optional, experimental. Address of a Chromium container for Outlook.com through the server browser, e.g. `http://browser:9222` (see below). |

All data lives in the volume `/data` (`photon.db`) – back it up.

**Images:** `ghcr.io/wayne-vo/photon:latest` follows `main`; pin a release with `:0.3.0` or `:0.3`. Both `amd64` and `arm64`.

<details>
<summary><b>Reverse proxy notes</b></summary>

Photon streams live updates (Server-Sent Events). With nginx / Nginx Proxy Manager add:

```nginx
proxy_buffering off;
client_max_body_size 50m;
```

</details>

<details>
<summary><b>Outlook.com through a browser on the server (experimental)</b></summary>

For personal Outlook.com mailboxes that can't be connected with the Microsoft sign-in. A separate Chromium container opens
the Outlook website, you sign in there yourself on a live picture inside Photon, and Photon reads the inbox from the page
every five minutes. Reading only; replying, deleting and attachments happen on the live page. It can stop working whenever
Microsoft changes the site, and Microsoft may ask you to sign in again. Prefer "Outlook · Microsoft 365" where it works.

Uncomment the `browser` service and `PHOTON_BROWSER_URL` in `docker-compose.yml` (about 1 GB of memory), then
Settings → Mailboxes → "Outlook.com through the server browser". Never publish the browser's port.

</details>

<details>
<summary><b>Automatic updates</b></summary>

A systemd timer checks `main` every minute, pulls the matching image, restarts the container and rolls back if it
does not become healthy – no Watchtower needed.

```bash
curl -fsSL https://raw.githubusercontent.com/wayne-vo/photon/main/deploy/auto-update-einrichten.sh | bash -s /path/to/photon
journalctl -u photon-update -n 50
```

</details>

<details>
<summary><b>Locked out?</b></summary>

```bash
docker exec -it photon node server/dist/cli.js reset-2fa <username>       # turn off two-factor
docker exec -it photon node server/dist/cli.js reset-password <username>  # prints a temporary password
docker exec -it photon node server/dist/cli.js list-users
```

</details>

## Connecting things

| What | Where in Photon | You need |
|---|---|---|
| Mailboxes | Settings → Mailboxes | The address and its (app) password, or Microsoft sign-in |
| Contacts & calendars | Settings → Contacts & calendars | Nextcloud / iCloud / DAV address and an app password |
| Nextcloud files | Settings → Files & Paperless | The same Nextcloud (switch on "Files") or one just for files |
| Paperless-ngx | Settings → Files & Paperless | Its address (reachable from the Photon server) and an API token |
| Claude | Settings → Claude | An Anthropic API key (or `PHOTON_ANTHROPIC_KEY`) |

## Development

```bash
npm install
npm run dev        # API on :3000, web app on :5173
npm run typecheck && npm run build
```

Server: Node 24, TypeScript, Hono, SQLite (`node:sqlite`), ImapFlow, Nodemailer, tsdav.
Web: React 19, Vite, Tailwind 4, TanStack Query. Notes for contributors (and coding agents) are in [`CLAUDE.md`](CLAUDE.md).

## Roadmap

- PGP (sign, encrypt, verify)
- Out-of-office replies
- More tests against real providers – reports welcome in [issues](https://github.com/wayne-vo/photon/issues)

## Credits

Ideas for the mail features come from [Post](https://github.com/StephanBaartz/post) by Stephan Baartz (MIT).
The interface follows [Intersphere](https://github.com/wayne-vo/intersphere).

## License

[MIT](LICENSE)
