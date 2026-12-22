// Credentials per mailbox: a password, or a Microsoft sign-in (OAuth device code, no password stored in Photon).
// For Microsoft only the refresh token is stored (encrypted); the short-lived access token stays in memory.
import { decrypt, encrypt } from "../crypto.js";
import { run } from "../db.js";

/** Cookies of the server browser (webmail.ts). */
export interface WebCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}
export type Secret =
  | { kind: "password"; password: string }
  | { kind: "microsoft"; tenant: string; refresh: string }
  | { kind: "webmail"; cookies: WebCookie[]; base?: string };

export interface AccountRow {
  id: number;
  user_id: string;
  email: string;
  name: string;
  icon: string;
  label: string;
  color: string;
  provider: string;
  area: "private" | "work";
  imap_host: string;
  imap_port: number;
  imap_tls: number;
  smtp_host: string;
  smtp_port: number;
  smtp_tls: number;
  username: string;
  secret_enc: string;
  signature: string;
  enabled: number;
  notify: number;
  saves_sent: number | null;
  position: number;
  created_at: number;
}

export const readSecret = (a: AccountRow) => decrypt<Secret>(a.secret_enc);
export const sealSecret = (s: Secret) => encrypt(s);

// Thunderbird's public client id at Microsoft (it is in Thunderbird's source). Most organisations have already allowed it;
// an own app registration would first need approval by their IT. Can be replaced with PHOTON_MS_CLIENT_ID.
const MS_CLIENT = process.env.PHOTON_MS_CLIENT_ID || "9e5f94bc-e8a4-4e73-b8be-63364c29d753";
const MS_SCOPE = "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid profile email";
const MS = "https://login.microsoftonline.com";

const fresh = new Map<number, { token: string; until: number }>();
const pending = new Map<string, { userId: string; tenant: string; deviceCode: string; until: number; email: string }>();

async function msCall(tenant: string, path: string, fields: Record<string, string>) {
  const r = await fetch(`${MS}/${tenant}/oauth2/v2.0/${path}`, { method: "POST", body: new URLSearchParams(fields), signal: AbortSignal.timeout(20000) });
  return { ok: r.ok, d: (await r.json().catch(() => ({}))) as Record<string, string & number> };
}

async function tenantFor(email: string) {
  const domain = email.split("@")[1].toLowerCase();
  if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domain)) return "consumers";
  try {
    const r = await fetch(`${MS}/${domain}/v2.0/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) });
    const d = (await r.json()) as { issuer?: string };
    const m = /microsoftonline\.com\/([0-9a-f-]{36})\//.exec(d.issuer || "");
    if (m) return m[1];
  } catch {
    /* fall through */
  }
  return "organizations";
}

export class MailError extends Error {
  constructor(public code: string, public status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 502 = 400, detail?: string) {
    super(detail || code);
  }
}

export async function msStart(userId: string, email: string) {
  const tenant = await tenantFor(email);
  const { ok, d } = await msCall(tenant, "devicecode", { client_id: MS_CLIENT, scope: MS_SCOPE });
  if (!ok || !d.device_code) throw new MailError("ms_start_failed", 502, String(d.error_description || d.error || "").split("\r")[0].slice(0, 200));
  const id = crypto.randomUUID();
  for (const [k, v] of pending) if (v.until < Date.now()) pending.delete(k);
  pending.set(id, { userId, tenant, deviceCode: d.device_code, until: Date.now() + (d.expires_in || 900) * 1000, email });
  return { id, code: String(d.user_code), url: String(d.verification_uri || "https://login.microsoft.com/device"), expiresIn: Number(d.expires_in || 900), interval: Number(d.interval || 5) };
}

/** Ask once: still waiting, or the sign-in is done. */
export async function msPoll(userId: string, id: string): Promise<{ waiting: true } | { waiting: false; username: string; secret: Secret; token: string; until: number }> {
  const a = pending.get(id);
  if (!a || a.userId !== userId) throw new MailError("ms_expired", 410);
  const { ok, d } = await msCall(a.tenant, "token", {
    client_id: MS_CLIENT,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: a.deviceCode,
  });
  if (!ok) {
    if (d.error === "authorization_pending" || d.error === "slow_down") return { waiting: true };
    pending.delete(id);
    const t = String(d.error_description || d.error || "");
    if (d.error === "expired_token") throw new MailError("ms_expired", 410);
    if (d.error === "authorization_declined") throw new MailError("ms_declined", 400);
    if (/AADSTS(65001|90094|650052|65004)/.test(t)) throw new MailError("ms_admin_consent", 403);
    if (/AADSTS(53003|53000|50158|530032)/.test(t)) throw new MailError("ms_policy", 403);
    throw new MailError("ms_failed", 400, t.split("\r")[0].slice(0, 220));
  }
  pending.delete(id);
  let username = a.email;
  try {
    const p = JSON.parse(Buffer.from(String(d.id_token).split(".")[1], "base64url").toString()) as Record<string, string>;
    username = (p.preferred_username || p.email || p.upn || a.email).toLowerCase();
  } catch {
    /* keep the address */
  }
  return {
    waiting: false,
    username,
    secret: { kind: "microsoft", tenant: a.tenant, refresh: String(d.refresh_token) },
    token: String(d.access_token),
    until: Date.now() + Number(d.expires_in || 3600) * 1000,
  };
}

export function rememberToken(accountId: number, token: string, until: number) {
  fresh.set(accountId, { token, until });
}

async function msAccessToken(a: AccountRow, s: Extract<Secret, { kind: "microsoft" }>) {
  const f = fresh.get(a.id);
  if (f && f.until > Date.now() + 120_000) return f.token;
  const { ok, d } = await msCall(s.tenant, "token", { client_id: MS_CLIENT, grant_type: "refresh_token", refresh_token: s.refresh, scope: MS_SCOPE });
  if (!ok || !d.access_token) throw Object.assign(new MailError("ms_signin_expired", 401), { authenticationFailed: true });
  if (d.refresh_token && d.refresh_token !== s.refresh) {
    run("UPDATE accounts SET secret_enc = ? WHERE id = ?", sealSecret({ ...s, refresh: String(d.refresh_token) }), a.id);
  }
  fresh.set(a.id, { token: String(d.access_token), until: Date.now() + Number(d.expires_in || 3600) * 1000 });
  return String(d.access_token);
}

/** Auth object for ImapFlow. */
export async function imapAuth(a: AccountRow) {
  const s = readSecret(a);
  if (s.kind === "microsoft") return { user: a.username, accessToken: await msAccessToken(a, s) };
  if (s.kind === "webmail") throw new MailError("webmail_readonly", 409);
  return { user: a.username, pass: s.password };
}

/** Auth object for nodemailer. */
export async function smtpAuth(a: AccountRow) {
  const s = readSecret(a);
  if (s.kind === "microsoft") return { type: "OAuth2" as const, user: a.username, accessToken: await msAccessToken(a, s) };
  if (s.kind === "webmail") throw new MailError("webmail_readonly", 409);
  return { user: a.username, pass: s.password };
}

export function forget(accountId: number) {
  fresh.delete(accountId);
}
