// Claude through the Anthropic Messages API: per-user key and models, token usage, structured answers
// (a forced tool call), streaming text and a small tool loop for the assistant.
import crypto from "node:crypto";
import { env } from "../config.js";
import { decrypt, encrypt } from "../crypto.js";
import { all, now, one, run } from "../db.js";

const BASE = (env("ANTHROPIC_URL") || "https://api.anthropic.com").replace(/\/+$/, "");
/** Optional key for the whole instance: users without an own key use it. */
const SHARED_KEY = (env("ANTHROPIC_KEY") || "").trim();
const VERSION = "2023-06-01";

export type Tier = "fast" | "smart";
export interface AiConfig {
  /** Model for sorting, summaries, reply ideas, rules. */
  fast: string;
  /** Model for writing and the assistant. */
  smart: string;
  /** Free text: who I am, how I write, what matters to me. */
  about: string;
  /** Form of address in German drafts. */
  tone: "auto" | "du" | "sie";
  /** Language of summaries and the assistant. Drafts follow the mail they answer. */
  language: "auto" | "de" | "en";
  /** Summary card when a mail is opened. */
  autoSummary: "off" | "long" | "always";
  /** Reply ideas under the summary. */
  replyIdeas: boolean;
  /** Claude off without removing the key. */
  enabled: boolean;
}
export const DEFAULTS: AiConfig = {
  fast: "claude-haiku-5-5",
  smart: "claude-sonnet-5-5",
  about: "",
  tone: "auto",
  language: "auto",
  autoSummary: "long",
  replyIdeas: true,
  enabled: true,
};

export class AiError extends Error {
  constructor(
    public code: string,
    public status: 400 | 401 | 402 | 404 | 409 | 429 | 502 | 503 = 400,
    detail?: string,
  ) {
    super(detail || code);
  }
}

interface SettingsRow {
  secret_enc: string;
  config: string;
}

export function settings(userId: string) {
  const row = one<SettingsRow>("SELECT secret_enc, config FROM ai_settings WHERE user_id = ?", userId);
  let config = DEFAULTS;
  try {
    config = { ...DEFAULTS, ...(JSON.parse(row?.config || "{}") as Partial<AiConfig>) };
  } catch {
    /* defaults */
  }
  let own = "";
  try {
    own = row?.secret_enc ? decrypt<string>(row.secret_enc) : "";
  } catch {
    own = "";
  }
  return { config, key: own || SHARED_KEY, own: !!own, shared: !own && !!SHARED_KEY };
}

export function keyHint(key: string) {
  return key ? `${key.slice(0, 10)}…${key.slice(-4)}` : "";
}

export function saveSettings(userId: string, patch: Partial<AiConfig>, key?: string | null) {
  const cur = settings(userId);
  const config = { ...cur.config, ...patch };
  const row = one<SettingsRow>("SELECT secret_enc FROM ai_settings WHERE user_id = ?", userId);
  const secret = key === undefined ? (row?.secret_enc ?? "") : key ? encrypt(key) : "";
  run(
    `INSERT INTO ai_settings (user_id, secret_enc, config, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET secret_enc = excluded.secret_enc, config = excluded.config, updated_at = excluded.updated_at`,
    userId, secret, JSON.stringify(config), now(),
  );
  // A new key or new models: cached answers stay valid, the model list does not.
  if (key !== undefined) modelCache.clear();
  return settings(userId);
}

/** Key and config, or an error the app shows as "set up Claude first". */
export function ready(userId: string) {
  const s = settings(userId);
  if (!s.key) throw new AiError("ai_no_key", 409);
  if (!s.config.enabled) throw new AiError("ai_disabled", 409);
  return s;
}

// ---- usage -----------------------------------------------------------------------------------------

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

function record(userId: string, model: string, feature: string, u: Usage) {
  const day = new Date().toISOString().slice(0, 10);
  const input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  run(
    `INSERT INTO ai_usage (user_id, day, model, feature, input, output, calls) VALUES (?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT(user_id, day, model, feature) DO UPDATE SET input = input + excluded.input, output = output + excluded.output, calls = calls + 1`,
    userId, day, model, feature, input, u.output_tokens ?? 0,
  );
}

