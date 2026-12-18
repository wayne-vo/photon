// Nextcloud files (WebDAV + sharing API): browse folders, attach a file, send a share link, store mails and attachments.
// Uses a Nextcloud source from "Contacts & calendars" (its app password) – also one added as a generic DAV server
// with a …/remote.php/dav link, or one added for files only.
import { all, one } from "../db.js";
import { encrypt } from "../crypto.js";
import { credentials, DavError, nextcloudUrl, type SourceRow } from "./sync.js";

export interface Entry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  type: string;
  modified: number;
}

const roots = new Map<number, string>();

/** Which sources can serve files: Nextcloud, or any DAV source whose link points into a Nextcloud. */
export const CAPABLE = "(kind = 'nextcloud' OR carddav_url LIKE '%/remote.php/%' OR caldav_url LIKE '%/remote.php/%')";
export const capable = (s: Pick<SourceRow, "kind" | "carddav_url" | "caldav_url">) =>
  s.kind === "nextcloud" || /\/remote\.php\//.test(s.carddav_url) || /\/remote\.php\//.test(s.caldav_url);

/** The user's Nextcloud sources switched on for files. */
export function sources(userId: string) {
  return all<{ id: number; label: string }>(`SELECT id, label FROM dav_sources WHERE user_id = ? AND files = 1 AND ${CAPABLE} ORDER BY created_at`, userId);
}

function source(userId: string, id: number) {
  const s = one<SourceRow>(`SELECT * FROM dav_sources WHERE id = ? AND user_id = ? AND ${CAPABLE}`, id, userId);
  if (!s) throw new DavError("not_found", 404);
  return s;
}

export const forgetRoot = (id: number) => roots.delete(id);

function auth(s: SourceRow) {
  const c = credentials(s);
  return "Basic " + Buffer.from(`${c.username}:${c.password}`).toString("base64");
}

/** The Nextcloud itself ("https://cloud.example.com" or with a sub path), whatever DAV link the source has. */
const base = (s: Pick<SourceRow, "carddav_url" | "caldav_url">) => (s.carddav_url || s.caldav_url).replace(/\/remote\.php\/(dav|webdav)(\/.*)?$/, "").replace(/\/+$/, "");

async function req(s: SourceRow, method: string, url: string, init: { headers?: Record<string, string>; body?: BodyInit; timeout?: number } = {}) {
  let r: Response;
  try {
    r = await fetch(url, { method, headers: { Authorization: auth(s), ...init.headers }, body: init.body, signal: AbortSignal.timeout(init.timeout ?? 30000), redirect: "follow" });
  } catch (e) {
    throw new DavError("dav_unreachable", 502, (e as Error).message);
  }
  if (r.status === 401 || r.status === 403) throw new DavError("dav_auth", 401, `HTTP ${r.status}`);
  if (r.status === 404) throw new DavError("not_found", 404);
  if (r.status === 507) throw new DavError("cloud_full", 400);
  if (!r.ok && r.status !== 207) throw new DavError("dav_failed", 502, `HTTP ${r.status}`);
  return r;
}

/** The user's files folder: the login name can differ from the user id (e-mail logins), so ask the server. */
async function root(s: SourceRow) {
  const cached = roots.get(s.id);
  if (cached) return cached;
  const r = await req(s, "PROPFIND", `${base(s)}/remote.php/dav/`, {
    headers: { Depth: "0", "Content-Type": "application/xml" },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>',
  });
  const xml = await r.text();
  const uid = /principals\/users\/([^/<]+)\/?</.exec(xml)?.[1];
  if (!uid) throw new DavError("dav_failed", 502, "no principal (not a Nextcloud?)");
  const url = `${base(s)}/remote.php/dav/files/${uid}`;
  roots.set(s.id, url);
  return url;
}

const safeDecode = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};
const encPath = (p: string) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const tag = (xml: string, name: string) => new RegExp(`<[a-z]*:?${name}[^>]*>([\\s\\S]*?)</[a-z]*:?${name}>`, "i").exec(xml)?.[1] ?? "";

