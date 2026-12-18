import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth.js";
import { all, one } from "../db.js";
import type { AccountRow } from "../mail/credentials.js";
import { readSecret } from "../mail/credentials.js";
import * as dav from "../dav/sync.js";
import * as files from "../dav/files.js";
import { parseVCard, vcardPhoto } from "../dav/vcard.js";
import { alarmMinutes, expand, parseEventObject, parseTodoObject } from "../dav/ical.js";

const area = z.enum(["private", "work"]);
const labeled = z.object({ type: z.string().max(40).default(""), value: z.string().max(500) });
const contactSchema = z.object({
  name: z.string().max(300).default(""),
  given: z.string().max(200).default(""),
  family: z.string().max(200).default(""),
  org: z.string().max(300).default(""),
  title: z.string().max(300).default(""),
  emails: z.array(labeled).max(30).default([]),
  phones: z.array(labeled).max(30).default([]),
  addresses: z
    .array(z.object({ type: z.string().max(40).default(""), street: z.string().max(500).default(""), city: z.string().max(200).default(""), zip: z.string().max(40).default(""), region: z.string().max(200).default(""), country: z.string().max(200).default("") }))
    .max(10)
    .default([]),
  urls: z.array(labeled).max(20).default([]),
  birthday: z.string().regex(/^(\d{4}|-)-\d{2}-\d{2}$|^$/).default(""),
  note: z.string().max(20000).default(""),
});
const eventSchema = z.object({
  summary: z.string().max(1000).default(""),
  location: z.string().max(1000).default(""),
  description: z.string().max(50000).default(""),
  start: z.number().int(),
  end: z.number().int(),
  allDay: z.boolean().default(false),
  rrule: z.string().max(300).regex(/^(FREQ=[A-Z]+[A-Z0-9=;,+-]*)?$/).optional(),
  alarm: z.number().int().min(0).max(40320).nullable().optional(),
});

interface SourceView extends dav.SourceRow {}

function mySource(userId: string, id: number) {
  const s = one<dav.SourceRow>("SELECT * FROM dav_sources WHERE id = ? AND user_id = ?", id, userId);
  if (!s) throw new HTTPException(404, { message: "not_found" });
  return s;
}
function myCollection(userId: string, id: number) {
  const c = one<dav.CollectionRow>("SELECT c.* FROM dav_collections c JOIN dav_sources s ON s.id = c.source_id WHERE c.id = ? AND s.user_id = ?", id, userId);
  if (!c) throw new HTTPException(404, { message: "not_found" });
  return c;
}
function myContact(userId: string, id: number) {
  const r = one<{ id: number; collection_id: number; data: string; has_photo: number }>(
    "SELECT k.id, k.collection_id, k.data, k.has_photo FROM dav_contacts k JOIN dav_collections c ON c.id = k.collection_id JOIN dav_sources s ON s.id = c.source_id WHERE k.id = ? AND s.user_id = ?",
    id, userId,
  );
  if (!r) throw new HTTPException(404, { message: "not_found" });
  return r;
}
function myEvent(userId: string, id: number) {
  const r = one<{ id: number; collection_id: number; data: string }>(
    "SELECT e.id, e.collection_id, e.data FROM dav_events e JOIN dav_collections c ON c.id = e.collection_id JOIN dav_sources s ON s.id = c.source_id WHERE e.id = ? AND s.user_id = ?",
    id, userId,
  );
  if (!r) throw new HTTPException(404, { message: "not_found" });
  return r;
}

