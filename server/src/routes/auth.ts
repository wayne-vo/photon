import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  checkRateLimit,
  clearFailures,
  clientIp,
  createSession,
  destroySession,
  recordFailure,
  toPublicUser,
  type AppEnv,
  type UserRow,
} from "../auth.js";
import { burnPasswordCheck, hashPassword, randomId, verifyPassword } from "../crypto.js";
import { db, now } from "../db.js";
import { config } from "../config.js";
import { createChallenge, deleteChallenge, loadChallenge, verifySecondFactor } from "../twofactor.js";
import { authenticationOptions, finishAuthentication } from "../passkeys.js";

export const usernameSchema = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[a-zA-Z0-9._-]+$/, "invalid_username");
export const passwordSchema = z.string().min(10).max(200);
export const displayNameSchema = z.string().trim().min(1).max(60);

function userCount() {
  return (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
}

export const authRoutes = new Hono<AppEnv>()
  .get("/status", (c) => {
    const user = c.get("user");
    return c.json({
      needsSetup: userCount() === 0,
      version: config.version,
      user: user ? toPublicUser(user) : null,
    });
  })

  .post("/setup", async (c) => {
    const body = z
      .object({ username: usernameSchema, displayName: displayNameSchema, password: passwordSchema })
      .parse(await c.req.json());
    const hash = await hashPassword(body.password);
    const id = randomId();
    const ts = now();
    // The count check and the insert run in one transaction so two parallel setups cannot both win.
    db.exec("BEGIN IMMEDIATE");
    try {
      if (userCount() > 0) throw new HTTPException(409, { message: "already_set_up" });
      db.prepare(
        "INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', ?, ?)",
      ).run(id, body.username, body.displayName, hash, ts, ts);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    createSession(c, id);
    return c.json({ ok: true });
  })

  .post("/login", async (c) => {
    const body = z.object({ username: z.string().trim().min(1).max(100), password: z.string().min(1).max(200) }).parse(
      await c.req.json(),
    );
    const key = `${clientIp(c)}:${body.username.toLowerCase()}`;
    checkRateLimit(key);
    const user = db.prepare("SELECT * FROM users WHERE username = ?").get(body.username) as UserRow | undefined;
    if (!user) {
      await burnPasswordCheck(body.password);
      recordFailure(key);
      throw new HTTPException(401, { message: "invalid_credentials" });
    }
    const ok = await verifyPassword(body.password, user.password_hash);
    if (!ok || user.disabled) {
      recordFailure(key);
      throw new HTTPException(401, { message: ok ? "account_disabled" : "invalid_credentials" });
    }
    clearFailures(key);
    if (user.totp_enc) {
      // Password is right; the session is only created after the second factor.
      return c.json({ ok: false, twoFactor: true, challenge: createChallenge(user.id) });
    }
    createSession(c, user.id);
    return c.json({ ok: true });
  })

  /** Passkey sign-in, step 1: a challenge for the device. */
  .post("/passkey/options", async (c) => c.json(await authenticationOptions(c)))

  /** Step 2: the signed answer; a passkey replaces password and second factor. */
  .post("/passkey/verify", async (c) => {
    const body = z.object({ key: z.string().min(10).max(200), response: z.record(z.string(), z.unknown()) }).parse(await c.req.json());
    const key = `passkey:${clientIp(c)}`;
    checkRateLimit(key);
    const res = await finishAuthentication(c, body.key, body.response as never);
    if (!res.ok) {
      recordFailure(key);
      throw new HTTPException(401, { message: res.error });
    }
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(res.userId) as UserRow | undefined;
    if (!user || user.disabled) throw new HTTPException(401, { message: "account_disabled" });
    clearFailures(key);
    createSession(c, user.id);
    return c.json({ ok: true });
  })

  .post("/login/2fa", async (c) => {
    const body = z
      .object({ challenge: z.string().min(10).max(200), code: z.string().trim().min(6).max(40) })
      .parse(await c.req.json());
    const user = loadChallenge(body.challenge);
    if (!user) throw new HTTPException(401, { message: "challenge_expired" });
    // Also limit per user and address, independent of the challenge.
    const key = `2fa:${clientIp(c)}:${user.id}`;
    checkRateLimit(key);
    const method = verifySecondFactor(user, body.code);
    if (!method) {
      recordFailure(key);
      throw new HTTPException(401, { message: "invalid_code" });
    }
    clearFailures(key);
    deleteChallenge(body.challenge);
    createSession(c, user.id);
    return c.json({ ok: true, usedRecoveryCode: method === "recovery" });
  })

  .post("/logout", (c) => {
    destroySession(c);
    return c.json({ ok: true });
  });
