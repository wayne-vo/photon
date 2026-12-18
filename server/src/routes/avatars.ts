import { Hono } from "hono";
import { requireUser, type AppEnv } from "../auth.js";
import { db } from "../db.js";

/** Profile pictures of all users (visible to every signed-in user, e.g. in the user list). */
export const avatarRoutes = new Hono<AppEnv>().use(requireUser).get("/:id", (c) => {
  const row = db.prepare("SELECT mime, data, updated_at FROM avatars WHERE user_id = ?").get(c.req.param("id")) as
    | { mime: string; data: Uint8Array; updated_at: number }
    | undefined;
  if (!row) return c.body(null, 404);
  const versioned = c.req.query("v") === String(row.updated_at);
  return new Response(Buffer.from(row.data), {
    headers: {
      "content-type": row.mime,
      "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, no-cache",
      "x-content-type-options": "nosniff",
    },
  });
});
