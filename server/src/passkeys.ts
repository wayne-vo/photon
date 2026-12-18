import type { Context } from "hono";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { config } from "./config.js";
import { randomToken } from "./crypto.js";
import { db, now } from "./db.js";

/**
 * Passkeys (WebAuthn): sign in with Face ID / Touch ID / Windows Hello or a security key.
 * A passkey is a full sign-in on its own (possession + biometrics/PIN), so it skips TOTP.
 */

export interface PasskeyRow {
  id: string; // credential ID, base64url
  user_id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string | null;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

/** Relying party: the host and origin people open Photon at. */
export function relyingParty(c: Context) {
  const origin = config.publicUrl || new URL(c.req.url).origin;
  return { rpID: new URL(origin).hostname, origin };
}

// Challenges live a few minutes in memory (single process).
const challenges = new Map<string, { challenge: string; userId?: string; expires: number }>();
function remember(key: string, challenge: string, userId?: string) {
  const ts = Date.now();
  for (const [k, v] of challenges) if (v.expires < ts) challenges.delete(k);
  challenges.set(key, { challenge, userId, expires: ts + 5 * 60 * 1000 });
}
function take(key: string) {
  const v = challenges.get(key);
  challenges.delete(key);
  return v && v.expires > Date.now() ? v : undefined;
}

export function listPasskeys(userId: string) {
  const rows = db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at").all(userId) as unknown as PasskeyRow[];
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}

export function deletePasskey(userId: string, id: string) {
  db.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId);
}

export async function registrationOptions(c: Context, user: { id: string; username: string; display_name: string }) {
  const { rpID } = relyingParty(c);
  const existing = db.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?").all(user.id) as { id: string; transports: string | null }[];
  const options = await generateRegistrationOptions({
    rpName: "Photon",
    rpID,
    userName: user.username,
    userDisplayName: user.display_name || user.username,
    userID: new TextEncoder().encode(user.id),
    attestationType: "none",
    excludeCredentials: existing.map((e) => ({ id: e.id, transports: e.transports ? (JSON.parse(e.transports) as AuthenticatorTransportFuture[]) : undefined })),
    // Discoverable credential: sign in without typing the user name.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  remember(`reg:${user.id}`, options.challenge, user.id);
  return options;
}

export async function finishRegistration(c: Context, userId: string, response: RegistrationResponseJSON, name: string) {
  const pending = take(`reg:${userId}`);
  if (!pending) return { ok: false as const, error: "challenge_expired" };
  const { rpID, origin } = relyingParty(c);
  let verification;
  try {
    verification = await verifyRegistrationResponse({ response, expectedChallenge: pending.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  } catch {
    return { ok: false as const, error: "invalid_passkey" };
  }
  if (!verification.verified || !verification.registrationInfo) return { ok: false as const, error: "invalid_passkey" };
  const cred = verification.registrationInfo.credential;
  db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    cred.id,
    userId,
    cred.publicKey,
    cred.counter,
    cred.transports ? JSON.stringify(cred.transports) : null,
    name.slice(0, 80) || "Passkey",
    now(),
  );
  return { ok: true as const };
}

/** Options for the sign-in page; the returned key identifies the challenge. */
export async function authenticationOptions(c: Context) {
  const { rpID } = relyingParty(c);
  const options = await generateAuthenticationOptions({ rpID, userVerification: "required" });
  const key = randomToken();
  remember(`auth:${key}`, options.challenge);
  return { key, options };
}

/** Returns the user ID when the passkey checks out. */
export async function finishAuthentication(c: Context, key: string, response: AuthenticationResponseJSON) {
  const pending = take(`auth:${key}`);
  if (!pending) return { ok: false as const, error: "challenge_expired" };
  const row = db.prepare("SELECT * FROM passkeys WHERE id = ?").get(response.id) as PasskeyRow | undefined;
  if (!row) return { ok: false as const, error: "unknown_passkey" };
  const { rpID, origin } = relyingParty(c);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.counter,
        transports: row.transports ? (JSON.parse(row.transports) as AuthenticatorTransportFuture[]) : undefined,
      },
    });
  } catch {
    return { ok: false as const, error: "invalid_passkey" };
  }
  if (!verification.verified) return { ok: false as const, error: "invalid_passkey" };
  db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(verification.authenticationInfo.newCounter, now(), row.id);
  return { ok: true as const, userId: row.user_id };
}
