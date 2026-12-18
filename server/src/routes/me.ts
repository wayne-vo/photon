import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { deletePasskey, finishRegistration, listPasskeys, registrationOptions } from "../passkeys.js";
import { hashPassword, verifyPassword } from "../crypto.js";
import { db, now } from "../db.js";
import { displayNameSchema, passwordSchema } from "./auth.js";
import { decryptTotp, disableTwoFactor, encryptTotp, issueRecoveryCodes, recoveryCodesLeft, verifySecondFactor } from "../twofactor.js";
import { currentStep, generateSecret, otpauthUri, qrSvg, verifyTotp } from "../totp.js";
import { userPrefs, type UserRow } from "../auth.js";

async function requirePassword(user: UserRow, password: string) {
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new HTTPException(400, { message: "wrong_password" });
  }
}

/** JPEG, PNG or WebP by magic bytes – never trust the content-type header. */
function imageMime(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function reloadUser(id: string) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as UserRow;
}

export const meRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/passkeys", (c) => c.json(listPasskeys(c.get("user").id)))
  .post("/passkeys/options", async (c) => c.json(await registrationOptions(c, c.get("user"))))
  .post("/passkeys", async (c) => {
    const body = z.object({ name: z.string().trim().max(80).default(""), response: z.record(z.string(), z.unknown()) }).parse(await c.req.json());
    const res = await finishRegistration(c, c.get("user").id, body.response as never, body.name);
    if (!res.ok) throw new HTTPException(400, { message: res.error });
    return c.json({ ok: true }, 201);
  })
  .delete("/passkeys/:id", (c) => {
    deletePasskey(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true });
  })

  .patch("/", async (c) => {
    const user = c.get("user");
    const body = z
      .object({
        displayName: displayNameSchema.optional(),
        theme: z.enum(["system", "light", "dark"]).optional(),
        locale: z.enum(["de", "en"]).optional(),
      })
      .parse(await c.req.json());
    db.prepare(
      "UPDATE users SET display_name = COALESCE(?, display_name), theme = COALESCE(?, theme), locale = COALESCE(?, locale), updated_at = ? WHERE id = ?",
    ).run(body.displayName ?? null, body.theme ?? null, body.locale ?? null, now(), user.id);
    return c.json({ ok: true });
  })

  .post("/password", async (c) => {
    const user = c.get("user");
    const body = z.object({ current: z.string().min(1), next: passwordSchema }).parse(await c.req.json());
    if (!(await verifyPassword(body.current, user.password_hash))) {
      throw new HTTPException(400, { message: "wrong_password" });
    }
    db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(
      await hashPassword(body.next),
      now(),
      user.id,
    );
    // Sign out every other device.
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?").run(user.id, c.get("sessionHash"));
    return c.json({ ok: true });
  })

  .get("/sessions", (c) => {
    const user = c.get("user");
    const rows = db
      .prepare("SELECT id_hash, user_agent, created_at, last_seen_at FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC")
      .all(user.id) as { id_hash: string; user_agent: string | null; created_at: number; last_seen_at: number }[];
    return c.json(
      rows.map((r) => ({
        id: r.id_hash.slice(0, 16),
        userAgent: r.user_agent,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
        current: r.id_hash === c.get("sessionHash"),
      })),
    );
  })

  .delete("/sessions/others", (c) => {
    const user = c.get("user");
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?").run(user.id, c.get("sessionHash"));
    return c.json({ ok: true });
  })

  // ---- Two-factor authentication ---------------------------------------------
  .get("/2fa", (c) => {
    const user = c.get("user");
    return c.json({ enabled: !!user.totp_enc, recoveryCodesLeft: user.totp_enc ? recoveryCodesLeft(user.id) : 0 });
  })

  /** Step 1: confirm the password, get a new secret as QR code. Nothing is active yet. */
  .post("/2fa/setup", async (c) => {
    const user = c.get("user");
    const body = z.object({ password: z.string().min(1).max(200) }).parse(await c.req.json());
    if (user.totp_enc) throw new HTTPException(409, { message: "two_factor_already_enabled" });
    await requirePassword(user, body.password);
    const secret = generateSecret();
    db.prepare("UPDATE users SET totp_pending_enc = ?, updated_at = ? WHERE id = ?").run(encryptTotp(secret), now(), user.id);
    const uri = otpauthUri(secret, user.username);
    return c.json({ secret, uri, qr: await qrSvg(uri) });
  })

  /** Step 2: the first code from the app proves it is set up. Returns the recovery codes once. */
  .post("/2fa/enable", async (c) => {
    const user = c.get("user");
    const body = z.object({ code: z.string().trim().min(6).max(12) }).parse(await c.req.json());
    if (user.totp_enc) throw new HTTPException(409, { message: "two_factor_already_enabled" });
    if (!user.totp_pending_enc) throw new HTTPException(400, { message: "no_pending_setup" });
    const step = verifyTotp(decryptTotp(user.totp_pending_enc), body.code);
    if (step === null) throw new HTTPException(400, { message: "invalid_code" });
    db.prepare(
      "UPDATE users SET totp_enc = totp_pending_enc, totp_pending_enc = NULL, totp_last_step = ?, updated_at = ? WHERE id = ?",
    ).run(Math.max(step, currentStep() - 1), now(), user.id);
    const recoveryCodes = issueRecoveryCodes(user.id);
    // Other devices were signed in with the password alone.
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?").run(user.id, c.get("sessionHash"));
    return c.json({ ok: true, recoveryCodes });
  })

  .post("/2fa/recovery-codes", async (c) => {
    const user = c.get("user");
    const body = z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(6).max(40) }).parse(await c.req.json());
    if (!user.totp_enc) throw new HTTPException(400, { message: "two_factor_not_enabled" });
    await requirePassword(user, body.password);
    if (!verifySecondFactor(reloadUser(user.id), body.code)) throw new HTTPException(400, { message: "invalid_code" });
    return c.json({ ok: true, recoveryCodes: issueRecoveryCodes(user.id) });
  })

  .post("/2fa/disable", async (c) => {
    const user = c.get("user");
    const body = z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(6).max(40) }).parse(await c.req.json());
    if (!user.totp_enc) throw new HTTPException(400, { message: "two_factor_not_enabled" });
    await requirePassword(user, body.password);
    if (!verifySecondFactor(reloadUser(user.id), body.code)) throw new HTTPException(400, { message: "invalid_code" });
    disableTwoFactor(user.id);
    return c.json({ ok: true });
  })

  // ---- Profile picture ------------------------------------------------------------
  /** The client crops and scales the picture; we only check that it really is an image. */
  .put("/avatar", async (c) => {
    const user = c.get("user");
    const buf = Buffer.from(await c.req.arrayBuffer());
    if (buf.length === 0 || buf.length > 3 * 1024 * 1024) throw new HTTPException(400, { message: "invalid_image" });
    const mime = imageMime(buf);
    if (!mime) throw new HTTPException(400, { message: "invalid_image" });
    const ts = now();
    db.prepare(
      "INSERT INTO avatars (user_id, mime, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at",
    ).run(user.id, mime, buf, ts);
    db.prepare("UPDATE users SET avatar_version = ?, updated_at = ? WHERE id = ?").run(ts, ts, user.id);
    return c.json({ ok: true, avatar: ts });
  })
  .delete("/avatar", (c) => {
    const user = c.get("user");
    db.prepare("DELETE FROM avatars WHERE user_id = ?").run(user.id);
    db.prepare("UPDATE users SET avatar_version = 0, updated_at = ? WHERE id = ?").run(now(), user.id);
    return c.json({ ok: true });
  })

  // ---- Preferences (Today layout, table columns, excluded folders …) --------------------
  .get("/prefs", (c) => c.json(userPrefs(c.get("user"))))

  /** Merges top-level keys; a key set to null is removed. */
  .patch("/prefs", async (c) => {
    const user = c.get("user");
    const patch = z.record(z.string().max(60), z.unknown()).parse(await c.req.json());
    const next: Record<string, unknown> = { ...userPrefs(reloadUser(user.id)) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    const json = JSON.stringify(next);
    if (json.length > 64 * 1024) throw new HTTPException(400, { message: "prefs_too_large" });
    db.prepare("UPDATE users SET prefs = ?, updated_at = ? WHERE id = ?").run(json, now(), user.id);
    return c.json(next);
  });

