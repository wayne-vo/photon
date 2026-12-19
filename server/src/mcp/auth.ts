// Remote access for AI apps (Claude app, Claude Code, …) over MCP: a small OAuth 2.1 authorization server
// (dynamic client registration, PKCE S256, rotating refresh tokens) plus personal access keys.
// A "grant" is one connection the user sees in Settings → Fernzugriff, with its own permissions.
import crypto from "node:crypto";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { config } from "../config.js";
import { randomToken, sha256 } from "../crypto.js";
import { all, one, run, now, tx } from "../db.js";

export const SCOPES = ["read", "organize", "paperless", "send"] as const;
export type Scope = (typeof SCOPES)[number];
/** What a new connection gets unless the user changes it on the consent page. */
export const DEFAULT_SCOPES: Scope[] = ["read", "organize"];

const ACCESS_TTL = 3600_000;
const REFRESH_TTL = 60 * 24 * 3600_000;
const CODE_TTL = 5 * 60_000;

export function cleanScopes(list: unknown): Scope[] {
  const want = new Set((Array.isArray(list) ? list : String(list ?? "").split(/[\s,]+/)).map(String));
  // Reading is the base of every connection.
  return SCOPES.filter((s) => s === "read" || want.has(s));
}

/** The address users open Photon at (PUBLIC_URL, else what the proxy tells). */
export function baseUrl(c: Context) {
  if (config.publicUrl) return config.publicUrl;
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0].trim() || new URL(c.req.url).protocol.replace(":", "");
  const host = c.req.header("x-forwarded-host")?.split(",")[0].trim() || c.req.header("host") || new URL(c.req.url).host;
  return `${proto}://${host}`;
}

export const resourceUrl = (c: Context) => `${baseUrl(c)}/mcp`;

export function protectedResourceMetadata(c: Context) {
  const base = baseUrl(c);
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Photon",
  };
}

export function authorizationServerMetadata(c: Context) {
  const base = baseUrl(c);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [...SCOPES],
  };
}

// ---- clients (RFC 7591) ----------------------------------------------------------------------------

function validRedirect(u: string) {
  try {
    const url = new URL(u);
    if (url.hash) return false;
    if (url.protocol === "https:") return true;
    // Local tools (Claude Code, MCP Inspector) listen on loopback.
    if (url.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    // Native apps with their own scheme (e.g. claude://), never javascript:/data:.
    return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !["javascript:", "data:", "file:", "vbscript:"].includes(url.protocol);
  } catch {
    return false;
  }
}

export function registerClient(body: Record<string, unknown>) {
  const uris = (Array.isArray(body.redirect_uris) ? body.redirect_uris : []).map(String).slice(0, 10);
  if (!uris.length || !uris.every(validRedirect)) return { error: "invalid_redirect_uri" as const };
  const name = String(body.client_name ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 80) || "AI-App";
  const id = `pc_${randomToken(16)}`;
  // Public clients (PKCE only) by default; a client that asks for a secret gets one and must then send it.
  const method = ["client_secret_post", "client_secret_basic"].includes(String(body.token_endpoint_auth_method)) ? String(body.token_endpoint_auth_method) : "none";
  const secret = method === "none" ? null : `pcs_${randomToken(32)}`;
  run("INSERT INTO mcp_clients (id, name, redirect_uris, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)", id, name, JSON.stringify(uris), secret ? sha256(secret) : null, now());
  // Registrations nobody finished within a day are dropped.
  run("DELETE FROM mcp_clients WHERE created_at < ? AND id NOT IN (SELECT client_id FROM mcp_grants WHERE client_id IS NOT NULL)", now() - 24 * 3600_000);
  return {
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  };
}

/** A client registered with a secret must authenticate at the token endpoint (Basic header or form). */
export function clientAuthOk(clientId: string | undefined, secret: string | undefined) {
  if (!clientId) return true;
  const r = one<{ secret_hash: string | null }>("SELECT secret_hash FROM mcp_clients WHERE id = ?", clientId);
  if (!r?.secret_hash) return true;
  return !!secret && sha256(secret) === r.secret_hash;
}

export function client(id: string) {
  const r = one<{ id: string; name: string; redirect_uris: string }>("SELECT * FROM mcp_clients WHERE id = ?", id);
  return r ? { id: r.id, name: r.name, redirectUris: JSON.parse(r.redirect_uris) as string[] } : null;
}

// ---- authorization ---------------------------------------------------------------------------------

export interface AuthorizeParams {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  scope?: string;
  resource?: string;
}

/** Checks an authorization request. Errors before the redirect address is known must not redirect. */
export function checkAuthorize(p: AuthorizeParams) {
  const cl = client(String(p.client_id ?? ""));
  type Bad = { ok: false; error: string; redirect?: string };
  if (!cl) return { ok: false, error: "unknown_client" } as Bad;
  const redirect = p.redirect_uri || (cl.redirectUris.length === 1 ? cl.redirectUris[0] : "");
  if (!redirect || !cl.redirectUris.includes(redirect)) return { ok: false, error: "bad_redirect" } as Bad;
  if (p.response_type !== "code") return { ok: false, error: "unsupported_response_type", redirect } as Bad;
  if (!p.code_challenge || p.code_challenge_method !== "S256") return { ok: false, error: "pkce_required", redirect } as Bad;
  let host = redirect;
  try {
    host = new URL(redirect).host || redirect;
  } catch {
    /* keep it */
  }
  return { ok: true as const, client: cl, redirect, host, requested: p.scope ? cleanScopes(p.scope) : null };
}

function withQuery(uri: string, q: Record<string, string | undefined>) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(q)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

export function denyRedirect(redirect: string, state?: string, error = "access_denied") {
  return withQuery(redirect, { error, state });
}

export function issueCode(userId: string, p: AuthorizeParams, redirect: string, scopes: Scope[]) {
  const code = randomToken(24);
  run(
    "INSERT INTO mcp_codes (code_hash, client_id, user_id, redirect_uri, challenge, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    sha256(code), String(p.client_id), userId, redirect, String(p.code_challenge), JSON.stringify(scopes), now() + CODE_TTL,
  );
  run("DELETE FROM mcp_codes WHERE expires_at < ?", now());
  return withQuery(redirect, { code, state: p.state });
}

// ---- tokens ----------------------------------------------------------------------------------------

function newTokens(grantId: number) {
  const access = `pho_at_${randomToken(32)}`;
  const refresh = `pho_rt_${randomToken(32)}`;
  const ts = now();
  run("INSERT INTO mcp_tokens (hash, grant_id, type, expires_at) VALUES (?, ?, 'access', ?)", sha256(access), grantId, ts + ACCESS_TTL);
  run("INSERT INTO mcp_tokens (hash, grant_id, type, expires_at) VALUES (?, ?, 'refresh', ?)", sha256(refresh), grantId, ts + REFRESH_TTL);
  run("DELETE FROM mcp_tokens WHERE expires_at IS NOT NULL AND expires_at < ?", ts);
  const g = one<{ scopes: string }>("SELECT scopes FROM mcp_grants WHERE id = ?", grantId);
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL / 1000,
    refresh_token: refresh,
    scope: (JSON.parse(g?.scopes ?? "[]") as string[]).join(" "),
  };
}

