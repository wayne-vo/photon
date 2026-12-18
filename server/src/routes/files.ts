import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import * as files from "../dav/files.js";
import * as send from "../mail/send.js";
import fs from "node:fs";

/** Nextcloud files: pick a file to attach, share a link, park big attachments as links. */
export const filesRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/sources", (c) => c.json(files.sources(c.get("user").id)))
  /** Settings → "Test": can the files of this source be reached? */
  .post("/:sid/test", async (c) => c.json(await files.check(c.get("user").id, Number(c.req.param("sid")))))
  .get("/:sid/list", async (c) => c.json(await files.list(c.get("user").id, Number(c.req.param("sid")), c.req.query("path") || "")))
  /** A cloud file becomes an attachment (like an upload from the device). */
  .post("/:sid/attach", async (c) => {
    const user = c.get("user");
    const { path } = z.object({ path: z.string().min(1).max(2000) }).parse(await c.req.json());
    const d = await files.download(user.id, Number(c.req.param("sid")), path);
    return c.json(await send.upload(user.id, d.body as ReadableStream<Uint8Array>, d.name, d.type));
  })
  .post("/:sid/share", async (c) => {
    const b = z.object({ path: z.string().min(1).max(2000), days: z.number().int().min(1).max(365).optional() }).parse(await c.req.json());
    const path = b.path;
    return c.json({ url: await files.share(c.get("user").id, Number(c.req.param("sid")), path, b.days), name: path.split("/").pop() });
  })
  /** An attachment already uploaded for a mail goes to Nextcloud and comes back as a link (for big files). */
  .post("/:sid/share-upload", async (c) => {
    const user = c.get("user");
    const b = z.object({ upload: z.string().min(16).max(64), folder: z.string().max(500).default("Photon/Anhänge"), days: z.number().int().min(1).max(365).optional() }).parse(await c.req.json());
    const u = send.uploaded(user.id, b.upload);
    const sid = Number(c.req.param("sid"));
    const path = await files.put(user.id, sid, b.folder, u.name, fs.readFileSync(u.file), u.type);
    return c.json({ url: await files.share(user.id, sid, path, b.days), name: u.name, size: u.size });
  });
