# Photon

A self-hosted mail client as a web app. Several users, each with their own mailboxes (iCloud, Gmail,
Outlook / Microsoft 365 and any IMAP/SMTP mailbox) in one interface – three columns on a computer or iPad,
an app on the iPhone home screen.

Mails stay with your providers (IMAP). Photon keeps headers, previews and opened messages cached.

> Work in progress. This first version contains accounts, sign-in (password, two-factor, passkeys) and the
> container setup. Mailboxes follow in the next releases.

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
docker exec -it photon node server/dist/cli.js reset-2fa <username>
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