function publicSource(s: SourceView) {
  const account = s.account_id ? one<{ email: string; label: string }>("SELECT email, label FROM accounts WHERE id = ?", s.account_id) : undefined;
  return {
    id: s.id,
    kind: s.kind,
    label: s.label,
    username: s.account_id ? account?.email ?? "" : s.username,
    accountId: s.account_id,
    url: s.kind === "nextcloud" ? s.carddav_url.replace(/\/remote\.php\/dav$/, "") : s.carddav_url || s.caldav_url,
    contacts: !!s.contacts,
    calendars: !!s.calendars,
    files: !!s.files && files.capable(s),
    filesCapable: files.capable(s),
    area: s.area,
    state: s.state,
    error: s.error,
    syncedAt: s.synced_at,
    collections: all<dav.CollectionRow & { n: number }>(
      `SELECT c.*, CASE c.type WHEN 'contacts' THEN (SELECT count(*) FROM dav_contacts k WHERE k.collection_id = c.id) ELSE (SELECT count(*) FROM dav_events e WHERE e.collection_id = c.id) END AS n
       FROM dav_collections c WHERE c.source_id = ? ORDER BY c.type, c.position`,
      s.id,
    ).map((c) => ({ id: c.id, type: c.type, name: c.name, color: c.color, enabled: !!c.enabled, readOnly: !!c.read_only, count: c.n, components: c.components ? c.components.split(",") : [] })),
  };
}

const areaCond = (a: string | undefined): [string, string[]] => (a === "private" || a === "work" ? [" AND s.area = ?", [a]] : ["", []]);

function contactSummary(r: { id: number; collection_id: number; name: string; given?: string; family?: string; org: string; emails: string; phones: string; has_photo: number; birthday: string; color: string }) {
  return {
    id: r.id,
    collectionId: r.collection_id,
    name: r.name,
    given: r.given ?? "",
    family: r.family ?? "",
    org: r.org,
    emails: JSON.parse(r.emails) as { type: string; value: string }[],
    phones: JSON.parse(r.phones) as { type: string; value: string }[],
    photo: !!r.has_photo,
    birthday: r.birthday,
    color: r.color,
  };
}

/** Addresses from contacts for the "To" field of the composer. */
export function searchAddresses(userId: string, q: string, limit = 6) {
  const like = `%${q.toLowerCase()}%`;
  const rows = all<{ name: string; emails: string }>(
    `SELECT k.name, k.emails FROM dav_contacts k JOIN dav_collections c ON c.id = k.collection_id JOIN dav_sources s ON s.id = c.source_id
     WHERE s.user_id = ? AND c.enabled = 1 AND k.emails != '[]' AND (lower(k.name) LIKE ? OR lower(k.emails) LIKE ?) ORDER BY k.sort LIMIT ?`,
    userId, like, like, limit * 2,
  );
  const out: { address: string; name: string; vip: number }[] = [];
  for (const r of rows)
    for (const e of JSON.parse(r.emails) as { value: string }[]) {
      if (out.length >= limit) break;
      if (r.name.toLowerCase().includes(q.toLowerCase()) || e.value.toLowerCase().includes(q.toLowerCase())) out.push({ address: e.value.toLowerCase(), name: r.name, vip: 0 });
    }
  return out;
}


/** Birthdays of contacts as all-day entries (a calendar of their own, not stored anywhere). */
function birthdays(userId: string, from: number, to: number) {
  const rows = all<{ id: number; name: string; birthday: string }>(
    `SELECT k.id, k.name, k.birthday FROM dav_contacts k JOIN dav_collections c ON c.id = k.collection_id JOIN dav_sources s ON s.id = c.source_id
     WHERE s.user_id = ? AND c.enabled = 1 AND s.contacts = 1 AND k.birthday != ''`,
    userId,
  );
  const out: unknown[] = [];
  const y0 = new Date(from).getUTCFullYear() - 1;
  const y1 = new Date(to).getUTCFullYear() + 1;
  for (const r of rows) {
    const m = /^(\d{4}|-)-?(\d{2})-(\d{2})$/.exec(r.birthday.replace(/^--/, "-"));
    if (!m) continue;
    const born = m[1] === "-" ? null : Number(m[1]);
    for (let y = y0; y <= y1; y++) {
      let month = Number(m[2]) - 1;
      let day = Number(m[3]);
      if (month === 1 && day === 29 && new Date(Date.UTC(y, 1, 29)).getUTCMonth() !== 1) day = 28;
      const start = Date.UTC(y, month, day);
      if (start < from - 864e5 || start > to + 864e5 || (born && y < born)) continue;
      const age = born ? y - born : null;
      out.push({
        id: -r.id, key: `b${r.id}-${y}`, collectionId: -1, color: "#db2777", summary: `${r.name}${age ? ` (${age})` : ""}`, location: "",
        start, end: start + 864e5, allDay: true, recurring: false, rid: null, birthday: true, contactId: r.id,
      });
    }
  }
  return out;
}

