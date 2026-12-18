import path from "node:path";

/** PHOTON_* environment variables. */
export function env(name: string): string | undefined {
  return process.env[`PHOTON_${name}`];
}

function required(name: string): string {
  const value = env(name);
  if (!value || value.trim() === "") {
    console.error(`[photon] Missing required environment variable PHOTON_${name}.`);
    process.exit(1);
  }
  return value.trim();
}

const secret = required("SECRET");
if (secret.length < 32) {
  console.error("[photon] PHOTON_SECRET must be at least 32 characters long (e.g. `openssl rand -hex 32`).");
  process.exit(1);
}

const publicUrl = (process.env.PUBLIC_URL ?? "").replace(/\/+$/, "");

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? "0.0.0.0",
  dataDir: path.resolve(process.env.DATA_DIR ?? "/data"),
  secret,
  /** Public base URL, e.g. https://mail.example.com. Needed for passkeys and push links. */
  publicUrl,
  /** Send cookies with the Secure flag. Defaults to true when PUBLIC_URL is https. */
  secureCookies:
    process.env.SECURE_COOKIES !== undefined
      ? process.env.SECURE_COOKIES === "true"
      : publicUrl.startsWith("https://"),
  sessionDays: Number(process.env.SESSION_DAYS ?? 30),
  webDir: path.resolve(process.env.WEB_DIR ?? path.join(import.meta.dirname, "../../web/dist")),
  version: env("VERSION") ?? "dev",
};
