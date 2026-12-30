import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "./api";

export interface AiConfig {
  fast: string;
  smart: string;
  about: string;
  tone: "auto" | "du" | "sie";
  language: "auto" | "de" | "en";
  autoSummary: "off" | "long" | "always";
  replyIdeas: boolean;
  enabled: boolean;
}
export interface AiSettings {
  configured: boolean;
  own: boolean;
  shared: boolean;
  keyHint: string;
  config: AiConfig;
}
export interface Analysis {
  summary: string;
  points: string[];
  todos: { text: string; due?: string }[];
  replies: { label: string; instruction: string }[];
  priority: "high" | "normal" | "low";
  needsReply: boolean;
  cached: boolean;
}
export type TriageAction = "keep" | "archive" | "delete" | "seen" | "flag" | "move" | "spam";
export interface Proposal {
  id: number;
  action: TriageAction;
  folderId?: number;
  reason: string;
}
export type WriteOp = "draft" | "improve" | "shorter" | "longer" | "friendlier" | "formal" | "fix" | "translate";

export function useAiSettings() {
  return useQuery({ queryKey: ["ai", "settings"], queryFn: () => api<AiSettings>("/ai/settings"), staleTime: 5 * 60_000 });
}

/** Claude is set up and switched on. */
export function useAiReady() {
  const s = useAiSettings();
  return { ready: !!s.data?.configured && !!s.data?.config.enabled, settings: s.data };
}

export interface StreamEvent {
  type: "text" | "status" | "step" | "phase" | "notice" | "ping" | "mails" | "proposal" | "paperless" | "draft" | "translated" | "done" | "error";
  [k: string]: unknown;
}

/** POST with a server-sent-event answer. Rejects with ApiError for HTTP errors and "error" events. */
export async function aiStream(path: string, body: unknown, onEvent: (e: StreamEvent) => void, signal?: AbortSignal) {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-photon": "1", accept: "text/event-stream", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    signal,
  });
  if (!res.ok) {
    const d = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
    throw new ApiError(res.status, d.error ?? `http_${res.status}`, d.detail);
  }
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let failed: ApiError | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
      const data = chunk
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      let e: StreamEvent;
      try {
        e = JSON.parse(data);
      } catch {
        continue;
      }
      if (e.type === "error") failed = new ApiError(502, String(e.code ?? "ai_failed"), e.detail as string | undefined);
      else onEvent(e);
    }
  }
  if (failed) throw failed;
}

/** Streams a draft or a rewrite; onText gets the whole text so far. */
export async function aiWrite(
  body: { op: WriteOp; messageId?: number | null; instruction?: string; text?: string; to?: string[]; subject?: string; language?: string; wantSubject?: boolean; signature?: string },
  onText: (all: string) => void,
  signal?: AbortSignal,
) {
  let all = "";
  await aiStream("/ai/write", body, (e) => {
    if (e.type === "text") {
      all += String(e.text ?? "");
      onText(all);
    }
  }, signal);
  return all;
}

/** "Subject: …" on the first line (asked for with wantSubject) split from the body. */
export function splitSubject(text: string) {
  const m = /^\s*(?:Subject|Betreff)\s*:\s*(.*)\r?\n/i.exec(text);
  if (!m) return { subject: null as string | null, body: text.replace(/^\s*(?:Subject|Betreff)\s*:[^\n]*$/i, "") };
  return { subject: m[1].trim(), body: text.slice(m[0].length).replace(/^\s*\n/, "") };
}

/** Plain text from Claude → simple HTML paragraphs for the editor. */
export function textToParagraphs(text: string) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .trim()
    .split(/\n/)
    .map((l) => (l.trim() ? `<div>${esc(l)}</div>` : "<div><br></div>"))
    .join("");
}
