// Contacts and calendars over CardDAV/CalDAV (Nextcloud, iCloud, any DAV server).
// Each source keeps a copy of its address books and calendars in SQLite; it is fetched again when the collection's
// ctag changes (every few minutes and right after a change). Writes go to the server first, then the copy is refreshed.
import crypto from "node:crypto";
import { createDAVClient, type DAVAddressBook, type DAVCalendar } from "tsdav";
import { decrypt, encrypt } from "../crypto.js";
import { all, now, one, run, tx } from "../db.js";
import { readSecret, type AccountRow } from "../mail/credentials.js";
import { parseVCard, sortKey, writeVCard, type ContactFields } from "./vcard.js";
import {
  excludeOccurrence, newEventObject, newTodoObject, parseEventObject, parseTodoObject, updateEventObject, updateTodoObject, type EventInput, type TodoInput,
} from "./ical.js";

export type SourceKind = "nextcloud" | "icloud" | "dav";

export interface SourceRow {
  id: number;
  user_id: string;
  kind: SourceKind;
  label: string;
  username: string;
  secret_enc: string;
  account_id: number | null;
  carddav_url: string;
  caldav_url: string;
  contacts: number;
  calendars: number;
  /** Nextcloud: use for attachments and storing mails (1 = on). */
  files: number;
  area: "private" | "work";
  state: string;
  error: string;
  synced_at: number;
  created_at: number;
}
export interface CollectionRow {
  id: number;
  source_id: number;
  type: "contacts" | "calendar";
  url: string;
  name: string;
  color: string;
  enabled: number;
  read_only: number;
  ctag: string;
  components: string;
  position: number;
}

export class DavError extends Error {
  constructor(public code: string, public status: 400 | 401 | 404 | 409 | 502 = 400, detail?: string) {
    super(detail ?? code);
  }
}

/** tsdav asks for VEVENT only by default; events and tasks are wanted. */
const ALL_OBJECTS = [{ "comp-filter": { _attributes: { name: "VCALENDAR" } } }];

export const ICLOUD = { carddav: "https://contacts.icloud.com", caldav: "https://caldav.icloud.com" };

/** "https://cloud.example.com" → its DAV root. Accepts the full DAV link as well. */
export function nextcloudUrl(base: string) {
  let u = base.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  // The address from the browser bar ("…/index.php/apps/files/?dir=/") works too.
  if (!/\/remote\.php\//.test(u)) u = u.replace(/[?#].*$/, "").replace(/\/(index\.php|apps|login|settings|s)(\/.*)?$/, "").replace(/\/+$/, "");
  if (!/\/remote\.php\/(dav|webdav)/.test(u)) u += "/remote.php/dav";
  return u.replace(/\/remote\.php\/webdav.*/, "/remote.php/dav");
}

export function credentials(s: Pick<SourceRow, "account_id" | "username" | "secret_enc">) {
  if (s.account_id) {
    const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ?", s.account_id);
    if (!a) throw new DavError("not_found", 404);
    const sec = readSecret(a);
    if (sec.kind !== "password") throw new DavError("dav_needs_password");
    return { username: a.username || a.email, password: sec.password };
  }
  return { username: s.username, password: decrypt<{ password: string }>(s.secret_enc).password };
}

type Client = Awaited<ReturnType<typeof createDAVClient>>;
const clients = new Map<string, { client: Client; at: number }>();

async function client(s: Pick<SourceRow, "id" | "account_id" | "username" | "secret_enc">, url: string, type: "carddav" | "caldav") {
  const key = `${s.id}:${type}`;
  const c = clients.get(key);
  if (c && now() - c.at < 30 * 60000) return c.client;
  const cred = credentials(s);
  try {
    const cl = await createDAVClient({
      serverUrl: url,
      credentials: { username: cred.username, password: cred.password },
      authMethod: "Basic",
      defaultAccountType: type,
      fetchOptions: { signal: AbortSignal.timeout(30000) },
    });
    clients.set(key, { client: cl, at: now() });
    return cl;
  } catch (e) {
    throw davFail(e);
  }
}

function davFail(e: unknown) {
  if (e instanceof DavError) return e;
  const msg = (e as Error)?.message ?? String(e);
  if (/401|unauthori[sz]ed|invalid credentials|forbidden|403/i.test(msg)) return new DavError("dav_auth", 401, msg);
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|timeout|aborted|ETIMEDOUT|certificate/i.test(msg)) return new DavError("dav_unreachable", 502, msg);
  return new DavError("dav_failed", 502, msg);
}