const s256 = (verifier: string) => crypto.createHash("sha256").update(verifier).digest("base64url");

type TokenError = { error: string; error_description?: string };

export function exchange(form: Record<string, string>): { ok: ReturnType<typeof newTokens> } | { err: TokenError } {
  if (!clientAuthOk(form.client_id, form.client_secret)) return { err: { error: "invalid_client" } };
  if (form.grant_type === "authorization_code") {
    const code = one<{ code_hash: string; client_id: string; user_id: string; redirect_uri: string; challenge: string; scopes: string; expires_at: number }>(
      "SELECT * FROM mcp_codes WHERE code_hash = ?",
      sha256(form.code ?? ""),
    );
    if (code) run("DELETE FROM mcp_codes WHERE code_hash = ?", code.code_hash); // single use
    if (!code || code.expires_at < now()) return { err: { error: "invalid_grant", error_description: "code expired or unknown" } };
    if (form.client_id && form.client_id !== code.client_id) return { err: { error: "invalid_grant", error_description: "client mismatch" } };
    if (!clientAuthOk(code.client_id, form.client_secret)) return { err: { error: "invalid_client" } };
    if (form.redirect_uri && form.redirect_uri !== code.redirect_uri) return { err: { error: "invalid_grant", error_description: "redirect_uri mismatch" } };
    if (!form.code_verifier || s256(form.code_verifier) !== code.challenge) return { err: { error: "invalid_grant", error_description: "PKCE check failed" } };
    const cl = client(code.client_id);
    const grantId = tx(() => {
      const r = run(
        "INSERT INTO mcp_grants (user_id, client_id, kind, name, scopes, created_at) VALUES (?, ?, 'oauth', ?, ?, ?)",
        code.user_id, code.client_id, cl?.name ?? "AI-App", code.scopes, now(),
      );
      return Number(r.lastInsertRowid);
    });
    return { ok: newTokens(grantId) };
  }
  if (form.grant_type === "refresh_token") {
    const t = one<{ hash: string; grant_id: number; expires_at: number; client_id: string | null }>(
      "SELECT t.hash, t.grant_id, t.expires_at, g.client_id FROM mcp_tokens t JOIN mcp_grants g ON g.id = t.grant_id WHERE t.hash = ? AND t.type = 'refresh'",
      sha256(form.refresh_token ?? ""),
    );
    if (!t || t.expires_at < now()) return { err: { error: "invalid_grant", error_description: "refresh token expired or revoked" } };
    if (form.client_id && t.client_id && form.client_id !== t.client_id) return { err: { error: "invalid_grant" } };
    if (t.client_id && !clientAuthOk(t.client_id, form.client_secret)) return { err: { error: "invalid_client" } };
    // Rotation: the old refresh token is used up.
    run("DELETE FROM mcp_tokens WHERE hash = ?", t.hash);
    return { ok: newTokens(t.grant_id) };
  }
  return { err: { error: "unsupported_grant_type" } };
}