export async function list(userId: string, sourceId: number, path: string): Promise<Entry[]> {
  const s = source(userId, sourceId);
  const r0 = await root(s);
  const url = `${r0}/${encPath(path)}${path && !path.endsWith("/") ? "/" : ""}`;
  const r = await req(s, "PROPFIND", url, {
    headers: { Depth: "1", "Content-Type": "application/xml" },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getcontenttype/><d:getlastmodified/></d:prop></d:propfind>',
  });
  const xml = await r.text();
  // Hrefs come percent-encoded; the root may hold an encoded user name (e-mail logins): compare decoded.
  const rootPath = safeDecode(new URL(r0).pathname).replace(/\/+$/, "");
  const out: Entry[] = [];
  for (const resp of xml.split(/<[a-z]*:?response[\s>]/i).slice(1)) {
    const href = safeDecode(tag(resp, "href").replace(/^https?:\/\/[^/]+/i, ""));
    const rel = href.startsWith(rootPath) ? href.slice(rootPath.length).replace(/^\/+|\/+$/g, "") : href;
    if (rel === path.replace(/^\/+|\/+$/g, "")) continue; // the folder itself
    const dir = /<[a-z]*:?collection\s*\/>/i.test(tag(resp, "resourcetype"));
    out.push({
      name: rel.split("/").pop() || rel,
      path: rel,
      dir,
      size: Number(tag(resp, "getcontentlength")) || 0,
      type: tag(resp, "getcontenttype") || (dir ? "" : "application/octet-stream"),
      modified: Date.parse(tag(resp, "getlastmodified")) || 0,
    });
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "de"));
}

export async function download(userId: string, sourceId: number, path: string) {
  const s = source(userId, sourceId);
  const r = await req(s, "GET", `${await root(s)}/${encPath(path)}`, { timeout: 120000 });
  return { body: r.body!, type: r.headers.get("content-type") || "application/octet-stream", name: path.split("/").pop() || "datei" };
}

async function ensureFolder(s: SourceRow, path: string) {
  const r0 = await root(s);
  let cur = "";
  for (const part of path.split("/").filter(Boolean)) {
    cur += `/${encodeURIComponent(part)}`;
    const r = await fetch(`${r0}${cur}/`, { method: "MKCOL", headers: { Authorization: auth(s) }, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (r && (r.status === 401 || r.status === 403)) throw new DavError("dav_auth", 401);
    // 201 created, 405 already there.
  }
}

/** Stores bytes in a folder; an existing name gets " (2)", " (3)" … */
export async function put(userId: string, sourceId: number, folder: string, name: string, data: Buffer | Uint8Array, type = "application/octet-stream") {
  const s = source(userId, sourceId);
  await ensureFolder(s, folder);
  const r0 = await root(s);
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 180) || "datei";
  const dot = clean.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ""];
  for (let i = 1; i < 50; i++) {
    const n = i === 1 ? clean : `${stem} (${i})${ext}`;
    const path = `${folder.replace(/^\/+|\/+$/g, "")}/${n}`.replace(/^\//, "");
    const r = await fetch(`${r0}/${encPath(path)}`, {
      method: "PUT",
      headers: { Authorization: auth(s), "Content-Type": type, "If-None-Match": "*" },
      body: data as BodyInit,
      signal: AbortSignal.timeout(300000),
    }).catch((e) => {
      throw new DavError("dav_unreachable", 502, (e as Error).message);
    });
    if (r.status === 412) continue; // exists
    if (r.status === 507) throw new DavError("cloud_full", 400);
    if (!r.ok) throw new DavError(r.status === 401 || r.status === 403 ? "dav_auth" : "dav_failed", r.status === 401 ? 401 : 502, `HTTP ${r.status}`);
    return path;
  }
  throw new DavError("dav_failed", 502, "name");
}

/** A public link (read-only). Optional expiry in days. */
export async function share(userId: string, sourceId: number, path: string, days?: number) {
  const s = source(userId, sourceId);
  const body = new URLSearchParams({ path: `/${path.replace(/^\/+/, "")}`, shareType: "3", permissions: "1" });
  if (days) body.set("expireDate", new Date(Date.now() + days * 864e5).toISOString().slice(0, 10));
  const r = await req(s, "POST", `${base(s)}/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json`, {
    headers: { "OCS-APIRequest": "true", "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  const j = (await r.json().catch(() => null)) as { ocs?: { data?: { url?: string } } } | null;
  const url = j?.ocs?.data?.url;
  if (!url) throw new DavError("dav_failed", 502, "no share url");
  return url;
}

/** Checks that files can be reached with this source (settings → "Test"). */
export async function check(userId: string, sourceId: number) {
  const s = source(userId, sourceId);
  forgetRoot(s.id);
  const entries = await list(userId, sourceId, "");
  return { ok: true, entries: entries.length, url: base(s) };
}

/** Checks a Nextcloud before it is stored for files only (no contacts, no calendars). */
export async function probe(url: string, username: string, password: string) {
  const dav = nextcloudUrl(url);
  const fake = { id: -Date.now(), kind: "nextcloud", carddav_url: dav, caldav_url: dav, account_id: null, username, secret_enc: encrypt({ password }) } as unknown as SourceRow;
  try {
    await root(fake);
  } finally {
    roots.delete(fake.id);
  }
  return dav;
}