const forgetClients = (id: number) => {
  clients.delete(`${id}:carddav`);
  clients.delete(`${id}:caldav`);
};

const name = (d: unknown) => (typeof d === "string" ? d : "") || "";
const cleanColor = (c?: string) => {
  const m = /^#?([0-9a-f]{6})/i.exec(c ?? "");
  return m ? `#${m[1].toLowerCase()}` : "";
};
const PALETTE = ["#2563eb", "#0d9488", "#e5484d", "#d68a00", "#8b5cf6", "#18a058", "#db2777", "#0ea5e9"];

/** Checks the sign-in and finds the collections (used when adding a source). */
export async function test(kind: SourceKind, o: { username: string; password: string; carddav: string; caldav: string; contacts: boolean; calendars: boolean }) {
  const fake = { id: -Date.now(), account_id: null, username: o.username, secret_enc: encrypt({ password: o.password }) };
  try {
    let books = 0;
    let cals = 0;
    if (o.contacts && o.carddav) books = (await (await client(fake, o.carddav, "carddav")).fetchAddressBooks()).length;
    if (o.calendars && o.caldav) cals = (await (await client(fake, o.caldav, "caldav")).fetchCalendars()).length;
    return { books, calendars: cals };
  } catch (e) {
    throw davFail(e);
  } finally {
    forgetClients(fake.id);
  }
}

