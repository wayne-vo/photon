import { api } from "./api";

/** A random id per device (browser), so the server can skip pushes to the device that has Photon open. */
export function deviceId() {
  try {
    let id = localStorage.getItem("photon.device");
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("photon.device", id);
    }
    return id;
  } catch {
    return "unknown";
  }
}

export function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** iPhone/iPad: push only works in the app added to the home screen. */
export function needsHomeScreen() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone;
  return ios && !standalone;
}

const b64ToBytes = (s: string) => {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("denied");
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api<{ key: string }>("/mail/push/key");
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) }));
  await api("/mail/push/subscribe", { body: { subscription: sub.toJSON(), device: deviceId() } });
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api("/mail/push/unsubscribe", { body: { endpoint: sub.endpoint } }).catch(() => undefined);
  await sub.unsubscribe();
}

/** Tells the server while this device shows Photon (no push to it then). */
export function trackVisibility() {
  const send = () =>
    void api("/mail/push/visible", { body: { device: deviceId(), visible: document.visibilityState === "visible" } }).catch(() => undefined);
  send();
  const t = window.setInterval(() => document.visibilityState === "visible" && send(), 30_000);
  document.addEventListener("visibilitychange", send);
  return () => {
    window.clearInterval(t);
    document.removeEventListener("visibilitychange", send);
  };
}