const todoSchema = z.object({
  summary: z.string().max(1000).optional(),
  description: z.string().max(50000).optional(),
  due: z.number().int().nullable().optional(),
  dueAllDay: z.boolean().optional(),
  priority: z.number().int().min(0).max(9).optional(),
  done: z.boolean().optional(),
  url: z.string().max(2000).optional(),
});
function myTodo(userId: string, id: number) {
  const r = one<{ id: number; collection_id: number; data: string }>(
    "SELECT t.id, t.collection_id, t.data FROM dav_todos t JOIN dav_collections c ON c.id = t.collection_id JOIN dav_sources s ON s.id = c.source_id WHERE t.id = ? AND s.user_id = ?",
    id, userId,
  );
  if (!r) throw new HTTPException(404, { message: "not_found" });
  return r;
}

export const davRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // ---- sources ----------------------------------------------------------------
  .get("/sources", (c) => {
    const user = c.get("user");
    const sources = all<dav.SourceRow>("SELECT * FROM dav_sources WHERE user_id = ? ORDER BY created_at", user.id).map(publicSource);
    // iCloud mailboxes can share their sign-in with contacts and calendars.
    const icloud = all<AccountRow>("SELECT * FROM accounts WHERE user_id = ? AND provider = 'icloud' ORDER BY position", user.id).map((a) => {
      let password = false;
      try {
        password = readSecret(a).kind === "password";
      } catch {
        /* unreadable */
      }
      return { accountId: a.id, email: a.email, label: a.label, area: a.area, usable: password, sourceId: sources.find((s) => s.accountId === a.id)?.id ?? null };
    });
    return c.json({ sources, icloud });
  })

  .post("/sources", async (c) => {
    const user = c.get("user");
    const b = z
      .object({
        kind: z.enum(["nextcloud", "icloud", "dav"]),
        label: z.string().trim().max(60).default(""),
        url: z.string().trim().max(500).default(""),
        username: z.string().trim().min(1).max(320),
        password: z.string().min(1).max(500),
        contacts: z.boolean().default(true),
        calendars: z.boolean().default(true),
        files: z.boolean().default(true),
        area: area.default("private"),
      })
      .parse(await c.req.json());
    // A Nextcloud just for files: no contacts, no calendars.
    if (b.kind === "nextcloud" && !b.contacts && !b.calendars) {
      if (!b.files || !b.url) throw new HTTPException(400, { message: "invalid" });
      const url = await files.probe(b.url, b.username, b.password);
      const id = dav.createSource(user.id, { kind: "nextcloud", label: b.label || "Nextcloud", username: b.username, password: b.password, carddav: url, caldav: url, contacts: false, calendars: false, files: true, area: b.area });
      return c.json({ ...publicSource(mySource(user.id, id)), found: { books: 0, calendars: 0 } }, 201);
    }
    if (!b.contacts && !b.calendars) throw new HTTPException(400, { message: "invalid" });
    let carddav = "";
    let caldav = "";
    if (b.kind === "nextcloud") {
      if (!b.url) throw new HTTPException(400, { message: "invalid" });
      carddav = caldav = dav.nextcloudUrl(b.url);
    } else if (b.kind === "icloud") {
      carddav = dav.ICLOUD.carddav;
      caldav = dav.ICLOUD.caldav;
    } else {
      if (!/^https?:\/\//i.test(b.url)) throw new HTTPException(400, { message: "invalid_url" });
      carddav = caldav = b.url.replace(/\/+$/, "");
    }
    const password = b.kind === "icloud" ? b.password.replace(/\s+/g, "") : b.password;
    const found = await dav.test(b.kind, { username: b.username, password, carddav, caldav, contacts: b.contacts, calendars: b.calendars });
    const label = b.label || (b.kind === "nextcloud" ? "Nextcloud" : b.kind === "icloud" ? "iCloud" : new URL(carddav).hostname);
    const id = dav.createSource(user.id, { kind: b.kind, label, username: b.username, password, carddav, caldav, contacts: b.contacts, calendars: b.calendars, files: b.files, area: b.area });
    return c.json({ ...publicSource(mySource(user.id, id)), found }, 201);
  })

  /** Contacts / calendars of an iCloud mailbox on or off (uses the mailbox's app password). */
  .put("/icloud/:accountId", async (c) => {
    const user = c.get("user");
    const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ? AND provider = 'icloud'", Number(c.req.param("accountId")), user.id);
    if (!a) throw new HTTPException(404, { message: "not_found" });
    const b = z.object({ contacts: z.boolean(), calendars: z.boolean() }).parse(await c.req.json());
    const existing = one<dav.SourceRow>("SELECT * FROM dav_sources WHERE account_id = ? AND user_id = ?", a.id, user.id);
    if (!b.contacts && !b.calendars) {
      if (existing) dav.deleteSource(existing.id);
      return c.json({ ok: true, source: null });
    }
    if (existing) {
      dav.updateSource(existing.id, { contacts: b.contacts, calendars: b.calendars });
      return c.json({ ok: true, source: publicSource(mySource(user.id, existing.id)) });
    }
    const sec = readSecret(a);
    if (sec.kind !== "password") throw new HTTPException(400, { message: "dav_needs_password" });
    await dav.test("icloud", { username: a.username || a.email, password: sec.password, carddav: dav.ICLOUD.carddav, caldav: dav.ICLOUD.caldav, contacts: b.contacts, calendars: b.calendars });
    const id = dav.createSource(user.id, {
      kind: "icloud", label: "iCloud", username: "", accountId: a.id, carddav: dav.ICLOUD.carddav, caldav: dav.ICLOUD.caldav,
      contacts: b.contacts, calendars: b.calendars, area: a.area,
    });
    return c.json({ ok: true, source: publicSource(mySource(user.id, id)) });
  })

  .patch("/sources/:id", async (c) => {
    const user = c.get("user");
    const s = mySource(user.id, Number(c.req.param("id")));
    const b = z
      .object({
        label: z.string().trim().max(60).optional(),
        contacts: z.boolean().optional(),
        calendars: z.boolean().optional(),
        files: z.boolean().optional(),
        area: area.optional(),
        username: z.string().trim().min(1).max(320).optional(),
        password: z.string().min(1).max(500).optional(),
      })
      .parse(await c.req.json());
    if (b.password && !s.account_id && !s.contacts && !s.calendars) await files.probe(s.carddav_url, b.username ?? s.username, b.password);
    else if (b.password && !s.account_id) {
      await dav.test(s.kind, { username: b.username ?? s.username, password: b.password, carddav: s.carddav_url, caldav: s.caldav_url, contacts: !!s.contacts, calendars: !!s.calendars });
    }
    dav.updateSource(s.id, s.account_id ? { ...b, password: undefined, username: undefined } : b);
    if (b.password || b.username) files.forgetRoot(s.id);
    return c.json(publicSource(mySource(user.id, s.id)));
  })

  .delete("/sources/:id", (c) => {
    const s = mySource(c.get("user").id, Number(c.req.param("id")));
    dav.deleteSource(s.id);
    return c.json({ ok: true });
  })

  .post("/sync", async (c) => {
    const user = c.get("user");
    const b = z.object({ sourceId: z.number().int().optional() }).parse(await c.req.json().catch(() => ({})));
    const ids = b.sourceId ? [mySource(user.id, b.sourceId).id] : all<{ id: number }>("SELECT id FROM dav_sources WHERE user_id = ?", user.id).map((r) => r.id);
    await Promise.all(ids.map((id) => dav.syncSource(id, true).catch(() => undefined)));
    return c.json({ ok: true });
  })

  .patch("/collections/:id", async (c) => {
    const user = c.get("user");
    const col = myCollection(user.id, Number(c.req.param("id")));
    const b = z.object({ enabled: z.boolean().optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).parse(await c.req.json());
    if (b.color) one("UPDATE dav_collections SET color = ? WHERE id = ? RETURNING id", b.color, col.id);
    if (b.enabled !== undefined) {
      one("UPDATE dav_collections SET enabled = ?, ctag = '' WHERE id = ? RETURNING id", b.enabled ? 1 : 0, col.id);
      if (!b.enabled) {
        one("DELETE FROM dav_contacts WHERE collection_id = ? RETURNING id", col.id);
        all("DELETE FROM dav_events WHERE collection_id = ? RETURNING id", col.id);
      } else void dav.syncSource(col.source_id).catch(() => undefined);
    }
    return c.json({ ok: true });
  })

  // ---- contacts ----------------------------------------------------------------
  .get("/contacts", (c) => {
    const user = c.get("user");
    const q = (c.req.query("q") || "").trim().toLowerCase();
    const [ac, ap] = areaCond(c.req.query("area"));
    const like = `%${q}%`;
    const rows = all<Parameters<typeof contactSummary>[0]>(
      `SELECT k.id, k.collection_id, k.name, k.given, k.family, k.org, k.emails, k.phones, k.has_photo, k.birthday, c.color FROM dav_contacts k
       JOIN dav_collections c ON c.id = k.collection_id JOIN dav_sources s ON s.id = c.source_id
       WHERE s.user_id = ? AND c.enabled = 1 AND s.contacts = 1${ac}${q ? " AND (lower(k.name) LIKE ? OR lower(k.org) LIKE ? OR lower(k.emails) LIKE ? OR k.phones LIKE ?)" : ""}
       ORDER BY k.sort COLLATE NOCASE, k.id`,
      user.id, ...ap, ...(q ? [like, like, like, like] : []),
    );
    return c.json(rows.map(contactSummary));
  })

  /** A contact by e-mail address (sender → contact). */
  .get("/contacts/by-address", (c) => {
    const user = c.get("user");
    const addr = (c.req.query("address") || "").trim().toLowerCase();
    if (!addr) return c.json(null);
    const r = one<Parameters<typeof contactSummary>[0]>(
      `SELECT k.id, k.collection_id, k.name, k.org, k.emails, k.phones, k.has_photo, k.birthday, c.color FROM dav_contacts k
       JOIN dav_collections c ON c.id = k.collection_id JOIN dav_sources s ON s.id = c.source_id
       WHERE s.user_id = ? AND c.enabled = 1 AND lower(k.emails) LIKE ? LIMIT 1`,
      user.id, `%"${addr.replace(/["%_]/g, "")}"%`,
    );
    return c.json(r ? contactSummary(r) : null);
  })

  .get("/contacts/:id", (c) => {
    const r = myContact(c.get("user").id, Number(c.req.param("id")));
    const v = parseVCard(r.data);
    return c.json({ id: r.id, collectionId: r.collection_id, photo: !!r.has_photo, ...v.fields });
  })

  .get("/contacts/:id/photo", (c) => {
    const r = myContact(c.get("user").id, Number(c.req.param("id")));
    const p = vcardPhoto(r.data);
    if (!p || !/^image\/(jpeg|png|gif|webp|heic)$/i.test(p.mime)) throw new HTTPException(404, { message: "not_found" });
    return c.body(new Uint8Array(p.data), 200, { "content-type": p.mime, "cache-control": "private, max-age=86400" });
  })

  .post("/contacts", async (c) => {
    const user = c.get("user");
    const b = z.object({ collectionId: z.number().int(), fields: contactSchema }).parse(await c.req.json());
    const col = myCollection(user.id, b.collectionId);
    if (col.type !== "contacts") throw new HTTPException(400, { message: "invalid" });
    const id = await dav.saveContact(col.id, b.fields);
    return c.json({ id }, 201);
  })

  .put("/contacts/:id", async (c) => {
    const user = c.get("user");
    const r = myContact(user.id, Number(c.req.param("id")));
    const b = z.object({ collectionId: z.number().int().optional(), fields: contactSchema }).parse(await c.req.json());
    let id = await dav.saveContact(r.collection_id, b.fields, r.id);
    if (b.collectionId && b.collectionId !== r.collection_id) {
      const to = myCollection(user.id, b.collectionId);
      id = await dav.moveContact(id, to.id);
    }
    return c.json({ id });
  })

  .delete("/contacts/:id", async (c) => {
    const r = myContact(c.get("user").id, Number(c.req.param("id")));
    await dav.deleteContact(r.id);
    return c.json({ ok: true });
  })

  // ---- calendar ----------------------------------------------------------------
  .get("/events", (c) => {
    const user = c.get("user");
    const from = Number(c.req.query("from"));
    const to = Number(c.req.query("to"));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 400 * 864e5) throw new HTTPException(400, { message: "invalid" });
    const [ac, ap] = areaCond(c.req.query("area"));
    // All-day events are stored at UTC midnight; widen by a day so time zones east and west of UTC still see them.
    const rows = all<{ id: number; collection_id: number; data: string; summary: string; location: string; start: number; end: number; all_day: number; recurring: number; color: string }>(
      `SELECT e.id, e.collection_id, e.data, e.summary, e.location, e.start, e."end" AS "end", e.all_day, e.recurring, c.color FROM dav_events e
       JOIN dav_collections c ON c.id = e.collection_id JOIN dav_sources s ON s.id = c.source_id
       WHERE s.user_id = ? AND c.enabled = 1 AND s.calendars = 1${ac} AND e.start < ? AND (CASE WHEN e.recurring = 1 THEN e.rec_end ELSE e."end" END) > ?`,
      user.id, ...ap, to + 864e5, from - 864e5,
    );
    const out: unknown[] = [];
    for (const r of rows) {
      if (!r.recurring) {
        out.push({ id: r.id, key: `${r.id}`, collectionId: r.collection_id, color: r.color, summary: r.summary, location: r.location, start: r.start, end: r.end, allDay: !!r.all_day, recurring: false, rid: null });
        continue;
      }
      for (const o of expand(r.data, from - 864e5, to + 864e5))
        out.push({ id: r.id, key: `${r.id}:${o.rid}`, collectionId: r.collection_id, color: r.color, summary: o.summary, location: o.location, start: o.start, end: o.end, allDay: o.allDay, recurring: true, rid: o.rid });
    }
    if (c.req.query("birthdays") === "1") out.push(...birthdays(user.id, from, to));
    return c.json(out);
  })

  .get("/events/:id", (c) => {
    const r = myEvent(c.get("user").id, Number(c.req.param("id")));
    const e = parseEventObject(r.data);
    if (!e) throw new HTTPException(404, { message: "not_found" });
    return c.json({ id: r.id, collectionId: r.collection_id, alarm: alarmMinutes(r.data), ...e });
  })

  .post("/events", async (c) => {
    const user = c.get("user");
    const b = z.object({ collectionId: z.number().int(), event: eventSchema }).parse(await c.req.json());
    const col = myCollection(user.id, b.collectionId);
    if (col.type !== "calendar") throw new HTTPException(400, { message: "invalid" });
    const id = await dav.createEvent(col.id, { ...b.event, rrule: b.event.rrule ?? "", alarm: b.event.alarm ?? null });
    return c.json({ id }, 201);
  })

  .put("/events/:id", async (c) => {
    const user = c.get("user");
    const r = myEvent(user.id, Number(c.req.param("id")));
    const b = z.object({ event: eventSchema, occurrenceStart: z.number().int().optional(), collectionId: z.number().int().optional() }).parse(await c.req.json());
    if (b.collectionId) myCollection(user.id, b.collectionId);
    await dav.updateEvent(r.id, b.event, b.occurrenceStart, b.collectionId);
    return c.json({ ok: true });
  })

  .delete("/events/:id", async (c) => {
    const r = myEvent(c.get("user").id, Number(c.req.param("id")));
    await dav.deleteEvent(r.id, c.req.query("rid") || undefined);
    return c.json({ ok: true });
  })

  // ---- tasks ----------------------------------------------------------------
  .get("/todos", (c) => {
    const user = c.get("user");
    const done = c.req.query("done") === "1";
    const rows = all<{ id: number; collection_id: number; summary: string; due: number | null; due_all_day: number; done: number; done_at: number | null; priority: number; color: string; data: string }>(
      `SELECT t.id, t.collection_id, t.summary, t.due, t.due_all_day, t.done, t.done_at, t.priority, c.color, t.data FROM dav_todos t
       JOIN dav_collections c ON c.id = t.collection_id JOIN dav_sources s ON s.id = c.source_id
       WHERE s.user_id = ? AND c.enabled = 1 AND s.calendars = 1 AND t.done = ?
       ORDER BY ${done ? "t.done_at DESC" : "t.due IS NULL, t.due, CASE t.priority WHEN 0 THEN 10 ELSE t.priority END, t.id"} LIMIT ${done ? 200 : 2000}`,
      user.id, done ? 1 : 0,
    );
    return c.json(
      rows.map((r) => ({
        id: r.id, collectionId: r.collection_id, color: r.color, summary: r.summary, due: r.due, dueAllDay: !!r.due_all_day, done: !!r.done, doneAt: r.done_at,
        priority: r.priority, notes: !!parseTodoObject(r.data)?.description,
      })),
    );
  })

  .get("/todos/:id", (c) => {
    const r = myTodo(c.get("user").id, Number(c.req.param("id")));
    const t = parseTodoObject(r.data);
    if (!t) throw new HTTPException(404, { message: "not_found" });
    return c.json({ id: r.id, collectionId: r.collection_id, ...t });
  })

  .post("/todos", async (c) => {
    const user = c.get("user");
    const b = z.object({ collectionId: z.number().int(), todo: todoSchema }).parse(await c.req.json());
    myCollection(user.id, b.collectionId);
    const t = b.todo;
    const id = await dav.createTodo(b.collectionId, {
      summary: t.summary ?? "", description: t.description ?? "", due: t.due ?? null, dueAllDay: t.dueAllDay ?? true, priority: t.priority ?? 0, done: false, url: t.url,
    });
    return c.json({ id }, 201);
  })

  .put("/todos/:id", async (c) => {
    const user = c.get("user");
    const r = myTodo(user.id, Number(c.req.param("id")));
    const b = z.object({ todo: todoSchema, collectionId: z.number().int().optional() }).parse(await c.req.json());
    if (b.collectionId) myCollection(user.id, b.collectionId);
    await dav.updateTodo(r.id, b.todo, b.collectionId);
    return c.json({ ok: true });
  })

  .delete("/todos/:id", async (c) => {
    const r = myTodo(c.get("user").id, Number(c.req.param("id")));
    await dav.deleteTodo(r.id);
    return c.json({ ok: true });
  });
