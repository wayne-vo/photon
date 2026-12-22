import * as automations from "./ai/automations.js";
import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { ZodError } from "zod";
import { config } from "./config.js";
import "./db.js";
import { csrfGuard, loadSession, pruneSessions, type AppEnv } from "./auth.js";
import { compressJson, pagePolicy } from "./delivery.js";
import { authRoutes } from "./routes/auth.js";
import { meRoutes } from "./routes/me.js";
import { adminRoutes } from "./routes/admin.js";
import { avatarRoutes } from "./routes/avatars.js";
import { mailRoutes } from "./routes/mail.js";
import { davRoutes } from "./routes/dav.js";
import { aiRoutes } from "./routes/ai.js";
import { AiError, pruneCache } from "./ai/claude.js";
import { filesRoutes } from "./routes/files.js";
import { paperlessRoutes } from "./routes/paperless.js";
import { mcpApi, mcpRoot } from "./mcp/server.js";
import { PaperlessError } from "./paperless.js";
import * as dav from "./dav/sync.js";
import { MailError } from "./mail/credentials.js";
import * as sync from "./mail/sync.js";
import * as send from "./mail/send.js";
import "./mail/disposable.js";
import "./mail/webmail.js";
import * as push from "./mail/push.js";
import * as rules from "./mail/rules.js";

const app = new Hono<AppEnv>();

app.use(
  "*",
  secureHeaders({
    xFrameOptions: "SAMEORIGIN",
    referrerPolicy: "same-origin",
    crossOriginResourcePolicy: false,
    crossOriginOpenerPolicy: false,
  }),
);

const api = new Hono<AppEnv>()
  .use(compressJson)
  .use(csrfGuard)
  .use(loadSession)
  .get("/health", (c) => c.json({ ok: true, version: config.version }))
  .route("/auth", authRoutes)
  .route("/me", meRoutes)
  .route("/admin", adminRoutes)
  .route("/avatars", avatarRoutes)
  .route("/mail", mailRoutes)
  .route("/dav", davRoutes)
  .route("/ai", aiRoutes)
  .route("/files", filesRoutes)
  .route("/paperless", paperlessRoutes)
  .route("/mcp", mcpApi);

api.notFound((c) => c.json({ error: "not_found" }, 404));

app.route("/api", api);
// Remote access for AI apps: /mcp, /oauth/*, /.well-known/* (Bearer tokens, no cookies).
app.route("/", mcpRoot);

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err instanceof ZodError) {
    return c.json({ error: "validation", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, 400);
  }
  if (err instanceof MailError) return c.json({ error: err.code }, err.status);
  if (err instanceof AiError) return c.json({ error: err.code, detail: err.message !== err.code ? err.message : undefined }, err.status);
  if (err instanceof PaperlessError) return c.json({ error: err.code, detail: err.message !== err.code ? err.message : undefined, service: "paperless" }, err.status);
  if (err instanceof dav.DavError) return c.json({ error: err.code, detail: err.message !== err.code ? err.message : undefined }, err.status);
  if (err instanceof SyntaxError) return c.json({ error: "invalid_json" }, 400);
  console.error("[photon]", err);
  return c.json({ error: "internal" }, 500);
});

// ---- Web app -------------------------------------------------------------
const indexFile = path.join(config.webDir, "index.html");
if (fs.existsSync(indexFile)) {
  const rel = path.relative(process.cwd(), config.webDir) || ".";
  const index = fs.readFileSync(indexFile, "utf8");
  const policy = pagePolicy(index);
  // Built files exist as .br/.gz too (web/scripts/precompress.mjs); the browser gets the small version.
  app.use(
    "/assets/*",
    serveStatic({
      root: rel,
      precompressed: true,
      onFound: (_p, c) => c.header("cache-control", "public, max-age=31536000, immutable"),
    }),
  );
  // Missing build files must be a real 404, not the HTML fallback – otherwise an old
  // tab that asks for a chunk from a previous version gets HTML and crashes.
  app.get("/assets/*", (c) => c.text("Not found", 404));
  app.use(
    "*",
    serveStatic({
      root: rel,
      precompressed: true,
      onFound: (p, c) => {
        c.header("cache-control", "no-cache");
        if (/index\.html(\.\w+)?$/.test(p)) c.header("content-security-policy", policy());
      },
    }),
  );
  // SPA fallback.
  app.get("*", (c) => {
    c.header("cache-control", "no-cache");
    c.header("content-security-policy", policy());
    return c.html(index);
  });
} else {
  console.warn(`[photon] Web build not found at ${config.webDir} – serving API only.`);
}

// No overall request time limit (Node's default is 5 minutes): large uploads and downloads may take longer.
serve({ fetch: app.fetch, port: config.port, hostname: config.host, serverOptions: { requestTimeout: 0 } }, (info) => {
  send.setup();
  push.setup();
  rules.setup();
  automations.setup();
  sync.startAll();
  dav.onChange((userId) => sync.emit({ type: "dav", userId }));
  dav.backfillContactNames();
  dav.startAll();
  pruneCache();
  pruneSessions();
  setInterval(pruneSessions, 24 * 3600_000).unref();
  setInterval(pruneCache, 24 * 3600_000).unref();
  console.log(`[photon] ${config.version} listening on http://${info.address}:${info.port}`);
  if (!config.publicUrl) console.warn("[photon] PUBLIC_URL is not set. Set it to the address users open Photon at.");
});
