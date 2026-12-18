// Paperless-ngx: send mail attachments (or a mail as PDF) into the document archive, and attach archived
// documents to new mails. One connection per user: the address of the Paperless and an API token (encrypted).
import { now, one, run } from "./db.js";
import { decrypt, encrypt } from "./crypto.js";

export class PaperlessError extends Error {
  constructor(public code: string, public status: 400 | 401 | 404 | 413 | 502 = 502, detail?: string) {
    super(detail ?? code);
  }
}

export interface PaperlessConfig {
  /** Tags every new document gets (ids in Paperless). */
  tags: number[];
  correspondent: number | null;
  documentType: number | null;
  /** Use the mail's date as the document date (otherwise Paperless reads it from the content). */
  mailDate: boolean;
}
const DEFAULTS: PaperlessConfig = { tags: [], correspondent: null, documentType: null, mailDate: false };

interface Row {
  user_id: string;
  url: string;
  secret_enc: string;
  config: string;
}

export function cleanUrl(u: string) {
  let v = u.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
  // People paste the address of a page or of the API: keep the base.
  v = v.replace(/\/(api|dashboard|documents)(\/.*)?$/, "");
  try {
    new URL(v);
  } catch {
    throw new PaperlessError("invalid_url", 400);
  }
  return v;
}

function row(userId: string) {
  return one<Row>("SELECT * FROM paperless_settings WHERE user_id = ?", userId);
}

function conn(userId: string) {
  const r = row(userId);
  if (!r) throw new PaperlessError("paperless_missing", 400);
  return { url: r.url, token: decrypt<{ token: string }>(r.secret_enc).token, config: { ...DEFAULTS, ...(JSON.parse(r.config || "{}") as Partial<PaperlessConfig>) } };
}

export function settings(userId: string) {
  const r = row(userId);
  if (!r) return { configured: false as const, url: "", config: DEFAULTS };
  const token = decrypt<{ token: string }>(r.secret_enc).token;
  return { configured: true as const, url: r.url, tokenHint: `…${token.slice(-4)}`, config: { ...DEFAULTS, ...(JSON.parse(r.config || "{}") as Partial<PaperlessConfig>) } };
}

type Conn = { url: string; token: string };

