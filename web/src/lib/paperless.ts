import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

// ---- types (as the server sends them) -----------------------------------------------------

export interface PaperlessConfig {
  tags: number[];
  correspondent: number | null;
  documentType: number | null;
  mailDate: boolean;
}
export interface PaperlessSettings {
  configured: boolean;
  url: string;
  tokenHint?: string;
  config: PaperlessConfig;
}
export interface Named {
  id: number;
  name: string;
  color?: string;
}
export interface PaperlessMeta {
  tags: Named[];
  correspondents: Named[];
  documentTypes: Named[];
}
export interface PaperlessDoc {
  id: number;
  title: string;
  created: string;
  fileName: string;
  correspondent: number | null;
  url: string;
}
export type TaskState = { state: "pending" } | { state: "done"; documentId: number | null; url: string | null } | { state: "failed"; message: string };

export function usePaperless() {
  return useQuery({ queryKey: ["paperless", "settings"], queryFn: () => api<PaperlessSettings>("/paperless/settings"), staleTime: 60_000 });
}
export function usePaperlessMeta(enabled = true) {
  return useQuery({ queryKey: ["paperless", "meta"], queryFn: () => api<PaperlessMeta>("/paperless/meta"), enabled, staleTime: 5 * 60_000, retry: false });
}

// ---- "send to Paperless" dialog, opened from anywhere (<PaperlessHost /> in the Shell) -----------------

export interface PaperlessRequest {
  messageId: number;
  subject: string;
  date: number;
  attachments: { part: string; name: string; type: string; size: number }[];
  /** What is ticked at the start: attachment parts, and/or the mail as PDF. */
  parts: string[];
  pdf: boolean;
}

let current: PaperlessRequest | null = null;
const listeners = new Set<() => void>();
export function openPaperless(r: PaperlessRequest | null) {
  current = r;
  listeners.forEach((l) => l());
}
export function usePaperlessRequest() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

/** Waits until Paperless has processed the uploads (it works in the background). */
export async function waitForTasks(ids: string[], onDone: (results: TaskState[]) => void) {
  const results: TaskState[] = ids.map(() => ({ state: "pending" }));
  const started = Date.now();
  while (Date.now() - started < 3 * 60_000) {
    await new Promise((r) => setTimeout(r, results.every((r) => r.state === "pending") && Date.now() - started < 4000 ? 1500 : 3000));
    await Promise.all(
      ids.map(async (id, i) => {
        if (results[i].state !== "pending") return;
        try {
          results[i] = await api<TaskState>(`/paperless/tasks/${encodeURIComponent(id)}`);
        } catch {
          /* try again */
        }
      }),
    );
    if (results.every((r) => r.state !== "pending")) break;
  }
  onDone(results);
}