export function revokeToken(token: string) {
  run("DELETE FROM mcp_tokens WHERE hash = ?", sha256(token));
}

/** A personal access key: for clients that send a fixed header instead of signing in. Shown once. */
export function createKey(userId: string, name: string, scopes: Scope[]) {
  const key = `pho_key_${randomToken(32)}`;
  const r = run("INSERT INTO mcp_grants (user_id, client_id, kind, name, scopes, created_at) VALUES (?, NULL, 'key', ?, ?, ?)", userId, name, JSON.stringify(scopes), now());
  run("INSERT INTO mcp_tokens (hash, grant_id, type, expires_at) VALUES (?, ?, 'key', NULL)", sha256(key), Number(r.lastInsertRowid));
  return { id: Number(r.lastInsertRowid), key };
}

export interface Caller {
  userId: string;
  grantId: number;
  grantName: string;
  scopes: Set<Scope>;
}

/** Who calls /mcp (Bearer token), or null. */
export function caller(c: Context): Caller | null {
  const h = c.req.header("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return null;
  const r = one<{ grant_id: number; type: string; expires_at: number | null; user_id: string; name: string; scopes: string; last_used_at: number | null; disabled: number }>(
    `SELECT t.grant_id, t.type, t.expires_at, g.user_id, g.name, g.scopes, g.last_used_at, u.disabled FROM mcp_tokens t
     JOIN mcp_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id WHERE t.hash = ?`,
    sha256(m[1]),
  );
  if (!r || r.disabled || (r.type !== "access" && r.type !== "key") || (r.expires_at !== null && r.expires_at < now())) return null;
  if (!r.last_used_at || now() - r.last_used_at > 60_000) run("UPDATE mcp_grants SET last_used_at = ? WHERE id = ?", now(), r.grant_id);
  return { userId: r.user_id, grantId: r.grant_id, grantName: r.name, scopes: new Set(cleanScopes(JSON.parse(r.scopes))) };
}

export function unauthorized(c: Context) {
  c.header("WWW-Authenticate", `Bearer resource_metadata="${baseUrl(c)}/.well-known/oauth-protected-resource"`);
  return c.json({ error: "invalid_token" }, 401);
}

// ---- for the settings page -------------------------------------------------------------------------

export function grants(userId: string) {
  return all<{ id: number; kind: string; name: string; scopes: string; created_at: number; last_used_at: number | null; client_id: string | null }>(
    "SELECT id, kind, name, scopes, created_at, last_used_at, client_id FROM mcp_grants WHERE user_id = ? ORDER BY created_at DESC",
    userId,
  ).map((g) => ({ id: g.id, kind: g.kind, name: g.name, scopes: cleanScopes(JSON.parse(g.scopes)), createdAt: g.created_at, lastUsedAt: g.last_used_at }));
}

export function ownGrant(userId: string, id: number) {
  const g = one<{ id: number }>("SELECT id FROM mcp_grants WHERE id = ? AND user_id = ?", id, userId);
  if (!g) throw new HTTPException(404, { message: "not_found" });
  return g;
}

export function updateGrant(userId: string, id: number, p: { name?: string; scopes?: Scope[] }) {
  ownGrant(userId, id);
  if (p.name !== undefined) run("UPDATE mcp_grants SET name = ? WHERE id = ?", p.name, id);
  if (p.scopes) run("UPDATE mcp_grants SET scopes = ? WHERE id = ?", JSON.stringify(cleanScopes(p.scopes)), id);
}

export function deleteGrant(userId: string, id: number) {
  ownGrant(userId, id);
  tx(() => {
    run("DELETE FROM mcp_tokens WHERE grant_id = ?", id);
    run("DELETE FROM mcp_grants WHERE id = ?", id);
  });
}

export function log(cl: Caller, tool: string, detail: string, ok: boolean) {
  run("INSERT INTO mcp_log (user_id, grant_id, grant_name, tool, detail, ok, at) VALUES (?, ?, ?, ?, ?, ?, ?)", cl.userId, cl.grantId, cl.grantName, tool, detail.slice(0, 300), ok ? 1 : 0, now());
  if (Math.random() < 0.05) {
    run("DELETE FROM mcp_log WHERE user_id = ? AND id NOT IN (SELECT id FROM mcp_log WHERE user_id = ? ORDER BY at DESC LIMIT 1000)", cl.userId, cl.userId);
  }
}

export function logOf(userId: string, limit = 100) {
  return all<{ id: number; grant_id: number | null; grant_name: string; tool: string; detail: string; ok: number; at: number }>(
    "SELECT id, grant_id, grant_name, tool, detail, ok, at FROM mcp_log WHERE user_id = ? ORDER BY at DESC LIMIT ?",
    userId, limit,
  ).map((r) => ({ id: r.id, grantId: r.grant_id, grant: r.grant_name, tool: r.tool, detail: r.detail, ok: !!r.ok, at: r.at }));
}
