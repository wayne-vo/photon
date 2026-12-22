import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

/** Outlook.com through the browser on the server: is the browser set up at all? */
export function useWebmail() {
  return useQuery({ queryKey: ["webmail"], queryFn: () => api<{ available: boolean }>("/mail/webmail"), staleTime: 5 * 60_000 });
}

// ---- the live picture, opened from anywhere (<WebmailGate /> in the Shell) -----------------
export interface WebmailRequest {
  /** An existing mailbox, or the address and name of a new one. */
  accountId?: number;
  email: string;
  name?: string;
  /** For a new mailbox: private Outlook.com or a work/school Microsoft 365 account. */
  variant?: "private" | "work";
}
let current: WebmailRequest | null = null;
const listeners = new Set<() => void>();
export function openWebmail(r: WebmailRequest | null) {
  current = r;
  listeners.forEach((l) => l());
}
export function useWebmailRequest() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

/** Photon can't send from such a mailbox: replying opens Outlook.com instead of a draft from another address. */
export function replyInWebmail(accounts: { id: number; email: string; provider: string }[] | undefined, accountId: number) {
  const a = accounts?.find((x) => x.id === accountId && x.provider === "outlookweb");
  if (a) openWebmail({ accountId: a.id, email: a.email });
  return !!a;
}