export function createSource(userId: string, o: {
  kind: SourceKind; label: string; username: string; password?: string; accountId?: number | null; carddav: string; caldav: string;
  contacts: boolean; calendars: boolean; files?: boolean; area: "private" | "work";
}) {
  const r = run(
    `INSERT INTO dav_sources (user_id, kind, label, username, secret_enc, account_id, carddav_url, caldav_url, contacts, calendars, files, area, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId, o.kind, o.label, o.username, o.password ? encrypt({ password: o.password }) : "", o.accountId ?? null, o.carddav, o.caldav,
    o.contacts ? 1 : 0, o.calendars ? 1 : 0, o.files === false ? 0 : 1, o.area, now(),
  );
  const id = Number(r.lastInsertRowid);
  void syncSource(id).catch(() => undefined);
  return id;
}

export function updateSource(id: number, patch: { label?: string; contacts?: boolean; calendars?: boolean; files?: boolean; area?: "private" | "work"; password?: string; username?: string }) {
  run(
    `UPDATE dav_sources SET label = COALESCE(?, label), contacts = COALESCE(?, contacts), calendars = COALESCE(?, calendars), files = COALESCE(?, files),
     area = COALESCE(?, area), username = COALESCE(?, username), secret_enc = COALESCE(?, secret_enc) WHERE id = ?`,
    patch.label ?? null, patch.contacts === undefined ? null : patch.contacts ? 1 : 0, patch.calendars === undefined ? null : patch.calendars ? 1 : 0,
    patch.files === undefined ? null : patch.files ? 1 : 0, patch.area ?? null, patch.username ?? null, patch.password ? encrypt({ password: patch.password }) : null, id,
  );
  if (patch.password || patch.username) forgetClients(id);
  // Switched off: the copy goes (the data stays on the server).
  if (patch.contacts === false) run("DELETE FROM dav_collections WHERE source_id = ? AND type = 'contacts'", id);
  if (patch.calendars === false) run("DELETE FROM dav_collections WHERE source_id = ? AND type = 'calendar'", id);
  if (patch.contacts || patch.calendars || patch.password) void syncSource(id).catch(() => undefined);
}

export function deleteSource(id: number) {
  forgetClients(id);
  run("DELETE FROM dav_sources WHERE id = ?", id);
}

// ---- syncing ---------------------------------------------------------------------------

const running = new Map<number, Promise<void>>();
type Listener = (userId: string) => void;
const listeners = new Set<Listener>();
export const onChange = (l: Listener) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const changed = (userId: string) => listeners.forEach((l) => l(userId));

export function syncSource(id: number, force = false): Promise<void> {
  const r = running.get(id);
  if (r) return r;
  const p = doSync(id, force).finally(() => running.delete(id));
  running.set(id, p);
  return p;
}

async function doSync(id: number, force: boolean) {
  const s = one<SourceRow>("SELECT * FROM dav_sources WHERE id = ?", id);
  if (!s) return;
  try {
    let dirty = false;
    if (s.contacts && s.carddav_url) {
      const cl = await client(s, s.carddav_url, "carddav");
      const books = await cl.fetchAddressBooks();
      dirty = (await syncCollections(s, "contacts", books, force, async (c, b) => storeContacts(c.id, await cl.fetchVCards({ addressBook: b }), true))) || dirty;
    }
    if (s.calendars && s.caldav_url) {
      const cl = await client(s, s.caldav_url, "caldav");
      // Calendars and task lists (VTODO) alike.
      const cals = (await cl.fetchCalendars()).filter((c) => !c.components?.length || c.components.includes("VEVENT") || c.components.includes("VTODO"));
      dirty = (await syncCollections(s, "calendar", cals, force, async (c, cal) => storeEvents(c.id, await cl.fetchCalendarObjects({ calendar: cal, filters: ALL_OBJECTS }), true))) || dirty;
    }
    run("UPDATE dav_sources SET state = 'ready', error = '', synced_at = ? WHERE id = ?", now(), id);
    if (dirty || s.state !== "ready") changed(s.user_id);
  } catch (e) {
    const err = davFail(e);
    forgetClients(id);
    run("UPDATE dav_sources SET state = 'error', error = ? WHERE id = ?", err.code, id);
    if (s.state !== "error") changed(s.user_id);
    console.warn(`[photon] dav source ${id}: ${err.message}`);
  }
}

async function syncCollections<C extends DAVAddressBook | DAVCalendar>(
  s: SourceRow, type: "contacts" | "calendar", remote: C[], force: boolean, fetchAll: (c: CollectionRow, remote: C) => Promise<void>,
) {
  let dirty = false;
  const known = all<CollectionRow>("SELECT * FROM dav_collections WHERE source_id = ? AND type = ?", s.id, type);
  const urls = new Set(remote.map((r) => r.url));
  for (const k of known) if (!urls.has(k.url)) {
    run("DELETE FROM dav_collections WHERE id = ?", k.id);
    dirty = true;
  }
  let pos = 0;
  for (const r of remote) {
    const nm = name(r.displayName) || r.url.split("/").filter(Boolean).at(-1) || "";
    const color = cleanColor((r as DAVCalendar).calendarColor);
    let c = known.find((k) => k.url === r.url);
    if (!c) {
      // Nextcloud's list of all users of the server is read-only and usually not wanted: off by default.
      const system = /z-server-generated|system/i.test(r.url) && type === "contacts";
      const readOnly = system || /contact_birthdays/.test(r.url);
      run(
        `INSERT INTO dav_collections (source_id, type, url, name, color, enabled, read_only, components, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        // Nextcloud's own birthday calendar: Photon shows birthdays from the contacts itself.
        s.id, type, r.url, nm, color || PALETTE[(s.id + pos) % PALETTE.length], system || /contact_birthdays/.test(r.url) ? 0 : 1, readOnly ? 1 : 0,
        ((r as DAVCalendar).components ?? []).join(","), pos,
      );
      c = one<CollectionRow>("SELECT * FROM dav_collections WHERE source_id = ? AND url = ?", s.id, r.url)!;
      dirty = true;
    } else {
      run("UPDATE dav_collections SET name = ?, color = CASE WHEN ? != '' AND color = '' THEN ? ELSE color END, position = ? WHERE id = ?", nm, color, color, pos, c.id);
    }
    pos++;
    if (!c.enabled) continue;
    const ctag = r.ctag ?? r.syncToken ?? "";
    if (!force && ctag && ctag === c.ctag) continue;
    await fetchAll(c, r);
    run("UPDATE dav_collections SET ctag = ? WHERE id = ?", ctag, c.id);
    dirty = true;
  }
  return dirty;
}

function storeContacts(collectionId: number, objects: { url: string; etag?: string; data?: string }[], replace: boolean) {
  tx(() => {
    if (replace) run("DELETE FROM dav_contacts WHERE collection_id = ?", collectionId);
    for (const o of objects) {
      if (!o.data) continue;
      const v = parseVCard(o.data);
      if (v.group) continue;
      run(
        `INSERT INTO dav_contacts (collection_id, href, etag, uid, data, name, sort, org, emails, phones, birthday, has_photo, given, family, names_done) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT (collection_id, href) DO UPDATE SET etag = excluded.etag, uid = excluded.uid, data = excluded.data, name = excluded.name, sort = excluded.sort,
         given = excluded.given, family = excluded.family, names_done = 1, org = excluded.org, emails = excluded.emails, phones = excluded.phones, birthday = excluded.birthday, has_photo = excluded.has_photo`,
        collectionId, o.url, o.etag ?? "", v.uid, o.data, v.fields.name, sortKey(v.fields), v.fields.org,
        JSON.stringify(v.fields.emails), JSON.stringify(v.fields.phones), v.fields.birthday, v.hasPhoto ? 1 : 0, v.fields.given, v.fields.family,
      );
    }
  });
}

