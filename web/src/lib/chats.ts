// Assistant chats: they run on the server. This store follows a running chat (and keeps following it when the
// page is left), so the app can show live progress anywhere and say when Claude is done.
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, queryClient } from "@/lib/api";
import { aiStream, type StreamEvent } from "@/lib/ai";

export type Part = { kind: string; id?: string; [k: string]: unknown };
export type Item =
  | { role: "user"; text: string; at: number }
  | { role: "assistant"; parts: Part[]; at: number; end?: number; error?: { code: string; detail?: string } };

export interface ChatSummary {
  id: string;
  title: string;
  messageId: number | null;
  automationId?: number | null;
  state: "idle" | "running" | "error" | "stopped" | "interrupted";
  created: number;
  updated: number;
}
export interface ChatView extends ChatSummary {
  items: Item[];
  seq: number;
  started: number | null;
  round: number;
}
export interface Live {
  chat: ChatView;
  /** From the heartbeat: how long the turn runs, since when nothing happened (server side), which round. */
  elapsed: number;
  idle: number;
  round: number;
  /** Local time of the last event or heartbeat – no heartbeat for a while = connection trouble. */
  beat: number;
  reconnecting: boolean;
}

const live = new Map<string, Live>();
const following = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
let viewing: string | null = null;

/** The chat the Claude page shows (so "done" is only announced for chats looked at elsewhere). */
export function setViewing(id: string | null) {
  viewing = id;
}

/** Same as the server's apply(): builds the running turn from its events. */
function applyEvent(items: Item[], e: StreamEvent): Item[] {
  const last = items.at(-1);
  if (!last || last.role !== "assistant") return items;
  const parts = [...last.parts];
  const turn = { ...last, parts };
  switch (e.type) {
    case "text": {
      const p = parts.at(-1);
      if (p?.kind === "text") parts[parts.length - 1] = { ...p, text: String(p.text ?? "") + String(e.text ?? "") };
      else parts.push({ kind: "text", text: String(e.text ?? "") });
      break;
    }
    case "step": {
      const i = parts.findIndex((x) => x.kind === "step" && x.id === e.id);
      if (i >= 0) parts[i] = { ...parts[i], state: e.state, result: e.result, ms: e.ms, detail: e.detail || parts[i].detail };
      else parts.push({ kind: "step", id: String(e.id), step: e.step, state: e.state, detail: e.detail ?? "", result: e.result ?? "", at: Date.now() });
      break;
    }
    case "notice":
      parts.push({ kind: "notice", code: e.code });
      break;
    case "mails":
      parts.push({ kind: "mails", title: e.title ?? "", mails: e.mails });
      break;
    case "proposal":
      parts.push({ kind: "proposal", id: String(e.id), title: e.title ?? "", actions: e.actions, total: e.total, mails: e.mails, state: e.state ?? "open", auto: e.auto, failed: e.failed });
      break;
    case "paperless":
      parts.push({ kind: "paperless", id: String(e.id), title: e.title ?? "", items: e.items, state: e.state ?? "open", results: e.results, auto: e.auto });
      break;
    case "draft":
      parts.push({ kind: "draft", id: String(e.id ?? ""), to: e.to, cc: e.cc, subject: e.subject, body: e.body, replyToId: e.replyToId });
      break;
    case "error":
      turn.error = { code: String(e.code ?? "ai_failed"), detail: e.detail ? String(e.detail) : undefined };
      break;
    default:
      return items;
  }
  return [...items.slice(0, -1), turn];
}

function put(id: string, patch: Partial<Live> & { chat?: ChatView }) {
  const cur = live.get(id);
  if (!cur && !patch.chat) return;
  live.set(id, { elapsed: 0, idle: 0, round: 0, beat: Date.now(), reconnecting: false, ...cur, ...patch } as Live);
  changed();
}

