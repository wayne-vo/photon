import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { api } from "./api";

export const passkeysSupported = () => typeof window !== "undefined" && browserSupportsWebAuthn();

/** Sign in with Face ID / Touch ID / Windows Hello / security key. Throws on cancel. */
export async function signInWithPasskey() {
  const { key, options } = await api<{ key: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>("/auth/passkey/options", { method: "POST" });
  const response = await startAuthentication({ optionsJSON: options });
  await api("/auth/passkey/verify", { body: { key, response } });
}

/** Adds a passkey on this device for the signed-in user. */
export async function addPasskey(name: string) {
  const options = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/me/passkeys/options", { method: "POST" });
  const response = await startRegistration({ optionsJSON: options });
  await api("/me/passkeys", { body: { name, response } });
}

/** The browser's "cancelled / timed out" – not worth an error message. */
export const isAbort = (err: unknown) => err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError");
