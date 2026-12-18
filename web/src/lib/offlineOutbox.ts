import { useSyncExternalStore } from "react";
import { api, ApiError } from "./api";

/** Mails written without a connection: kept on this device and sent as soon as it is online again. */
export interface Queued {
  key: string;
  mail: Record<string, unknown> & { subject?: string; to?: { name?: string; address: string }[] };
  sendAt?: number;
  createdAt: number;
  error?: string;
}

const KEY = "photon.offlineOutbox";
const listeners = new Set<() => void>();
let cache: Queued[] = read();
function read(): Queued[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]") as Queued[];
  } catch {
    return [];
  }
}
function write(list: Queued[]) {
  cache = list;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage full */
  }
  listeners.forEach((l) => l());
}

export function queueOffline(mail: Queued["mail"], sendAt?: number) {
  write([...cache, { key: crypto.randomUUID(), mail, sendAt, createdAt: Date.now() }]);
}
export function dropQueued(key: string) {
  write(cache.filter((q) => q.key !== key));
}
export function useOfflineQueue() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => cache,
  );
}

/** A failure that means "no connection" rather than "the server said no". */
export const isOffline = (e: unknown) => !navigator.onLine || (!(e instanceof ApiError) && e instanceof TypeError);

let flushing = false;
/** Sends what waits; returns how many went out. */
export async function flushOffline() {
  if (flushing || !navigator.onLine || !cache.length) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const q of [...cache]) {
      try {
        await api("/mail/send", { body: { mail: q.mail, sendAt: q.sendAt && q.sendAt > Date.now() ? q.sendAt : undefined, undoSeconds: 0 } });
        dropQueued(q.key);
        sent++;
      } catch (e) {
        if (isOffline(e)) break;
        // The server refused it (e.g. the mailbox is gone): keep it visible with the reason.
        write(cache.map((x) => (x.key === q.key ? { ...x, error: e instanceof ApiError ? e.code : "generic" } : x)));
      }
    }
  } finally {
    flushing = false;
  }
  return sent;
}
