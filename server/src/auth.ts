import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { config } from "./config.js";
import { randomToken, sha256 } from "./crypto.js";
import { db, now } from "./db.js";

export const SESSION_COOKIE = "photon_session";
function sessionToken(c: Context) {
  return getCookie(c, SESSION_COOKIE);
}

export type Role = "admin" | "user";

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: Role;
  theme: string;
  locale: string;
  disabled: number;
  created_at: number;
  updated_at: number;
  totp_enc: string | null;
  totp_pending_enc: string | null;
  totp_last_step: number;
  prefs: string;
  avatar_version: number;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  theme: string;
  locale: string;
  disabled: boolean;
  createdAt: number;
  twoFactor: boolean;
  /** 0 = no picture; otherwise a cache-busting version for /api/avatars/:id. */
  avatar: number;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    theme: row.theme,
    locale: row.locale,
    disabled: row.disabled === 1,
    createdAt: row.created_at,
    twoFactor: !!row.totp_enc,
    avatar: row.avatar_version ?? 0,
  };
}

export type AppEnv = {
  Variables: {
    user: UserRow;
    sessionHash: string;
  };
};

const DAY = 24 * 60 * 60 * 1000;

export function createSession(c: Context, userId: string) {
  const token = randomToken();
  const ts = now();
  db.prepare(
    "INSERT INTO sessions (id_hash, user_id, user_agent, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(sha256(token), userId, c.req.header("user-agent")?.slice(0, 300) ?? null, ts, ts, ts + config.sessionDays * DAY);
  setSessionCookie(c, token);
}

function setSessionCookie(c: Context, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "Lax",
    path: "/",
    maxAge: config.sessionDays * 24 * 60 * 60,
  });
}

export function destroySession(c: Context) {
  const token = sessionToken(c);
  if (token) db.prepare("DELETE FROM sessions WHERE id_hash = ?").run(sha256(token));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

/** Loads the session user if present. Never rejects. */
export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = sessionToken(c);
  if (token) {
    const hash = sha256(token);
    const row = db
      .prepare(
        `SELECT u.*, s.expires_at AS s_expires, s.last_seen_at AS s_seen FROM sessions s
         JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
      )
      .get(hash) as (UserRow & { s_expires: number; s_seen: number }) | undefined;
    const ts = now();
    if (row && row.s_expires > ts && row.disabled === 0) {
      // Sliding expiry, written at most once per hour.
      if (ts - row.s_seen > 60 * 60 * 1000) {
        db.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?").run(
          ts,
          ts + config.sessionDays * DAY,
          hash,
        );
      }
      const { s_expires: _e, s_seen: _s, ...user } = row;
      c.set("user", user as UserRow);
      c.set("sessionHash", hash);
    } else if (row) {
      db.prepare("DELETE FROM sessions WHERE id_hash = ?").run(hash);
    }
  }
  await next();
};

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user")) throw new HTTPException(401, { message: "unauthenticated" });
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get("user");
  if (!user) throw new HTTPException(401, { message: "unauthenticated" });
  if (user.role !== "admin") throw new HTTPException(403, { message: "forbidden" });
  await next();
};

/**
 * CSRF protection: state-changing API requests must carry the X-Photon header.
 * Browsers cannot send custom headers cross-origin without a CORS preflight,
 * which this server never approves.
 */
export const csrfGuard: MiddlewareHandler = async (c, next) => {
  const method = c.req.method;
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    if (c.req.header("x-photon") !== "1") throw new HTTPException(403, { message: "csrf" });
  }
  await next();
};

/** Very small in-memory limiter for login attempts. */
const attempts = new Map<string, { count: number; until: number }>();
export function checkRateLimit(key: string) {
  const entry = attempts.get(key);
  const ts = now();
  if (entry && entry.until > ts && entry.count >= 8) {
    throw new HTTPException(429, { message: "too_many_attempts" });
  }
}
export function recordFailure(key: string) {
  const ts = now();
  const entry = attempts.get(key);
  if (!entry || entry.until < ts) attempts.set(key, { count: 1, until: ts + 15 * 60 * 1000 });
  else entry.count += 1;
}
export function clearFailures(key: string) {
  attempts.delete(key);
}

export function clientIp(c: Context) {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0].trim() ??
    c.req.header("x-real-ip") ??
    "unknown"
  );
}

/** The user's preferences object (never throws on bad JSON). */
export function userPrefs(user: UserRow): Record<string, unknown> {
  try {
    const v = JSON.parse(user.prefs || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