export function usage(userId: string, days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  return all<{ model: string; feature: string; input: number; output: number; calls: number }>(
    "SELECT model, feature, sum(input) AS input, sum(output) AS output, sum(calls) AS calls FROM ai_usage WHERE user_id = ? AND day >= ? GROUP BY model, feature ORDER BY sum(output) DESC",
    userId, since,
  );
}

// ---- cache ------------------------------------------------------------------------------------------

export function cached<T>(userId: string, key: string, maxAgeMs = 30 * 864e5): T | null {
  const r = one<{ value: string; created_at: number }>("SELECT value, created_at FROM ai_cache WHERE user_id = ? AND key = ?", userId, key);
  if (!r || r.created_at < Date.now() - maxAgeMs) return null;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return null;
  }
}
export function store(userId: string, key: string, value: unknown) {
  run("INSERT OR REPLACE INTO ai_cache (user_id, key, value, created_at) VALUES (?, ?, ?, ?)", userId, key, JSON.stringify(value), now());
}
export function pruneCache() {
  run("DELETE FROM ai_cache WHERE created_at < ?", Date.now() - 45 * 864e5);
}

// ---- HTTP ---------------------------------------------------------------------------------------------

async function apiError(r: Response): Promise<AiError> {
  let msg = "";
  let type = "";
  try {
    const d = (await r.json()) as { error?: { type?: string; message?: string } };
    msg = d.error?.message ?? "";
    type = d.error?.type ?? "";
  } catch {
    /* no body */
  }
  if (r.status === 401 || type === "authentication_error") return new AiError("ai_bad_key", 401, msg);
  if (r.status === 403 || type === "permission_error") return new AiError("ai_forbidden", 402, msg);
  if (/credit balance|billing/i.test(msg)) return new AiError("ai_credit", 402, msg);
  if (r.status === 404 || type === "not_found_error") return new AiError("ai_model", 404, msg);
  if (r.status === 429) return new AiError("ai_rate", 429, msg);
  if (r.status === 529 || r.status >= 500) return new AiError("ai_overloaded", 503, msg);
  return new AiError("ai_failed", 502, `HTTP ${r.status} ${msg}`.trim());
}

async function call(key: string, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; timeout?: number } = {}) {
  const limit = AbortSignal.timeout(init.timeout ?? 180_000);
  let r: Response;
  try {
    r = await fetch(`${BASE}${path}`, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      headers: { "x-api-key": key, "anthropic-version": VERSION, "content-type": "application/json" },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError" && init.signal?.aborted) throw e;
    throw new AiError("ai_unreachable", 502, (e as Error).message);
  }
  if (!r.ok) throw await apiError(r);
  return r;
}

const modelCache = new Map<string, { at: number; models: { id: string; name: string }[] }>();

/** The models this key may use (newest first), cached for an hour. */
export async function models(key: string) {
  const k = crypto.createHash("sha256").update(key).digest("hex");
  const c = modelCache.get(k);
  if (c && c.at > Date.now() - 3600_000) return c.models;
  const r = await call(key, "/v1/models?limit=100");
  const d = (await r.json()) as { data: { id: string; display_name?: string; created_at?: string }[] };
  const list = d.data.map((m) => ({ id: m.id, name: m.display_name || m.id }));
  modelCache.set(k, { at: Date.now(), models: list });
  return list;
}

// ---- messages ----------------------------------------------------------------------------------------

/** How long a streamed answer may stay silent before it counts as broken. */
const IDLE_MS = 90_000;

export type Block =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export interface Msg {
  role: "user" | "assistant";
  content: string | Block[];
}
export interface Tool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}
interface Request {
  tier: Tier;
  feature: string;
  system: string;
  messages: Msg[];
  maxTokens?: number;
  tools?: Tool[];
  toolChoice?: { type: "auto" | "any" | "tool"; name?: string };
  signal?: AbortSignal;
}

