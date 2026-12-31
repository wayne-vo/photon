# Photon – notes for contributors and coding agents

Self-hosted mail client as a web app (PWA) for several users, each with several mailboxes (IMAP/SMTP).
One container: Hono API + static React app, SQLite in `/data`. The look and the account system come from
Intersphere (wayne-vo/intersphere); the mail ideas come from Stephan Baartz's "Post" (MIT).

## Layout
- `server/` – Node 24 / TypeScript / Hono. Entry `src/index.ts`.
  - `db.ts` – `node:sqlite`, append-only migrations (never edit an existing one, add a new entry).
  - `totp.ts` / `twofactor.ts` – TOTP 2FA, recovery codes, login challenges; `cli.ts reset-2fa <user>` / `reset-password <user>` / `list-users` for lockouts.
  - `passkeys.ts` – WebAuthn (Face ID / Touch ID / security keys) via @simplewebauthn; relying party from `PUBLIC_URL`.
  - `auth.ts` – cookie sessions (hashed tokens), `requireUser` / `requireAdmin`, CSRF via mandatory `x-photon: 1` header on non-GET requests.
  - `delivery.ts` – `clientIp` (last X-Forwarded-For entry only, never the first: clients can make that up), `compressJson`, `pagePolicy` (CSP of the app page: scripts by file or by the hash of the inline snippet in `index.html`, so new inline scripts work, `eval` and foreign scripts don't). Built files are stored as .br/.gz too (`web/scripts/precompress.mjs`).
  - `routes/` – `auth`, `me`, `admin` (users), `avatars`, `mail` (everything under `/api/mail`).
  - `mail/` – the mail engine (adapted from Post):
    - `sync.ts` – per mailbox one working IMAP connection (a queue: one job at a time, folder locks) and one IDLE connection on the inbox for push. Caches folders, headers, previews (first 3 KB of the text part), bodies on first open, FTS index `message_search`. Events (`events`, `emit`) feed `/api/mail/events` (SSE) and push. Mails without IMAP (disposable addresses) hook in through `foreign`.
    - Several folders with one role (sent, drafts, archive, trash, junk): `pickMainFolders` marks the main one (`folders.main`: server flag, provider's name, earlier choice, most mails), used by `roleFolder`. `folder:<id>` lists, counters, refresh, "older" and "empty" cover the whole group (`folderGroup` / `FOLDER_GROUP`); the app shows one entry (`mergeRoles` in `lib/mail.ts`).
    - `credentials.ts` – encrypted secret per mailbox: password, or Microsoft OAuth (device code with Thunderbird's public client id; refresh token stored, access token in memory).
    - `providers.ts` – known providers, MX detection for own domains, Thunderbird autoconfig.
    - `send.ts` – outbox with undo window and "send later" (worker every 3 s), uploads in `/data/uploads`, files sent mail into "Sent" unless the provider does (`accounts.saves_sent`, learnt on first send), follow-up reminders.
    - `safeFetch.ts` – every request to an address a stranger chose (pictures, BIMI logos, unsubscribe links) goes through it: public IPs only, checked while connecting (DNS rebinding), size and time limits. Never use plain `fetch` for those.
    - `html.ts` – HTML sanitising for the sandboxed iframe with htmlparser2 (no regexes over whole mails: a crafted 200 KB mail froze the server for 15 s that way; `server/test/html.test.ts` guards it), cid → part URLs, remote images through `/api/mail/image` (public IPs only, no SVG), tracking pixels removed.
    - `disposable.ts` – mail.tm addresses (receive only).
  - `dav/` – contacts and calendars: `sync.ts` (tsdav client per source, copy in `dav_*` tables refreshed when the ctag changes, every 5 min; writes go to the server first), `vcard.ts` (own vCard reader/writer that keeps unknown lines), `ical.ts` (ical.js: events, repeats, EXDATE, times as UTC ms, all-day as UTC midnight). Tasks are VTODO objects in CalDAV lists (`dav_todos`; tsdav must be given `ALL_OBJECTS` filters, it asks for VEVENT only by default). Birthdays are generated from `dav_contacts.birthday` (`/dav/events?birthdays=1`), not stored. Routes under `/api/dav`. iCloud sources can reuse an iCloud mailbox's app password (`dav_sources.account_id`). Changes emit `dav` on the mail SSE stream.
  - Invitations: `text/calendar` parts or .ics attachments of a mail are parsed on open (`invite` in `/mail/messages/:id`); `POST /mail/messages/:id/invite` stores the event (my PARTSTAT set) and sends METHOD:REPLY to the organizer through the outbox (`icalEvent`).
  - Nextcloud files: `dav/files.ts` (WebDAV under the user's principal, OCS share links) with routes `/api/files` (browse, attach, share, park big uploads as links, test); mails go to Nextcloud as PDF (`mail/pdf.ts`, pdfkit, Latin-1 fonts) + attachments via `POST /mail/messages/:id/cloud` (`parts` = only some attachments).
    Any DAV source whose link contains `/remote.php/` counts as a Nextcloud (`files.CAPABLE`); `dav_sources.files` switches files per source, and a Nextcloud can be added for files only (contacts and calendars off). Hrefs are compared decoded (e-mail logins → `%40` in the path).
  - Paperless-ngx: `paperless.ts` (per-user URL + encrypted API token in `paperless_settings`, defaults for tags/correspondent/type/date), routes `/api/paperless` (settings, test, meta, documents, tasks, attach). Sending: `POST /mail/messages/:id/paperless` (mail as PDF and/or attachments → task ids; the client polls `/paperless/tasks/:id`), Claude fills in title/tags/… from the existing lists only (`/paperless/suggest`, `ai/features.ts paperlessSuggest`).
    `mail/archive.ts` does the sending for everyone (dialog, assistant, rules) and records it in `paperless_sent` (message + part, `pdf` = the mail itself) so nothing goes twice; PDFs are found from `messages.structure` without IMAP.
    Assistant tools `find_pdfs` (last N days, as the user says) and `propose_paperless` (card to tick off in the chat, nothing sent before confirming). Rule action `paperless` sends unsent PDF attachments with the user's defaults (+ Claude's suggestion when set up), before moving/deleting.
  - Phishing hints (`phishingHints` in routes/mail.ts) are skipped for trusted senders (`trusted_senders`: `a@b.de` or `@b.de` for a whole base domain; `/mail/trusted`), the red link outline too. Trusted from the warning box in the reader or Settings → Mail.
  - Sender pictures: `/mail/avatar?address=` (contact photo, else BIMI logo or site icon of non-freemail domains, cached in `sender_images`). Sender card data: `/mail/sender`. Newsletter corner: `/mail/newsletters` (+ `/action`).
  - Rules: `mail/rules.ts` (`mail_rules`), run through `sync.setNewMailFilter` before new inbox mails are announced.
  - `ai/` – Claude through the Anthropic Messages API (plain fetch, no SDK): `claude.ts` (per-user encrypted key in
    `ai_settings`, optional instance key `PHOTON_ANTHROPIC_KEY`, two model roles `fast`/`smart`, token usage in `ai_usage`,
    cached results in `ai_cache`, structured answers via a forced tool call, streaming, error codes `ai_*`), `context.ts`
    (persona/system prompt, mails as `<mail>` text – always data, never instructions), `features.ts` (analyze, triage,
    write, assistant with tools, rule matching). Routes under `/api/ai` (`/write` and `/chat` answer as SSE).
    Translating an opened mail (`ai/translate.ts`, `POST /ai/translate`, SSE): `web/src/lib/translate.ts` cuts the mail into text
    pieces, inline formatting/links become marks (`<3>…</3>`, `<4/>`), the server translates them in cached batches and the app
    puts them back into the same layout – only ever as text nodes, never as markup. The language list exists in both files.
    Rules: condition field `ai` = plain-language condition, decided by the fast model before the rules run.
    Claude never changes mail by itself: triage and the assistant only *propose*; the app applies after confirmation
    (exception: automations the user set to act on their own, see below).
    `PHOTON_ANTHROPIC_URL` points the client elsewhere (tests with a mock).
    Assistant chats (`ai/chats.ts`, table `ai_chats`): a turn runs on the server, independent of the browser. `items` = what
    the app shows, `api` = the conversation in API form incl. tool calls (compacted). Running turns live in memory: events
    are applied to the items (`apply()`; the client has the same reducer in `lib/chats.ts`) and replayed to anyone who
    subscribes (`GET /ai/chats/:id/events?from=<seq>`, heartbeat `ping` every 5 s). A restart marks running chats
    `interrupted`. Tool calls emit `step` events (run/ok/fail) for the progress list. Streams count as broken after 90 s
    without data; busy/unreachable API is retried twice; `max_tokens` drops the unfinished call and asks Claude to go on
    smaller. Proposals can create/delete folders and select mails with `match` (resolved server-side, ≤ 2000).
    Moved mails get new rows/ids, so proposals carry each mail's Message-ID (`mids`); `mail/resolve.ts` (`POST /mail/resolve`)
    traces old ids to the current ones (never into trash/junk) before anything is applied.
    Automations (`ai/automations.ts`, table `ai_automations`, Settings → Claude): a prompt on a schedule (daily / weekdays /
    monthly day / every N hours, in the user's `tz` pref), checked every minute; each run is a chat (`ai_chats.automation_id`).
    Unattended runs tell Claude not to ask back; with `auto_apply` the assistant's proposals are executed on the server
    (`executeProposal`, Paperless via `archive.send`; folders only deleted when empty) – the one place where Claude acts
    without a confirmation, and only because the user switched it on for that automation. Push with the summary when done.
  - Remote access (MCP, `mcp/`): `server.ts` serves MCP over Streamable HTTP at `/mcp` (stateless JSON-RPC, no SSE stream,
    Bearer tokens only, no cookies/CSRF), the OAuth endpoints (`/.well-known/oauth-protected-resource[/mcp]`,
    `/.well-known/oauth-authorization-server`, `/oauth/register` (RFC 7591, public clients), `/oauth/token`, `/oauth/revoke`)
    and the settings API `/api/mcp` (connections, keys, log, consent). `auth.ts`: PKCE S256 only, codes 5 min single use,
    access tokens 1 h, rotating refresh tokens 60 days, access keys (`pho_key_…`) without expiry; all stored as sha256.
    Tables `mcp_clients`, `mcp_codes`, `mcp_grants` (one connection with its `scopes`), `mcp_tokens`, `mcp_log`.
    Scopes: `read` (always), `organize`, `paperless`, `send`; `tools/list` only shows what the connection may use.
    `tools.ts` reuses the assistant's helpers from `ai/features.ts` (searchMail, mailboxStats, cleanProposal,
    executeProposal, findPdfs, paperlessItems) – but here changes happen right away. Never over MCP: deleting for good
    (mails already in the trash are left alone), deleting non-empty folders; `send_mail` waits 30 s in the outbox.
    `attachments.ts` (`get_attachment`, scope `read`): pictures as MCP image content (sharp, ≤ 1568 px and ≤ 600 KB, HEIC through
    libheif-js), PDF text (unpdf) and text files; PDF and HEIC are opened in a worker (`fileWorker.ts`) with time and memory limits,
    because strangers send these files. Download links `/mcp/files/<token>`: encrypted, 15 minutes, dead once the connection is
    removed, always `attachment`. `sharp` is loaded on first use only.
    The consent page is the SPA route `/oauth/authorize` (`pages/OAuthConsent.tsx`, outside the Shell; signs in first if
    needed); Settings → Fernzugriff is `pages/settings/Remote.tsx`. New assistant tools: think whether they belong in MCP too.
  - Every query is scoped to the signed-in user (accounts.user_id). Senders: `identities` per mailbox (the mailbox address itself + aliases, one default). Areas (`private`/`work`) still exist in the database and API, but the switch was removed from the app on the owner's wish – the client always asks for `all`.
  - Avatars live in their own table (`avatars`), `users.avatar_version` busts caches; `/api/avatars/:id?v=`.
- `web/` – React 19 + Vite + Tailwind 4 + TanStack Query + react-router 7.
  - Design tokens are CSS variables in `src/index.css` (light default, `.dark` override). Use `bg-surface`, `text-muted`, `border-line`, `text-accent` etc. – no hard-coded colours. Accent blue + sky (matches the app icon); layout and components as in Intersphere.
  - All UI strings go through `useT()` (`src/lib/i18n.ts`); add keys to both `de` and `en` (typecheck enforces this).
  - Mobile: tab bar docked to the bottom. `md+` (≥ 740 px, iPad counts as desktop): sidebar (icon-only until `lg`,
    collapsible from `lg` on, choice per device in localStorage). The sidebar is dark in both themes (`--side-*` tokens)
    with the white glider `public/icons/logo-white.svg`.
  - Main sections: Heute (`/today`, optional start page), Mail, Kalender, Aufgaben, Kontakte (phones: contacts under "Mehr"). `lib/dialogs.ts` opens the event/task dialog from anywhere (`<DialogHost />`), `SenderCard.tsx` the sender card. Mails sent without a connection wait in `lib/offlineOutbox.ts` (localStorage) and go out on `online`.
  - Phone edge swipe: the mail list is always the first history entry (`lib/historyRoot.ts` `makeRoot()` goes back to this document's first entry and rewrites it before the router's popstate runs), so iOS leaves the swipe to `useEdgeSwipe` (→ mailboxes); everywhere else iOS' own swipe is "back". A mail with nothing behind it (notification at app start) gets the edge swipe back to its list. Hooks in `MailPage` stay above its early returns.
  - The reader steps through the list the user saw (`lib/listOrder.ts`); after delete/archive it shows the next mail.
  - Mail columns (computer/iPad): widths dragged at the borders (`components/mail/ColumnDivider.tsx`, localStorage `photon.mail.cols`, double click resets, the reader keeps ≥ 380 px); the mailbox column hides when dragged shut. The overview group (All inboxes, Today, …) in `MailboxNav` folds away (`photon.nav.smart`).
  - Picked mailbox: the app sidebar lists the mailboxes (and "Alle Postfächer"); the mail area then shows only the picked one (`useScope()` in `lib/mail.ts`, localStorage `photon.mail.account`; lists, counters and "mark all read" get `account=<id>`, folders are per mailbox anyway). The last list per mailbox is remembered (`photon.mail.last2`) and reopened by "Mail", the mailbox entry and on app start. Phones pick through chips on top of `/mailboxes`.
  - Sidebar layout: `lib/navLayout.ts` – pages, mailboxes and "all" in one user-ordered list (pref `nav.layout` {order, hidden}, same on every device; new mailboxes slot in at their default spot). Pages and mailboxes are ordered among their own kind: the mailboxes hang under "Mail", which is a folding group in the sidebar (click folds; localStorage `photon.nav.mailOpen`; folded it shows the total unread). The phone tab bar shows the first four visible pages, the rest go under "Mehr"; its mail tab shows the picked mailbox (symbol + name), long press switches. Edited in Settings → Seitenleiste (`pages/settings/Navigation.tsx`: drag, arrows, hide) and via right click on any sidebar entry.
  - Dragging mails onto folders: native HTML drag & drop for mouse/trackpad; fingers go through `lib/touchDrag.ts` (long press lifts
    the row, then synthetic drag events hit the same handlers). Drop targets carry `data-drop`; a row only lifts when one is
    really on screen, or the mail view can open its folders (`data-drop-drawer`): then `MailPage` slides the folder drawer in
    on `photon:mail-drag` and closes it on `dragend`. Otherwise (iPhone) the long press opens the row menu.
  - Scrollbars are hidden until used (`lib/scrollbars.ts` + `.sb-show` in index.css): visible while scrolling and when the pointer is at the edge. Don't add per-element scrollbar styles.
  - Claude in the UI: `lib/ai.ts`, `components/ai/*` (summary card, composer bar, tidy-up dialog), `pages/claude` (assistant, `/claude/:id`; chat list beside it, history sheet on phones; `lib/chats.ts` keeps following a running chat across pages and fires `photon:chat-done` for the toast in Shell),
    `pages/settings/Claude.tsx`. New features: think about what Claude could add, and give it a right-click entry where it fits.
  - Layers: `Modal` z-78 sits above the composer (z-75) – dialogs opened from the composer (pickers, confirms) must stay visible; toasts z-80, menus z-90.
  - Files in an installed iPhone/iPad app: never link to a file (iOS' preview has no way back). Attachments and "mail as PDF" open in Photon's viewer (`lib/viewer.ts` → `components/mail/AttachmentViewer.tsx`: PdfView/image/text, "Done", share sheet with the file preloaded, Nextcloud, Paperless); elsewhere `download()` from `lib/download.ts`.
  - Settings → "Dateien & Paperless" (`pages/settings/Files.tsx`); the send dialog is `components/Paperless.tsx`, opened anywhere with `openPaperless()` (`lib/paperless.ts`).
  - Pages are lazy-loaded in `App.tsx`. Errors inside a page must never blank the whole app: pages render inside `ErrorBoundary` (Shell). Stale lazy chunks after an update trigger one automatic reload.
  - Outside links: `lib/links.ts`. On iPhone/iPad the user can pick a browser (per device, localStorage) – links leaving Photon are rewritten to that browser's URL scheme (`brave://open-url?url=`, `x-safari-https://`, …). On a Mac only Safari (`x-safari-https://`), Chrome (`google-chrome://<url>`) and Edge (`microsoft-edge:<url>`) can be targeted (`linkBrowsers()`); the rest goes to the default browser, which a Dock web app uses for out-of-scope links – but `window.open()` there opens a web-app window, so `openExternal()` clicks a link instead. A global click handler (main.tsx) covers the app; open outside URLs from code with `openExternal()`, not `window.open`. Mail iframes have no scripts, and WebKit then fires no click listener inside them (not even the parent's), so `rewriteLinks()` rewrites their links in place: web links → browser scheme with `target=_top` (sandbox has `allow-top-navigation-by-user-activation`), everything else forced to `_blank`, `mailto:` → `#compose=<mailto>` on the app URL (same-document jump, `handleComposeHash()` opens the composer).
  - iOS: keep `apple-mobile-web-app-status-bar-style` = `default` and the opaque `#status-strip` (see index.css) – it stops the iOS 26/27 blur over the top of installed web apps.

## Fixed keys
- The encryption salt in `crypto.ts` (`photon:enc:`) must never change: stored mailbox passwords depend on it.

## App icon
- "Gleiter": a paper glider seen from above in blues (left wing #BAE6FD→#0EA5E9, right #60A5FA→#1D4ED8) on white. Sources: `web/public/icons/favicon.svg` (rounded, also the in-app logo) and `maskable.svg` (full bleed, motif inside the 80 % safe zone). PNGs: `rsvg-convert -w 512 favicon.svg -o icon-512.png`, `-w 192 … icon-192.png`, `-w 512 maskable.svg -o icon-maskable-512.png`, `-w 180 maskable.svg -o apple-touch-icon.png`. No SVG masks (Safari renders them blurry). When the icon changes, rename the `ASSETS` cache in `sw.js`.

## Conventions
- Right click everywhere it makes sense: every list row, sidebar entry, card, person and attachment gets a context menu (long press on touch).
  Use `contextMenu(() => items)` from `components/Menu.tsx` (one app-wide `<MenuHost />`), `askText` / `askConfirm` from `components/Prompt.tsx`
  for rename/confirm dialogs. New features: decide what their right-click menu offers.
- Mailbox credentials are per user, encrypted with `PHOTON_SECRET` (`crypto.ts`). Never return them to the client.
- No personal addresses or hosts in the repo – everything is configured in the app (anyone can self-host it).
- Dates and numbers in lists: `dateText` / `numberText` (`lib/intl.ts`), not `toLocaleDateString`.
- Lists and counters read the narrow index `messages_list` first and only then the full rows of one page; new conditions should use its columns. `syncMessages` tells open apps only when something changed (`changed`).
- Check: `npm run typecheck && npm run build && npm test -w server`.

## Workflow
- Work on a branch, open a PR, and merge it directly (squash) – the owner wants PRs merged without asking.
- Pushing to `main` publishes `ghcr.io/wayne-vo/photon:latest` and `:sha-<7>` via GitHub Actions; servers pick it up with `deploy/auto-update.sh` (systemd timer, health check, automatic rollback).
