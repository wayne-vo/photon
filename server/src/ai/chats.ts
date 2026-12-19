// Assistant chats live on the server: a run goes on when the page is left or the phone locks, the app can
// look in again at any time (the events of the running turn are replayed), and old chats stay in a list.
import crypto from "node:crypto";
import { all, now, one, run } from "../db.js";
import { AiError, type Block, type Msg } from "./claude.js";
import { assistant, type AssistantEvent } from "./features.js";

export type Part = { kind: string; id?: string; [k: string]: unknown };
export type Item =
  | { role: "user"; text: string; at: number }
  | { role: "assistant"; parts: Part[]; at: number; end?: number; error?: { code: string; detail?: string } };

interface ChatRow {
  id: string;
  user_id: string;
  title: string;
  message_id: number | null;
  automation_id?: number | null;
  items: string;
  api: string;
  state: string;
  created_at: number;
  updated_at: number;
}

/** A turn that is running right now. */
interface Run {
  chatId: string;
  userId: string;
  items: Item[];
  events: AssistantEvent[];
  listeners: Set<(e: AssistantEvent) => void>;
  ac: AbortController;
  started: number;
  last: number;
  round: number;
}
const runs = new Map<string, Run>();

// After a restart nothing runs any more: say so in the chats that were busy.
for (const c of all<ChatRow>("SELECT * FROM ai_chats WHERE state = 'running'")) {
  const items = JSON.parse(c.items) as Item[];
  const last = items.at(-1);
  if (last?.role === "assistant") last.error = { code: "ai_interrupted" };
  run("UPDATE ai_chats SET state = 'interrupted', items = ? WHERE id = ?", JSON.stringify(items), c.id);
}