async function call(c: Conn, path: string, init: { method?: string; body?: BodyInit; timeout?: number } = {}) {
  let r: Response;
  try {
    r = await fetch(`${c.url}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: `Token ${c.token}`, Accept: "application/json" },
      body: init.body,
      signal: AbortSignal.timeout(init.timeout ?? 30000),
      redirect: "follow",
    });
  } catch (e) {
    throw new PaperlessError("paperless_unreachable", 502, (e as Error).message);
  }
  if (r.status === 401 || r.status === 403) throw new PaperlessError("paperless_auth", 401, `HTTP ${r.status}`);
  if (r.status === 404) throw new PaperlessError("paperless_not_found", 404, `HTTP 404 ${path}`);
  if (r.status === 413) throw new PaperlessError("attachment_too_large", 413);
  if (!r.ok) throw new PaperlessError("paperless_failed", 502, `HTTP ${r.status} ${(await r.text().catch(() => "")).slice(0, 200)}`);
  return r;
}

async function json<T>(c: Conn, path: string) {
  const r = await call(c, path);
  const ct = r.headers.get("content-type") || "";
  // A login page or a proxy answer instead of the API: the address is not the Paperless itself.
  if (!ct.includes("json")) throw new PaperlessError("paperless_not_found", 404, `no JSON from ${path}`);
  return (await r.json()) as T;
}

/** Checks address and token; answers with the number of documents. */
export async function test(url: string, token: string) {
  const c = { url: cleanUrl(url), token: token.trim() };
  const d = await json<{ count?: number }>(c, "/api/documents/?page_size=1&fields=id");
  if (typeof d.count !== "number") throw new PaperlessError("paperless_not_found", 404, "no document list");
  return { url: c.url, documents: d.count };
}

export async function testStored(userId: string) {
  const c = conn(userId);
  meta.delete(userId);
  return test(c.url, c.token);
}

export async function save(userId: string, patch: { url?: string; token?: string; config?: Partial<PaperlessConfig> }) {
  const r = row(userId);
  const current = r ? conn(userId) : null;
  const url = patch.url ? cleanUrl(patch.url) : current?.url;
  const token = patch.token?.trim() || current?.token;
  if (!url || !token) throw new PaperlessError("invalid", 400);
  if (patch.url || patch.token) await test(url, token);
  const config = { ...(current?.config ?? DEFAULTS), ...patch.config };
  run(
    `INSERT INTO paperless_settings (user_id, url, secret_enc, config, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET url = excluded.url, secret_enc = excluded.secret_enc, config = excluded.config, updated_at = excluded.updated_at`,
    userId, url, encrypt({ token }), JSON.stringify(config), now(),
  );
  meta.delete(userId);
  return settings(userId);
}

export function remove(userId: string) {
  run("DELETE FROM paperless_settings WHERE user_id = ?", userId);
  meta.delete(userId);
}

// ---- tags, correspondents, document types ---------------------------------------------------

export interface Named {
  id: number;
  name: string;
  color?: string;
}
export interface Meta {
  tags: Named[];
  correspondents: Named[];
  documentTypes: Named[];
}
const meta = new Map<string, { at: number; value: Meta }>();

async function allOf(c: Conn, path: string) {
  const out: Named[] = [];
  for (let page = 1; page <= 30; page++) {
    const d = await json<{ results: { id: number; name: string; color?: string }[]; next: string | null }>(c, `${path}?page_size=500&page=${page}&ordering=name`);
    for (const x of d.results ?? []) out.push({ id: x.id, name: x.name, ...(x.color ? { color: x.color } : {}) });
    if (!d.next) break;
  }
  return out;
}

export async function lists(userId: string, fresh = false): Promise<Meta> {
  const m = meta.get(userId);
  if (m && !fresh && Date.now() - m.at < 5 * 60000) return m.value;
  const c = conn(userId);
  const [tags, correspondents, documentTypes] = await Promise.all([allOf(c, "/api/tags/"), allOf(c, "/api/correspondents/"), allOf(c, "/api/document_types/")]);
  const value = { tags, correspondents, documentTypes };
  meta.set(userId, { at: Date.now(), value });
  return value;
}

// ---- upload ---------------------------------------------------------------------------------

export interface UploadOptions {
  title?: string;
  /** YYYY-MM-DD */
  created?: string;
  tags?: number[];
  correspondent?: number | null;
  documentType?: number | null;
}

/** Hands a file to Paperless; it is processed in the background (the answer is a task id). */
export async function upload(userId: string, file: { data: Buffer | Uint8Array; name: string; type: string }, o: UploadOptions) {
  const c = conn(userId);
  const form = new FormData();
  form.append("document", new Blob([file.data as BlobPart], { type: file.type || "application/octet-stream" }), file.name.replace(/[\\/]+/g, "_") || "dokument");
  if (o.title?.trim()) form.append("title", o.title.trim().slice(0, 128));
  if (o.created && /^\d{4}-\d{2}-\d{2}$/.test(o.created)) form.append("created", o.created);
  for (const t of o.tags ?? []) form.append("tags", String(t));
  if (o.correspondent) form.append("correspondent", String(o.correspondent));
  if (o.documentType) form.append("document_type", String(o.documentType));
  const r = await call(c, "/api/documents/post_document/", { method: "POST", body: form, timeout: 300000 });
  const task = String(await r.json().catch(() => "")).replace(/"/g, "");
  return { task };
}

export type TaskState = { state: "pending" } | { state: "done"; documentId: number | null; url: string | null } | { state: "failed"; message: string };

export async function task(userId: string, id: string): Promise<TaskState> {
  const c = conn(userId);
  const d = await json<{ status: string; result?: string | null; related_document?: string | number | null }[]>(c, `/api/tasks/?task_id=${encodeURIComponent(id)}`);
  const t = Array.isArray(d) ? d[0] : undefined;
  if (!t || ["PENDING", "STARTED", "RECEIVED", "RETRY"].includes(t.status)) return { state: "pending" };
  if (t.status === "SUCCESS") {
    const doc = Number(t.related_document) || Number(/(\d+)\s*$/.exec(t.result ?? "")?.[1]) || null;
    return { state: "done", documentId: doc, url: doc ? `${c.url}/documents/${doc}/details` : null };
  }
  // Paperless says e.g. "Not consuming x.pdf: It is a duplicate of y (#12)".
  return { state: "failed", message: String(t.result ?? t.status).replace(/^[^:]*?: /, "").slice(0, 300) };
}

// ---- search and download (attach archived documents) ---------------------------------------------

export interface Doc {
  id: number;
  title: string;
  created: string;
  fileName: string;
  correspondent: number | null;
  url: string;
}

export async function search(userId: string, q: string): Promise<Doc[]> {
  const c = conn(userId);
  const fields = "fields=id,title,created,created_date,original_file_name,correspondent";
  const path = q.trim()
    ? `/api/documents/?query=${encodeURIComponent(q.trim())}&page_size=30&${fields}`
    : `/api/documents/?ordering=-added&page_size=30&${fields}`;
  const d = await json<{ results: { id: number; title: string; created?: string; created_date?: string; original_file_name?: string; correspondent?: number | null }[] }>(c, path);
  return (d.results ?? []).map((x) => ({
    id: x.id,
    title: x.title,
    created: (x.created_date || x.created || "").slice(0, 10),
    fileName: x.original_file_name || `${x.title}.pdf`,
    correspondent: x.correspondent ?? null,
    url: `${c.url}/documents/${x.id}/details`,
  }));
}

/** The original file of a document (as it went in), for attaching. */
export async function download(userId: string, id: number) {
  const c = conn(userId);
  const info = await json<{ title: string; original_file_name?: string; archived_file_name?: string | null }>(c, `/api/documents/${id}/`);
  const r = await call(c, `/api/documents/${id}/download/?original=true`, { timeout: 120000 });
  const ext = /\.[a-z0-9]{1,6}$/i.exec(info.original_file_name || "")?.[0] ?? ".pdf";
  const name = info.title ? `${info.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").slice(0, 120)}${info.title.toLowerCase().endsWith(ext.toLowerCase()) ? "" : ext}` : info.original_file_name || `dokument-${id}${ext}`;
  return { body: r.body!, type: r.headers.get("content-type") || "application/octet-stream", name };
}
