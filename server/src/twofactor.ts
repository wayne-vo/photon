import type { UserRow } from "./auth.js";
import { decrypt, encrypt, randomToken, sha256 } from "./crypto.js";
import { db, now } from "./db.js";
import { generateRecoveryCodes, normaliseRecoveryCode, verifyTotp } from "./totp.js";

const CHALLENGE_MINUTES = 5;
const CHALLENGE_ATTEMPTS = 5;

interface TotpData {
  secret: string;
}

export function encryptTotp(secret: string) {
  return encrypt({ secret } satisfies TotpData);
}

export function decryptTotp(payload: string) {
  return decrypt<TotpData>(payload).secret;
}

/**
 * Checks a second factor: a 6-digit authenticator code or an unused recovery code.
 * A successful TOTP code is recorded so it cannot be reused; a recovery code is spent.
 */
export function verifySecondFactor(user: UserRow, input: string): "totp" | "recovery" | null {
  if (!user.totp_enc) return null;
  const code = input.trim();
  if (/^\d[\d\s]{4,8}\d$/.test(code)) {
    const step = verifyTotp(decryptTotp(user.totp_enc), code, user.totp_last_step);
    if (step === null) return null;
    // Guarded update: two parallel requests with the same code cannot both succeed.
    const res = db
      .prepare("UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?")
      .run(step, user.id, step);
    return res.changes === 1 ? "totp" : null;
  }
  const normalised = normaliseRecoveryCode(code);
  if (normalised.length !== 10) return null;
  const res = db
    .prepare("UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
    .run(now(), user.id, sha256(normalised));
  return res.changes === 1 ? "recovery" : null;
}

/** Replaces all recovery codes of a user and returns the new ones in plain text (shown once). */
export function issueRecoveryCodes(userId: string): string[] {
  const codes = generateRecoveryCodes();
  db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
  const insert = db.prepare("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)");
  for (const c of codes) insert.run(userId, sha256(normaliseRecoveryCode(c)));
  return codes;
}

export function recoveryCodesLeft(userId: string): number {
  return (
    db.prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL").get(userId) as {
      n: number;
    }
  ).n;
}

export function disableTwoFactor(userId: string) {
  db.prepare("UPDATE users SET totp_enc = NULL, totp_pending_enc = NULL, totp_last_step = 0, updated_at = ? WHERE id = ?").run(
    now(),
    userId,
  );
  db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM login_challenges WHERE user_id = ?").run(userId);
}

// ---- Login challenges ----------------------------------------------------------
// After a correct password, the client gets a short-lived challenge token instead of a session.

export function createChallenge(userId: string): string {
  const ts = now();
  db.prepare("DELETE FROM login_challenges WHERE expires_at < ?").run(ts);
  const token = randomToken();
  db.prepare("INSERT INTO login_challenges (id_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    sha256(token),
    userId,
    ts + CHALLENGE_MINUTES * 60 * 1000,
  );
  return token;
}

/** Returns the user of a valid challenge and counts the attempt. Null if expired or used up. */
export function loadChallenge(token: string): UserRow | null {
  const hash = sha256(token);
  const row = db.prepare("SELECT user_id, expires_at, attempts FROM login_challenges WHERE id_hash = ?").get(hash) as
    | { user_id: string; expires_at: number; attempts: number }
    | undefined;
  if (!row) return null;
  if (row.expires_at < now() || row.attempts >= CHALLENGE_ATTEMPTS) {
    db.prepare("DELETE FROM login_challenges WHERE id_hash = ?").run(hash);
    return null;
  }
  db.prepare("UPDATE login_challenges SET attempts = attempts + 1 WHERE id_hash = ?").run(hash);
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(row.user_id) as UserRow | undefined;
  return user && !user.disabled ? user : null;
}

export function deleteChallenge(token: string) {
  db.prepare("DELETE FROM login_challenges WHERE id_hash = ?").run(sha256(token));
}