/** Contacts cached before given/family had their own columns get them once (migration 8). */
export function backfillContactNames() {
  const rows = all<{ id: number; data: string }>("SELECT id, data FROM dav_contacts WHERE names_done = 0");
  if (!rows.length) return;
  tx(() => {
    for (const r of rows) {
      const f = parseVCard(r.data).fields;
      run("UPDATE dav_contacts SET given = ?, family = ?, names_done = 1 WHERE id = ?", f.given, f.family, r.id);
    }
  });
}

/** Calendar objects: events go to dav_events, tasks to dav_todos. */
function storeEvents(collectionId: number, objects: { url: string; etag?: string; data?: string }[], replace: boolean) {
  tx(() => {
    if (replace) {
      run("DELETE FROM dav_events WHERE collection_id = ?", collectionId);
      run("DELETE FROM dav_todos WHERE collection_id = ?", collectionId);
    }
    for (const o of objects) {
      if (!o.data) continue;
      if (/BEGIN:VTODO/i.test(o.data) && !/BEGIN:VEVENT/i.test(o.data)) {
        const t = parseTodoObject(o.data);
        if (!t) continue;
        run(
          `INSERT INTO dav_todos (collection_id, href, etag, uid, data, summary, due, due_all_day, done, done_at, priority) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (collection_id, href) DO UPDATE SET etag = excluded.etag, uid = excluded.uid, data = excluded.data, summary = excluded.summary, due = excluded.due,
           due_all_day = excluded.due_all_day, done = excluded.done, done_at = excluded.done_at, priority = excluded.priority`,
          collectionId, o.url, o.etag ?? "", t.uid, o.data, t.summary, t.due, t.dueAllDay ? 1 : 0, t.done ? 1 : 0, t.doneAt, t.priority,
        );
        continue;
      }
      const e = parseEventObject(o.data);
      if (!e) continue;
      run(
        `INSERT INTO dav_events (collection_id, href, etag, uid, data, summary, location, start, "end", all_day, recurring, rec_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (collection_id, href) DO UPDATE SET etag = excluded.etag, uid = excluded.uid, data = excluded.data, summary = excluded.summary,
         location = excluded.location, start = excluded.start, "end" = excluded."end", all_day = excluded.all_day, recurring = excluded.recurring, rec_end = excluded.rec_end`,
        collectionId, o.url, o.etag ?? "", e.uid, o.data, e.summary, e.location, e.start, e.end, e.allDay ? 1 : 0, e.recurring ? 1 : 0, e.recEnd,
      );
    }
  });
}

/** Every source, now and then. */
export function startAll() {
  const tick = () => {
    for (const s of all<{ id: number }>("SELECT id FROM dav_sources")) void syncSource(s.id).catch(() => undefined);
  };
  setTimeout(tick, 5000);
  setInterval(tick, 5 * 60000);
}

// ---- writing ---------------------------------------------------------------------------

function sourceOf(collectionId: number) {
  const c = one<CollectionRow & { s_id: number }>("SELECT c.*, s.id AS s_id FROM dav_collections c JOIN dav_sources s ON s.id = c.source_id WHERE c.id = ?", collectionId);
  if (!c) throw new DavError("not_found", 404);
  const s = one<SourceRow>("SELECT * FROM dav_sources WHERE id = ?", c.source_id)!;
  if (c.read_only) throw new DavError("dav_read_only");
  return { c, s };
}

async function check(res: Response) {
  if (res.ok) return res;
  if (res.status === 412) throw new DavError("dav_conflict", 409);
  if (res.status === 401 || res.status === 403) throw new DavError("dav_auth", 401, `HTTP ${res.status}`);
  throw new DavError("dav_failed", 502, `HTTP ${res.status}`);
}

const newUid = () => crypto.randomUUID().toUpperCase();