/** Applies one event to the turn being built – the app does the same with the events it receives. */
export function apply(item: Extract<Item, { role: "assistant" }>, e: AssistantEvent) {
  const parts = item.parts;
  switch (e.type) {
    case "text": {
      const last = parts.at(-1);
      if (last?.kind === "text") last.text = String(last.text ?? "") + String(e.text ?? "");
      else parts.push({ kind: "text", text: String(e.text ?? "") });
      break;
    }
    case "step": {
      const p = parts.find((x) => x.kind === "step" && x.id === e.id);
      if (p) Object.assign(p, { state: e.state, result: e.result, ms: e.ms, detail: e.detail || p.detail });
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
      item.error = { code: String(e.code ?? "ai_failed"), detail: e.detail ? String(e.detail) : undefined };
      break;
  }
}

/**
 * Thinking blocks from earlier turns go. Their signature is bound to the exact conversation before them, and that
 * changes once old tool results are shortened (API: "Invalid signature … bound to a different conversation").
 * The API does not need them from finished turns, only inside the turn that is running.
 */
function withoutThinking(msgs: Msg[]): Msg[] {
  return msgs
    .map((m) => (Array.isArray(m.content) ? { ...m, content: m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") } : m))
    .filter((m) => typeof m.content === "string" || m.content.length > 0);
}

/** Keeps the stored conversation small: long tool results of earlier turns are shortened, very old turns dropped. */
function compact(msgs: Msg[]) {
  msgs = withoutThinking(msgs);
  // A conversation must not end with a tool call that has no result (stopped in between).
  while (msgs.length) {
    const last = msgs.at(-1)!;
    if (last.role === "assistant" && Array.isArray(last.content) && last.content.some((b) => b.type === "tool_use")) msgs.pop();
    else break;
  }
  let out = msgs.map((m) =>
    Array.isArray(m.content)
      ? {
          ...m,
          content: m.content.map((b): Block => (b.type === "tool_result" && b.content.length > 1500 ? { ...b, content: `${b.content.slice(0, 1500)}\n… (shortened)` } : b)),
        }
      : m,
  );
  // Keep about the last 80 messages, starting at a plain user message.
  if (out.length > 80) {
    let i = out.length - 80;
    while (i < out.length && !(out[i].role === "user" && typeof out[i].content === "string")) i++;
    out = out.slice(i);
  }
  return out;
}

const view = (c: ChatRow) => {
  const r = runs.get(c.id);
  return { id: c.id, title: c.title, messageId: c.message_id, automationId: c.automation_id ?? null, state: r ? "running" : c.state, created: c.created_at, updated: c.updated_at };
};

export function list(userId: string) {
  return all<ChatRow>("SELECT id, user_id, title, message_id, automation_id, '' AS items, '' AS api, state, created_at, updated_at FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200", userId).map(view);
}

function own(userId: string, id: string) {
  const c = one<ChatRow>("SELECT * FROM ai_chats WHERE id = ? AND user_id = ?", id, userId);
  if (!c) throw new AiError("not_found", 404);
  return c;
}

/** The chat as the app shows it; while it runs, with the turn so far and how many events that covers. */
export function get(userId: string, id: string) {
  const c = own(userId, id);
  const r = runs.get(id);
  return {
    ...view(c),
    items: r ? r.items : (JSON.parse(c.items) as Item[]),
    seq: r ? r.events.length : 0,
    started: r?.started ?? null,
    round: r?.round ?? 0,
  };
}

export function create(userId: string, messageId: number | null, o: { title?: string; automationId?: number } = {}) {
  const id = crypto.randomUUID();
  const t = now();
  run(
    "INSERT INTO ai_chats (id, user_id, message_id, title, automation_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id, userId, messageId, o.title ?? "", o.automationId ?? null, t, t,
  );
  return id;
}

function save(r: Run, state?: string) {
  run(
    `UPDATE ai_chats SET items = ?, updated_at = ?${state ? ", state = ?" : ""} WHERE id = ?`,
    ...([JSON.stringify(r.items), now(), ...(state ? [state] : []), r.chatId] as (string | number)[]),
  );
}

/** Starts Claude on a new message. Returns at once; the work goes on in the background. */
export interface SendOptions {
  box?: string;
  /** Started by an automation: Claude works unattended (and may apply its proposals). */
  automation?: { id: number; name: string; apply: boolean };
  /** Called once the turn has ended, with its final state and the text Claude wrote last. */
  onDone?: (state: string, text: string) => void;
}

export function send(userId: string, id: string, text: string, o: SendOptions = {}) {
  const c = own(userId, id);
  if (runs.has(id)) throw new AiError("ai_busy", 409);
  if ([...runs.values()].filter((r) => r.userId === userId).length >= 3) throw new AiError("ai_busy", 429);
  const items = JSON.parse(c.items) as Item[];
  // Chats stored before the fix above may still hold thinking blocks: clean them when the chat goes on.
  const api = withoutThinking(JSON.parse(c.api) as Msg[]);
  const t = Date.now();
  items.push({ role: "user", text, at: t });
  const turn: Extract<Item, { role: "assistant" }> = { role: "assistant", parts: [], at: t };
  items.push(turn);
  api.push({ role: "user", content: text });
  const title = c.title || text.replace(/\s+/g, " ").trim().slice(0, 70);
  run("UPDATE ai_chats SET title = ?, state = 'running', items = ?, updated_at = ? WHERE id = ?", title, JSON.stringify(items), now(), id);

  const r: Run = { chatId: id, userId, items, events: [], listeners: new Set(), ac: new AbortController(), started: t, last: t, round: 0 };
  runs.set(id, r);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const push = (e: AssistantEvent) => {
    if (e.type === "phase") r.round = Number(e.round) || r.round;
    apply(turn, e);
    r.events.push(e);
    r.last = Date.now();
    for (const l of r.listeners) l(e);
    // Text comes in many small pieces: store at most every two seconds, everything else at once.
    if (e.type === "text") saveTimer ??= setTimeout(() => ((saveTimer = undefined), save(r)), 2000);
    else save(r);
  };

  void (async () => {
    let state = "idle";
    try {
      await assistant(userId, api, { messageId: c.message_id, box: o.box, automation: o.automation }, push, r.ac.signal);
    } catch (e) {
      if (r.ac.signal.aborted) {
        state = "stopped";
        push({ type: "notice", code: "stopped" });
      } else {
        state = "error";
        const err = e instanceof AiError ? e : null;
        if (!err) console.warn("[photon] ai chat:", (e as Error).message);
        push({ type: "error", code: err?.code ?? "ai_failed", detail: err?.message });
      }
    } finally {
      clearTimeout(saveTimer);
      turn.end = Date.now();
      run("UPDATE ai_chats SET api = ? WHERE id = ?", JSON.stringify(compact(api)), id);
      save(r, state);
      runs.delete(id);
      const done: AssistantEvent = { type: "done", state };
      r.events.push(done);
      for (const l of r.listeners) l(done);
      r.listeners.clear();
      const lastText = [...turn.parts].reverse().find((p) => p.kind === "text");
      try {
        o.onDone?.(state, String(lastText?.text ?? ""));
      } catch (e) {
        console.warn("[photon] ai chat done:", (e as Error).message);
      }
    }
  })();
}

/** Whether a chat is working right now. */
export const isRunning = (id: string | null) => !!id && runs.has(id);

/** Events of the running turn from `from` on, then live ones until it ends. Returns false when nothing runs. */
export function subscribe(userId: string, id: string, from: number, fn: (e: AssistantEvent) => void) {
  own(userId, id);
  const r = runs.get(id);
  if (!r) return null;
  for (const e of r.events.slice(from)) fn(e);
  r.listeners.add(fn);
  return {
    stop: () => r.listeners.delete(fn),
    /** For the heartbeat: how long the run has gone and since when nothing happened. */
    status: () => ({ elapsed: Date.now() - r.started, idle: Date.now() - r.last, round: r.round }),
  };
}

export function stop(userId: string, id: string) {
  own(userId, id);
  runs.get(id)?.ac.abort();
}

export function rename(userId: string, id: string, title: string) {
  own(userId, id);
  run("UPDATE ai_chats SET title = ? WHERE id = ?", title, id);
}

export function remove(userId: string, id: string) {
  own(userId, id);
  runs.get(id)?.ac.abort();
  run("DELETE FROM ai_chats WHERE id = ?", id);
}

/** The app reports what became of a proposal (applied, dismissed, unticked documents) so it shows the same later. */
export function patchPart(userId: string, id: string, partId: string, patch: Record<string, unknown>) {
  const c = own(userId, id);
  const r = runs.get(id);
  const items = r ? r.items : (JSON.parse(c.items) as Item[]);
  for (const it of items)
    if (it.role === "assistant")
      for (const p of it.parts)
        if (p.id === partId) {
          for (const k of ["state", "undo", "off", "items", "titles", "results"]) if (k in patch) p[k] = patch[k];
          // Claude hears about it in the next turn.
          const api = JSON.parse(c.api) as Msg[];
          if (!r && (patch.state === "applied" || patch.state === "dismissed")) {
            const note = `[The user ${patch.state === "applied" ? "applied" : "dismissed"} the proposal "${String(p.title ?? "")}".]`;
            api.push({ role: "user", content: note }, { role: "assistant", content: "Noted." });
            run("UPDATE ai_chats SET api = ? WHERE id = ?", JSON.stringify(api), id);
          }
        }
  run("UPDATE ai_chats SET items = ? WHERE id = ?", JSON.stringify(items), id);
}
