import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { AiError, keyHint, models, ready, saveSettings, settings, usage, type AiConfig } from "../ai/claude.js";
import { analyze, assistant, ping, triage, write, type AssistantEvent } from "../ai/features.js";
import { row } from "../ai/context.js";

const configSchema = z
  .object({
    fast: z.string().trim().min(3).max(100),
    smart: z.string().trim().min(3).max(100),
    about: z.string().max(4000),
    tone: z.enum(["auto", "du", "sie"]),
    language: z.enum(["auto", "de", "en"]),
    autoSummary: z.enum(["off", "long", "always"]),
    replyIdeas: z.boolean(),
    enabled: z.boolean(),
  })
  .partial();

function publicSettings(userId: string) {
  const s = settings(userId);
  return { configured: !!s.key, own: s.own, shared: s.shared, keyHint: s.own ? keyHint(s.key) : "", config: s.config };
}

/** Server-sent events for a streaming answer; errors become an "error" event with the code. */
function sse(c: Parameters<typeof streamSSE>[0], run: (emit: (e: AssistantEvent) => void, signal: AbortSignal) => Promise<void>) {
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (s) => {
    const ac = new AbortController();
    s.onAbort(() => ac.abort());
    // Writes stay in order and are all flushed before the stream closes.
    let chain = Promise.resolve();
    const emit = (e: AssistantEvent) => {
      chain = chain.then(() => s.writeSSE({ data: JSON.stringify(e) })).catch(() => undefined);
    };
    try {
      await run(emit, ac.signal);
      emit({ type: "done" });
    } catch (e) {
      if (ac.signal.aborted) return;
      const err = e instanceof AiError ? e : null;
      if (!err) console.warn("[photon] ai:", (e as Error).message);
      emit({ type: "error", code: err?.code ?? "ai_failed", detail: err?.message });
    }
    await chain;
  });
}

export const aiRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/settings", (c) => c.json(publicSettings(c.get("user").id)))
  .patch("/settings", async (c) => {
    const user = c.get("user");
    const b = z.object({ config: configSchema.optional(), key: z.string().trim().max(300).nullable().optional() }).parse(await c.req.json());
    if (b.key) {
      if (!/^sk-ant-/.test(b.key)) throw new AiError("ai_bad_key", 400);
      await models(b.key); // proves the key works before it is stored
    }
    saveSettings(user.id, (b.config ?? {}) as Partial<AiConfig>, b.key === undefined ? undefined : b.key || null);
    return c.json(publicSettings(user.id));
  })
  .get("/models", async (c) => {
    const s = settings(c.get("user").id);
    if (!s.key) throw new AiError("ai_no_key", 409);
    return c.json(await models(s.key));
  })
  .post("/test", async (c) => {
    const user = c.get("user");
    const { tier } = z.object({ tier: z.enum(["fast", "smart"]).default("fast") }).parse(await c.req.json().catch(() => ({})));
    return c.json({ ok: true, answer: await ping(user.id, tier) });
  })
  .get("/usage", (c) => c.json(usage(c.get("user").id, Number(c.req.query("days")) || 30)))

  .post("/analyze", async (c) => {
    const user = c.get("user");
    const b = z.object({ id: z.number().int(), force: z.boolean().default(false) }).parse(await c.req.json());
    ready(user.id);
    return c.json(await analyze(user.id, b.id, b.force));
  })
  .post("/triage", async (c) => {
    const user = c.get("user");
    const b = z.object({ ids: z.array(z.number().int()).min(1).max(200), hint: z.string().max(500).default("") }).parse(await c.req.json());
    ready(user.id);
    return c.json(await triage(user.id, b.ids, b.hint));
  })
  .post("/write", async (c) => {
    const user = c.get("user");
    const b = z
      .object({
        op: z.enum(["draft", "improve", "shorter", "longer", "friendlier", "formal", "fix", "translate"]),
        messageId: z.number().int().nullable().optional(),
        instruction: z.string().max(2000).optional(),
        text: z.string().max(30000).optional(),
        to: z.array(z.string().max(320)).max(50).optional(),
        subject: z.string().max(500).optional(),
        language: z.string().max(40).optional(),
        wantSubject: z.boolean().optional(),
        signature: z.string().max(4000).optional(),
      })
      .parse(await c.req.json());
    ready(user.id);
    if (b.messageId && !row(user.id, b.messageId)) b.messageId = null;
    return sse(c, async (emit, signal) => {
      await write(user.id, b, (t) => emit({ type: "text", text: t }), signal);
    });
  })
  .post("/chat", async (c) => {
    const user = c.get("user");
    const b = z
      .object({
        messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20000) })).min(1).max(40),
        messageId: z.number().int().nullable().optional(),
        box: z.string().max(60).optional(),
      })
      .parse(await c.req.json());
    ready(user.id);
    return sse(c, async (emit, signal) => {
      await assistant(user.id, b.messages, { messageId: b.messageId, box: b.box }, emit, signal);
    });
  });