export async function saveContact(collectionId: number, f: ContactFields, existingId?: number) {
  const { c, s } = sourceOf(collectionId);
  const cl = await client(s, s.carddav_url, "carddav");
  const book = { url: c.url } as DAVAddressBook;
  try {
    if (existingId) {
      const row = one<{ href: string; etag: string; data: string; uid: string }>("SELECT href, etag, data, uid FROM dav_contacts WHERE id = ?", existingId)!;
      const data = writeVCard(f, { uid: row.uid || newUid(), previous: row.data });
      await check(await cl.updateVCard({ vCard: { url: row.href, etag: row.etag, data } }));
      storeContacts(c.id, await cl.fetchVCards({ addressBook: book, objectUrls: [row.href] }), false);
      return existingId;
    }
    const uid = newUid();
    const filename = `${uid}.vcf`;
    await check(await cl.createVCard({ addressBook: book, vCardString: writeVCard(f, { uid }), filename }));
    const href = new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString();
    storeContacts(c.id, await cl.fetchVCards({ addressBook: book, objectUrls: [href] }), false);
    return one<{ id: number }>("SELECT id FROM dav_contacts WHERE collection_id = ? AND (uid = ? OR href = ?)", c.id, uid, href)?.id ?? 0;
  } catch (e) {
    clients.delete(`${s.id}:carddav`);
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

export async function deleteContact(id: number) {
  const row = one<{ collection_id: number; href: string; etag: string }>("SELECT collection_id, href, etag FROM dav_contacts WHERE id = ?", id);
  if (!row) throw new DavError("not_found", 404);
  const { s } = sourceOf(row.collection_id);
  const cl = await client(s, s.carddav_url, "carddav");
  try {
    const res = await cl.deleteVCard({ vCard: { url: row.href, etag: row.etag } });
    if (res.status !== 404) await check(res);
    run("DELETE FROM dav_contacts WHERE id = ?", id);
  } catch (e) {
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

/** Moves a contact to another address book (create there, then delete here). */
export async function moveContact(id: number, toCollection: number) {
  const row = one<{ collection_id: number; data: string }>("SELECT collection_id, data FROM dav_contacts WHERE id = ?", id);
  if (!row) throw new DavError("not_found", 404);
  if (row.collection_id === toCollection) return id;
  const nid = await saveContact(toCollection, parseVCard(row.data).fields);
  await deleteContact(id);
  return nid;
}

async function refreshEvent(cl: Client, c: CollectionRow, href: string) {
  storeEvents(c.id, await cl.fetchCalendarObjects({ calendar: { url: c.url } as DAVCalendar, objectUrls: [href], filters: ALL_OBJECTS }), false);
}

export async function createEvent(collectionId: number, i: EventInput) {
  const { c, s } = sourceOf(collectionId);
  const cl = await client(s, s.caldav_url, "caldav");
  const uid = newUid();
  const filename = `${uid}.ics`;
  try {
    await check(await cl.createCalendarObject({ calendar: { url: c.url } as DAVCalendar, iCalString: newEventObject(uid, i), filename }));
    const href = new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString();
    await refreshEvent(cl, c, href);
    return one<{ id: number }>("SELECT id FROM dav_events WHERE collection_id = ? AND (uid = ? OR href = ?)", c.id, uid, href)?.id ?? 0;
  } catch (e) {
    clients.delete(`${s.id}:caldav`);
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

export async function updateEvent(id: number, i: EventInput, occurrenceStart?: number, toCollection?: number) {
  const row = one<{ collection_id: number; href: string; etag: string; data: string }>("SELECT collection_id, href, etag, data FROM dav_events WHERE id = ?", id);
  if (!row) throw new DavError("not_found", 404);
  const data = updateEventObject(row.data, i, occurrenceStart);
  if (toCollection && toCollection !== row.collection_id) {
    // Another calendar: write it there under the same UID, then remove it here.
    const { c, s } = sourceOf(toCollection);
    const cl = await client(s, s.caldav_url, "caldav");
    const filename = `${crypto.randomUUID().toUpperCase()}.ics`;
    try {
      await check(await cl.createCalendarObject({ calendar: { url: c.url } as DAVCalendar, iCalString: data, filename }));
      await refreshEvent(cl, c, new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString());
    } catch (e) {
      throw davFail(e);
    }
    await deleteEvent(id);
    return;
  }
  const { c, s } = sourceOf(row.collection_id);
  const cl = await client(s, s.caldav_url, "caldav");
  try {
    await check(await cl.updateCalendarObject({ calendarObject: { url: row.href, etag: row.etag, data } }));
    await refreshEvent(cl, c, row.href);
  } catch (e) {
    clients.delete(`${s.id}:caldav`);
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

export async function deleteEvent(id: number, rid?: string) {
  const row = one<{ collection_id: number; href: string; etag: string; data: string }>("SELECT collection_id, href, etag, data FROM dav_events WHERE id = ?", id);
  if (!row) throw new DavError("not_found", 404);
  const { c, s } = sourceOf(row.collection_id);
  const cl = await client(s, s.caldav_url, "caldav");
  try {
    if (rid) {
      await check(await cl.updateCalendarObject({ calendarObject: { url: row.href, etag: row.etag, data: excludeOccurrence(row.data, rid) } }));
      await refreshEvent(cl, c, row.href);
    } else {
      const res = await cl.deleteCalendarObject({ calendarObject: { url: row.href, etag: row.etag } });
      if (res.status !== 404) await check(res);
      run("DELETE FROM dav_events WHERE id = ?", id);
    }
  } catch (e) {
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

/** Stores a ready calendar object (an accepted invitation): replaces the one with the same UID in that calendar, else creates it. */
export async function putRawEvent(collectionId: number, uid: string, ics: string) {
  const { c, s } = sourceOf(collectionId);
  const cl = await client(s, s.caldav_url, "caldav");
  const existing = one<{ href: string; etag: string }>("SELECT href, etag FROM dav_events WHERE collection_id = ? AND uid = ?", c.id, uid);
  try {
    if (existing) {
      await check(await cl.updateCalendarObject({ calendarObject: { url: existing.href, etag: existing.etag, data: ics } }));
      await refreshEvent(cl, c, existing.href);
    } else {
      const filename = `${uid.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || newUid()}.ics`;
      await check(await cl.createCalendarObject({ calendar: { url: c.url } as DAVCalendar, iCalString: ics, filename }));
      await refreshEvent(cl, c, new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString());
    }
  } catch (e) {
    clients.delete(`${s.id}:caldav`);
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

// ---- tasks ------------------------------------------------------------------------------------

export async function createTodo(collectionId: number, i: TodoInput) {
  const { c, s } = sourceOf(collectionId);
  const cl = await client(s, s.caldav_url, "caldav");
  const uid = newUid();
  const filename = `${uid}.ics`;
  try {
    await check(await cl.createCalendarObject({ calendar: { url: c.url } as DAVCalendar, iCalString: newTodoObject(uid, i), filename }));
    await refreshEvent(cl, c, new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString());
    return one<{ id: number }>("SELECT id FROM dav_todos WHERE collection_id = ? AND uid = ?", c.id, uid)?.id ?? 0;
  } catch (e) {
    clients.delete(`${s.id}:caldav`);
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

export async function updateTodo(id: number, i: Partial<TodoInput>, toCollection?: number) {
  const row = one<{ collection_id: number; href: string; etag: string; data: string }>("SELECT collection_id, href, etag, data FROM dav_todos WHERE id = ?", id);
  if (!row) throw new DavError("not_found", 404);
  const data = updateTodoObject(row.data, i);
  if (toCollection && toCollection !== row.collection_id) {
    const { c, s } = sourceOf(toCollection);
    const cl = await client(s, s.caldav_url, "caldav");
    const filename = `${newUid()}.ics`;
    try {
      await check(await cl.createCalendarObject({ calendar: { url: c.url } as DAVCalendar, iCalString: data, filename }));
      await refreshEvent(cl, c, new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString());
    } catch (e) {
      throw davFail(e);
    }
    await deleteTodo(id);
    return;
  }
  const { c, s } = sourceOf(row.collection_id);
  const cl = await client(s, s.caldav_url, "caldav");
  try {
    await check(await cl.updateCalendarObject({ calendarObject: { url: row.href, etag: row.etag, data } }));
    await refreshEvent(cl, c, row.href);
  } catch (e) {
    clients.delete(`${s.id}:caldav`);
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}

export async function deleteTodo(id: number) {
  const row = one<{ collection_id: number; href: string; etag: string }>("SELECT collection_id, href, etag FROM dav_todos WHERE id = ?", id);
  if (!row) throw new DavError("not_found", 404);
  const { s } = sourceOf(row.collection_id);
  const cl = await client(s, s.caldav_url, "caldav");
  try {
    const res = await cl.deleteCalendarObject({ calendarObject: { url: row.href, etag: row.etag } });
    if (res.status !== 404) await check(res);
    run("DELETE FROM dav_todos WHERE id = ?", id);
  } catch (e) {
    throw davFail(e);
  } finally {
    changed(s.user_id);
  }
}
