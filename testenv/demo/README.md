# Demo for the screenshots

Invented data only ("Alex Morgan", `*.example` domains). Used for `docs/screenshots/`.

```bash
cd testenv/demo && npm i --no-save hoodiecrow-imap smtp-server playwright-core
node imap.mjs & node smtp.mjs & node mock.mjs &     # IMAP 2143–2145, SMTP 1025, Anthropic + Paperless mock 4100
# Photon (after npm run build), from server/:
PHOTON_SECRET=demo-secret-demo-secret-demo-secret-1 DATA_DIR=/tmp/photon-demo PORT=3300 PUBLIC_URL=http://localhost:3300 \
  SECURE_COOKIES=false PHOTON_ANTHROPIC_URL=http://127.0.0.1:4100 PHOTON_ANTHROPIC_KEY=sk-ant-demo node dist/index.js
```

Then create the user `alex` (locale en), add the three mailboxes (127.0.0.1:2143 `alex`, :2144 `work`, :2145 `throwaway`,
password `pw`, SMTP 1025, symbols apple / briefcase / hourglass), connect Paperless at `http://127.0.0.1:4100`, and run
`node shots.mjs` (needs Chrome at `/usr/bin/google-chrome`). PNGs are scaled to 1600 × 1000 JPEGs.
