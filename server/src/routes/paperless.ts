import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import * as paperless from "../paperless.js";
import * as send from "../mail/send.js";
import * as archive from "../mail/archive.js";

const config = z.object({
  tags: z.array(z.number().int()).max(50).optional(),
  correspondent: z.number().int().nullable().optional(),
  documentType: z.number().int().nullable().optional(),
  mailDate: z.boolean().optional(),
});

/** Paperless-ngx connection (settings), its lists, and documents to attach. Sending mails/attachments is in routes/mail.ts. */
export const paperlessRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/settings", (c) => c.json(paperless.settings(c.get("user").id)))
  .put("/settings", async (c) => {
    const b = z
      .object({ url: z.string().trim().min(3).max(500).optional(), token: z.string().trim().min(8).max(500).optional(), config: config.optional() })
      .parse(await c.req.json());
    return c.json(await paperless.save(c.get("user").id, b));
  })
  .delete("/settings", (c) => {
    paperless.remove(c.get("user").id);
    return c.json({ ok: true });
  })
  /** Test before saving (address + token from the form), or the stored connection. */
  .post("/test", async (c) => {
    const b = z.object({ url: z.string().trim().max(500).optional(), token: z.string().trim().max(500).optional() }).parse(await c.req.json().catch(() => ({})));
    const s = paperless.settings(c.get("user").id);
    if (b.url && b.token) return c.json(await paperless.test(b.url, b.token));
    if (!s.configured) return c.json({ error: "paperless_missing" }, 400);
    return c.json(await paperless.testStored(c.get("user").id));
  })
  .get("/meta", async (c) => c.json(await paperless.lists(c.get("user").id, c.req.query("fresh") === "1")))
  .get("/documents", async (c) => c.json(await paperless.search(c.get("user").id, c.req.query("q") || "")))
  .get("/tasks/:id", async (c) => {
    const user = c.get("user");
    const id = c.req.param("id");
    const t = await paperless.task(user.id, id);
    if (t.state === "done") archive.markDone(user.id, id, t.documentId);
    // Refused (mostly: Paperless already has it) – not filed by us, may be tried again.
    if (t.state === "failed" && !/duplicate/i.test(t.message)) archive.markFailed(user.id, id);
    return c.json(t);
  })
  /** An archived document becomes an attachment of the mail being written. */
  .post("/attach", async (c) => {
    const user = c.get("user");
    const { id } = z.object({ id: z.number().int().positive() }).parse(await c.req.json());
    const d = await paperless.download(user.id, id);
    return c.json(await send.upload(user.id, d.body as ReadableStream<Uint8Array>, d.name, d.type));
  });
