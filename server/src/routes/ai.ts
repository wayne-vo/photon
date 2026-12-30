import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { AiError, keyHint, models, ready, saveSettings, settings, usage, type AiConfig } from "../ai/claude.js";
import { analyze, ping, triage, write, type AssistantEvent } from "../ai/features.js";
import { LANGUAGES, translate } from "../ai/translate.js";
import * as chats from "../ai/chats.js";
import * as automations from "../ai/automations.js";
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
  .post("/translate", async (c) => {
    const user = c.get("user");
    const b = z
      .object({ to: z.enum(LANGUAGES), texts: z.array(z.string().min(1).max(125_000)).min(1).max(5000) })
      .refine((x) => x.texts.reduce((n, t) => n + t.length, 0) <= 130_000)
      .parse(await c.req.json());
    ready(user.id);
    return sse(c, (emit, signal) => translate(user.id, b.texts, b.to, (items, progress) => emit({ type: "translated", items, progress }), signal));
  })
  // ---- automations (ai/automations.ts) ----
  .get("/automations", (c) => c.json(automations.list(c.get("user").id)))
  .post("/automations", async (c) => c.json(automations.create(c.get("user").id, automations.inputSchema.parse(await c.req.json())), 201))
  .patch("/automations/:id", async (c) => c.json(automations.update(c.get("user").id, Number(c.req.param("id")), automations.patchSchema.parse(await c.req.json()))))
  .delete("/automations/:id", (c) => {
    automations.remove(c.get("user").id, Number(c.req.param("id")));
    return c.json({ ok: true });
  })
  .post("/automations/:id/run", (c) => c.json({ chatId: automations.start(c.get("user").id, Number(c.req.param("id"))) }))

  // ---- assistant chats (run on the server, see ai/chats.ts) ----
  .get("/chats", (c) => c.json(chats.list(c.get("user").id)))
  .post("/chats", async (c) => {
    const user = c.get("user");
    const b = z.object({ text: z.string().trim().min(1).max(20000), messageId: z.number().int().nullable().optional(), box: z.string().max(60).optional() }).parse(await c.req.json());
    ready(user.id);
    const id = chats.create(user.id, b.messageId && row(user.id, b.messageId) ? b.messageId : null);
    chats.send(user.id, id, b.text, { box: b.box });
    return c.json(chats.get(user.id, id), 201);
  })
  .get("/chats/:id", (c) => c.json(chats.get(c.get("user").id, c.req.param("id"))))
  .post("/chats/:id/messages", async (c) => {
    const user = c.get("user");
    const b = z.object({ text: z.string().trim().min(1).max(20000), box: z.string().max(60).optional() }).parse(await c.req.json());
    ready(user.id);
    chats.send(user.id, c.req.param("id"), b.text, { box: b.box });
    return c.json(chats.get(user.id, c.req.param("id")));
  })
  .get("/chats/:id/events", (c) => {
    const user = c.get("user");
    const id = c.req.param("id");
    const from = Math.max(0, Number(c.req.query("from")) || 0);
    chats.get(user.id, id); // 404 for foreign chats
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (s) => {
      let chain = Promise.resolve();
      const write = (e: AssistantEvent) => {
        chain = chain.then(() => s.writeSSE({ data: JSON.stringify(e) })).catch(() => undefined);
      };
      let finish!: () => void;
      const ended = new Promise<void>((r) => (finish = r));
      const sub = chats.subscribe(user.id, id, from, (e) => {
        write(e);
        if (e.type === "done") finish();
      });
      if (!sub) {
        write({ type: "done", state: "idle" });
        await chain;
        return;
      }
      // Heartbeat: the app sees the run is alive, how long it goes and since when nothing happened.
      const beat = setInterval(() => write({ type: "ping", ...sub.status() }), 5000);
      write({ type: "ping", ...sub.status() });
      s.onAbort(() => finish());
      await ended;
      clearInterval(beat);
      sub.stop();
      await chain;
    });
  })
  .post("/chats/:id/stop", (c) => {
    chats.stop(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true });
  })
  .patch("/chats/:id", async (c) => {
    const { title } = z.object({ title: z.string().trim().min(1).max(120) }).parse(await c.req.json());
    chats.rename(c.get("user").id, c.req.param("id"), title);
    return c.json({ ok: true });
  })
  .patch("/chats/:id/parts/:part", async (c) => {
    const b = z
      .object({ state: z.enum(["open", "applied", "dismissed"]).optional(), undo: z.array(z.string().max(200)).max(200).optional(), off: z.array(z.number().int()).max(500).optional(), items: z.array(z.record(z.string(), z.unknown())).max(120).optional(), titles: z.record(z.string(), z.string().max(200)).optional(), results: z.record(z.string(), z.string().max(20)).optional() })
      .parse(await c.req.json());
    chats.patchPart(c.get("user").id, c.req.param("id"), c.req.param("part"), b);
    return c.json({ ok: true });
  })
  .delete("/chats/:id", (c) => {
    chats.remove(c.get("user").id, c.req.param("id"));
    return c.json({ ok: true });
  });