/** Follows the running turn: replays from `seq`, then live. Reconnects by itself until the turn ends. */
async function follow(id: string) {
  if (following.has(id)) return;
  following.add(id);
  try {
    for (let attempt = 0; ; attempt++) {
      const cur = live.get(id);
      if (!cur || cur.chat.state !== "running") return;
      let ended = false;
      try {
        await aiStream(`/ai/chats/${id}/events?from=${cur.chat.seq}`, undefined, (e) => {
          const c = live.get(id)!;
          if (e.type === "ping") return put(id, { elapsed: Number(e.elapsed) || 0, idle: Number(e.idle) || 0, round: Number(e.round) || c.round, beat: Date.now(), reconnecting: false });
          if (e.type === "done") {
            ended = true;
            return;
          }
          attempt = 0;
          put(id, {
            chat: { ...c.chat, seq: c.chat.seq + 1, items: applyEvent(c.chat.items, e), round: e.type === "phase" ? Number(e.round) : c.chat.round },
            idle: 0,
            beat: Date.now(),
            reconnecting: false,
          });
        });
      } catch {
        /* the connection broke – reconnect below */
      }
      if (ended) break;
      // Stream ended without "done" (proxy, network, phone asleep): ask the server where things stand.
      put(id, { reconnecting: true });
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 10_000)));
      try {
        const fresh = await api<ChatView>(`/ai/chats/${id}`);
        put(id, { chat: fresh, reconnecting: false, beat: Date.now() });
      } catch {
        /* offline – try again */
      }
    }
    // Done: take the stored state (it has the end time and everything), and say so when looked at elsewhere.
    const fresh = await api<ChatView>(`/ai/chats/${id}`).catch(() => null);
    if (fresh) put(id, { chat: fresh, reconnecting: false });
    void queryClient.invalidateQueries({ queryKey: ["ai", "chats"] });
    if (viewing !== id && fresh) window.dispatchEvent(new CustomEvent("photon:chat-done", { detail: { id, title: fresh.title, state: fresh.state } }));
  } finally {
    following.delete(id);
  }
}

/** Loads a chat (if not known yet) and follows it while it runs. */
export async function openChat(id: string) {
  if (!live.has(id) || live.get(id)!.chat.state !== "running") {
    const c = await api<ChatView>(`/ai/chats/${id}`);
    if (!following.has(id)) put(id, { chat: c });
  }
  void follow(id);
}

/** Picks up again after the phone slept or the network came back. */
function resume() {
  for (const [id, l] of live) if (l.chat.state === "running" && !following.has(id)) void follow(id);
}
if (typeof window !== "undefined") {
  window.addEventListener("online", resume);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && resume());
}

export function useLiveChat(id: string | null) {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => (id ? live.get(id) : undefined),
  );
}

export function useChats() {
  return useQuery({
    queryKey: ["ai", "chats"],
    queryFn: () => api<ChatSummary[]>("/ai/chats"),
    refetchInterval: (q) => (q.state.data?.some((c) => c.state === "running") ? 4000 : false),
  });
}
const refreshList = () => void queryClient.invalidateQueries({ queryKey: ["ai", "chats"] });

export async function startChat(text: string, messageId: number | null, box?: string) {
  const c = await api<ChatView>("/ai/chats", { body: { text, messageId, box } });
  put(c.id, { chat: c, beat: Date.now() });
  refreshList();
  void follow(c.id);
  return c.id;
}

export async function sendMessage(id: string, text: string, box?: string) {
  const c = await api<ChatView>(`/ai/chats/${id}/messages`, { body: { text, box } });
  put(id, { chat: c, beat: Date.now(), idle: 0, elapsed: 0 });
  refreshList();
  void follow(id);
}

export async function stopChat(id: string) {
  await api(`/ai/chats/${id}/stop`, { body: {} });
}

export async function renameChat(id: string, title: string) {
  await api(`/ai/chats/${id}`, { method: "PATCH", body: { title } });
  const c = live.get(id);
  if (c) put(id, { chat: { ...c.chat, title } });
  refreshList();
}

export async function deleteChat(id: string) {
  await api(`/ai/chats/${id}`, { method: "DELETE" });
  live.delete(id);
  changed();
  refreshList();
}

/** Stores what became of a proposal; shown at once, saved in the background. */
export function patchPart(id: string, partId: string, patch: Record<string, unknown>, persist = true) {
  const c = live.get(id);
  if (c) {
    const items = c.chat.items.map((it) => (it.role === "assistant" ? { ...it, parts: it.parts.map((p) => (p.id === partId ? { ...p, ...patch } : p)) } : it));
    put(id, { chat: { ...c.chat, items } });
  }
  if (persist) void api(`/ai/chats/${id}/parts/${encodeURIComponent(partId)}`, { method: "PATCH", body: patch }).catch(() => undefined);
}