function body(model: string, r: Request, stream: boolean) {
  return {
    model,
    max_tokens: r.maxTokens ?? 1500,
    // The fixed part of the system prompt is cached across calls.
    system: [{ type: "text", text: r.system, cache_control: { type: "ephemeral" } }],
    messages: r.messages,
    ...(r.tools?.length ? { tools: r.tools, tool_choice: r.toolChoice ?? { type: "auto" } } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

/** One complete answer. */
export async function complete(userId: string, r: Request) {
  const s = ready(userId);
  const model = s.config[r.tier];
  const res = await call(s.key, "/v1/messages", { body: body(model, r, false), signal: r.signal });
  const d = (await res.json()) as { content: Block[]; stop_reason: string; usage: Usage };
  record(userId, model, r.feature, d.usage ?? {});
  return d;
}

/** A structured answer: Claude must call the one tool, its input is the result. */
export async function structured<T>(userId: string, r: Omit<Request, "tools" | "toolChoice"> & { schema: Record<string, unknown>; name?: string }) {
  const name = r.name ?? "answer";
  const d = await complete(userId, {
    ...r,
    tools: [{ name, description: "Return the result.", input_schema: r.schema }],
    toolChoice: { type: "tool", name },
  });
  const use = d.content.find((b) => b.type === "tool_use") as { input: T } | undefined;
  if (!use) throw new AiError("ai_failed", 502, "no structured answer");
  return use.input;
}

/**
 * Streams one answer: text arrives through onText, the assembled message (text and tool calls) is returned.
 */
export async function stream(userId: string, r: Request, onText: (t: string) => void) {
  const s = ready(userId);
  const model = s.config[r.tier];
  // A stream may run for minutes, but it must never go quiet: without data for IDLE_MS it counts as broken.
  const idle = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), IDLE_MS);
  };
  watch();
  const signal = r.signal ? AbortSignal.any([r.signal, idle.signal]) : idle.signal;
  let res: Response;
  try {
    res = await call(s.key, "/v1/messages", { body: body(model, r, true), signal, timeout: 15 * 60_000 });
  } catch (e) {
    clearTimeout(timer);
    if (idle.signal.aborted && !r.signal?.aborted) throw new AiError("ai_unreachable", 502, `no answer for ${IDLE_MS / 1000} s`);
    throw e;
  }
  const blocks: (Block & { json?: string })[] = [];
  const usage: Usage = {};
  let stop = "";
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const handle = (data: string) => {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(data);
    } catch {
      return;
    }
    switch (e.type) {
      case "message_start":
        Object.assign(usage, (e.message as { usage?: Usage }).usage ?? {});
        break;
      case "content_block_start": {
        const b = e.content_block as Block;
        // Thinking blocks must go back to the API exactly as they came (text and signature), so they are assembled too.
        blocks[e.index as number] =
          b.type === "tool_use" ? { ...b, input: {}, json: "" } : b.type === "text" ? { type: "text", text: "" } : b.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : b;
        break;
      }
      case "content_block_delta": {
        const d = e.delta as { type: string; text?: string; partial_json?: string; thinking?: string; signature?: string };
        const b = blocks[e.index as number];
        if (!b) break;
        if (d.type === "text_delta" && b.type === "text") {
          b.text += d.text ?? "";
          onText(d.text ?? "");
        } else if (d.type === "input_json_delta" && b.type === "tool_use") b.json = (b.json ?? "") + (d.partial_json ?? "");
        else if (d.type === "thinking_delta" && b.type === "thinking") b.thinking += d.thinking ?? "";
        else if (d.type === "signature_delta" && b.type === "thinking") b.signature += d.signature ?? "";
        break;
      }
      case "content_block_stop": {
        const b = blocks[e.index as number];
        if (b?.type === "tool_use") {
          try {
            b.input = b.json ? JSON.parse(b.json) : {};
          } catch {
            b.input = {};
          }
          delete b.json;
        }
        break;
      }
      case "message_delta":
        stop = (e.delta as { stop_reason?: string }).stop_reason ?? stop;
        Object.assign(usage, (e.usage as Usage) ?? {});
        break;
      case "error":
        throw new AiError("ai_overloaded", 503, JSON.stringify(e.error));
    }
  };
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        watch();
        chunk = await reader.read();
      } catch (err) {
        if (r.signal?.aborted) throw err;
        if (idle.signal.aborted) throw new AiError("ai_unreachable", 502, `stream went quiet for ${IDLE_MS / 1000} s`);
        throw new AiError("ai_unreachable", 502, `stream broke off: ${(err as Error).message}`);
      }
      const { done, value } = chunk;
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = chunk
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) handle(data);
      }
    }
  } finally {
    clearTimeout(timer);
    record(userId, model, r.feature, usage);
  }
  return { content: blocks.filter(Boolean) as Block[], stop_reason: stop };
}
