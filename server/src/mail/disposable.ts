// Disposable addresses right inside Photon. The addresses come from the free service mail.tm (open API, no account needed);
// each address becomes a small mailbox of its own, Photon polls it and shows its mails like normal ones. Receiving only.
import crypto from "node:crypto";
import { all, now, one, run } from "../db.js";
import { MailError, readSecret, sealSecret, type AccountRow } from "./credentials.js";
import { emit, foreign, searchIndex, type BodyRow, type NewMail } from "./sync.js";
import { htmlToText, previewFrom } from "./text.js";

const API = process.env.PHOTON_DISPOSABLE_API || "https://api.mail.tm";
const running = new Map<number, { token: string | null; timer?: NodeJS.Timeout; state: string; error: string }>();
let viewers: () => number = () => 0;
export function setViewers(fn: () => number) {
  viewers = fn;
}

type Json = Record<string, unknown>;
async function call(p: string, o: { method?: string; data?: unknown; token?: string } = {}): Promise<Json> {
  const r = await fetch(API + p, {
    method: o.method || "GET",
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: "application/json",
      ...(o.data ? { "Content-Type": "application/json" } : {}),
      ...(o.token ? { Authorization: "Bearer " + o.token } : {}),
    },
    body: o.data ? JSON.stringify(o.data) : undefined,
  });
  if (r.status === 204) return {};
  const j = (await r.json().catch(() => ({}))) as Json;
  if (!r.ok) throw Object.assign(new Error(String(j.detail || j.message || `HTTP ${r.status}`)), { status: r.status });
  return j;
}
const members = (j: Json | Json[]) => (Array.isArray(j) ? j : ((j["hydra:member"] as Json[]) || []));

const WORD_A = ["quiet", "blue", "swift", "small", "wild", "red", "clever", "silent", "bright", "fast", "green", "light"];
const WORD_B = ["fox", "badger", "falcon", "otter", "hedgehog", "beaver", "lynx", "raven", "hare", "whale", "crane", "woodpecker"];
const randomName = () => `${WORD_A[crypto.randomInt(WORD_A.length)]}-${WORD_B[crypto.randomInt(WORD_B.length)]}-${crypto.randomInt(100, 9999)}`;

export async function create(userId: string, wish: string, area: "private" | "work") {
  if ((one<{ n: number }>("SELECT count(*) AS n FROM accounts WHERE user_id = ? AND provider = 'disposable'", userId)?.n ?? 0) >= 20)
    throw new MailError("too_many_disposable", 400);
  const domains = members(await call("/domains")).filter((d) => d.isActive !== false);
  if (!domains.length) throw new MailError("disposable_unavailable", 502);
  const name = String(wish || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40);
  const password = crypto.randomBytes(18).toString("base64url");
  let acc: Json | null = null;
  let email = "";
  for (let n = 0; n < 4 && !acc; n++) {
    email = `${n === 0 && name ? name : name ? `${name}-${crypto.randomInt(10, 999)}` : randomName()}@${String(domains[0].domain)}`;
    try {
      acc = await call("/accounts", { method: "POST", data: { address: email, password } });
    } catch (e) {
      const st = (e as { status?: number }).status;
      if (st !== 422 || n === 3) throw st === 422 ? new MailError("name_taken", 409) : new MailError("disposable_unavailable", 502);
    }
  }
  const pos = (one<{ n: number }>("SELECT count(*) AS n FROM accounts WHERE user_id = ?", userId)?.n ?? 0) + 100;
  const r = run(
    `INSERT INTO accounts (user_id, email, label, color, provider, area, username, secret_enc, position, created_at)
     VALUES (?, ?, 'Disposable', '#8e8e93', 'disposable', ?, ?, ?, ?, ?)`,
    userId, email, area, String(acc!.id), sealSecret({ kind: "password", password }), pos, now(),
  );
  const id = Number(r.lastInsertRowid);
  run("INSERT INTO folders (account_id, path, name, role, complete) VALUES (?, 'INBOX', 'INBOX', 'inbox', 1)", id);
  start(id);
  return { id, email };
}

const acct = (id: number) => one<AccountRow>("SELECT * FROM accounts WHERE id = ?", id);

async function token(id: number, renew = false) {
  const z = running.get(id);
  if (z?.token && !renew) return z.token;
  const a = acct(id)!;
  const s = readSecret(a);
  const t = await call("/token", { method: "POST", data: { address: a.email, password: s.kind === "password" ? s.password : "" } });
  if (z) z.token = String(t.token);
  return String(t.token);
}
async function withToken<T>(id: number, fn: (t: string) => Promise<T>) {
  try {
    return await fn(await token(id));
  } catch (e) {
    if ((e as { status?: number }).status !== 401) throw e;
    return fn(await token(id, true));
  }
}

async function poll(id: number) {
  const z = running.get(id);
  const a = acct(id);
  if (!z || !a) return;
  const folder = one<{ id: number }>("SELECT id FROM folders WHERE account_id = ? AND role = 'inbox'", id);
  if (!folder) return;
  try {
    const mails = members(await withToken(id, (t) => call("/messages?page=1", { token: t }))).reverse();
    const fresh: NewMail[] = [];
    for (const m of mails) {
      const msgid = `<${String(m.id)}@disposable>`;
      if (one("SELECT 1 FROM messages WHERE account_id = ? AND msgid = ?", id, msgid)) continue;
      const full = await withToken(id, (t) => call("/messages/" + String(m.id), { token: t }));
      const html = Array.isArray(full.html) ? (full.html as string[]).join("\n") : String(full.html || "");
      const text = String(full.text || "") || htmlToText(html);
      const preview = previewFrom(text) || String(m.intro || "");
      const atts = ((full.attachments as Json[]) || []).map((x) => ({
        part: String(x.id), name: String(x.filename || "attachment"), type: String(x.contentType || "application/octet-stream"),
        size: Math.round((Number(x.size) || 0) * 1024 / 0.74), cid: "", url: String(x.downloadUrl || ""),
      }));
      const uid = (one<{ u: number | null }>("SELECT max(uid) AS u FROM messages WHERE folder_id = ?", folder.id)?.u || 0) + 1;
      const date = new Date(String(m.createdAt || "")).getTime() || now();
      const from = (m.from || {}) as { name?: string; address?: string };
      const to = ((m.to as { name?: string; address?: string }[]) || []).map((x) => ({ name: x.name || "", address: String(x.address || "").toLowerCase() }));
      const r = run(
        `INSERT INTO messages (account_id, folder_id, uid, msgid, subject, from_name, from_addr, to_json, date, seen, size, preview, has_attachments, thread, structure)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
        id, folder.id, uid, msgid, String(m.subject || ""), from.name || "", String(from.address || "").toLowerCase(), JSON.stringify(to), date,
        m.seen ? 1 : 0, Number(m.size) || 0, preview, atts.length ? 1 : 0, msgid,
      );
      const mid = Number(r.lastInsertRowid);
      run(
        "INSERT OR REPLACE INTO bodies (message_id, text, html, attachments, headers, fetched_at) VALUES (?, ?, ?, ?, ?, ?)",
        mid, text, html, JSON.stringify(atts), JSON.stringify({ remote: String(m.id) }), now(),
      );
      searchIndex(mid, String(m.subject || ""), `${from.name || ""} ${from.address || ""}`, text);
      fresh.push({ id: mid, from: String(from.address || "").toLowerCase(), fromName: from.name || "", subject: String(m.subject || ""), preview, seen: !!m.seen, date, category: "", list: false, thread: msgid });
    }
    run(
      "UPDATE folders SET synced_at = ?, total = (SELECT count(*) FROM messages WHERE folder_id = ?), unread = (SELECT count(*) FROM messages WHERE folder_id = ? AND seen = 0) WHERE id = ?",
      now(), folder.id, folder.id, folder.id,
    );
    const before = z.state;
    z.state = "ready";
    z.error = "";
    if (fresh.length) {
      emit({ type: "messages", userId: a.user_id, accountId: id, folderId: folder.id });
      emit({ type: "new", userId: a.user_id, accountId: id, folderId: folder.id, mails: fresh });
    } else if (before !== "ready") emit({ type: "account", userId: a.user_id, accountId: id });
  } catch (e) {
    const st = (e as { status?: number }).status;
    if (st === 401 || st === 404) {
      z.state = "error";
      z.error = "disposable_gone";
    } else if (st !== 429 && z.state !== "ready") {
      z.state = "error";
      z.error = "mail_unreachable";
    }
  }
}

function plan(id: number) {
  const z = running.get(id);
  const a = acct(id);
  if (!z) return;
  if (!a) return stop(id);
  // Freshly created or the app is open: every 12 s, otherwise every 2 minutes.
  const ms = now() - a.created_at < 30 * 60000 || viewers() > 0 ? 12000 : 120000;
  z.timer = setTimeout(() => void poll(id).then(() => plan(id)), ms);
}

function start(id: number) {
  stop(id);
  running.set(id, { token: null, state: "connecting", error: "" });
  void poll(id).then(() => plan(id));
}
function stop(id: number) {
  const z = running.get(id);
  if (z) clearTimeout(z.timer);
  running.delete(id);
}

const remoteId = (messageId: number) => {
  try {
    return (JSON.parse(one<{ headers: string }>("SELECT headers FROM bodies WHERE message_id = ?", messageId)?.headers || "{}") as { remote?: string }).remote;
  } catch {
    return undefined;
  }
};

foreign.disposable = {
  start,
  stop,
  state: (id) => {
    const z = running.get(id);
    return z ? { state: z.state, error: z.error, push: z.state === "ready" } : { state: "off", error: "", push: false };
  },
  now: (id) => poll(id),
  async markSeen(accountId, ids, on) {
    if (!on) return;
    for (const id of ids) {
      const r = remoteId(id);
      if (r) void withToken(accountId, (t) => call("/messages/" + r, { method: "PATCH", token: t, data: { seen: true } })).catch(() => undefined);
    }
  },
  async remove(accountId, ids) {
    for (const id of ids) {
      const r = remoteId(id);
      run("DELETE FROM messages WHERE id = ?", id);
      if (r) void withToken(accountId, (t) => call("/messages/" + r, { method: "DELETE", token: t })).catch(() => undefined);
    }
    for (const f of all<{ id: number }>("SELECT id FROM folders WHERE account_id = ?", accountId))
      run("UPDATE folders SET total = (SELECT count(*) FROM messages WHERE folder_id = ?), unread = (SELECT count(*) FROM messages WHERE folder_id = ? AND seen = 0) WHERE id = ?", f.id, f.id, f.id);
  },
  async body(_accountId, id) {
    const b = one<BodyRow>("SELECT * FROM bodies WHERE message_id = ?", id);
    if (!b) throw new MailError("not_found", 404);
    return b;
  },
  async part(accountId, id, part) {
    const list = JSON.parse(one<{ attachments: string }>("SELECT attachments FROM bodies WHERE message_id = ?", id)?.attachments || "[]") as { part: string; url?: string }[];
    const x = list.find((a) => a.part === part);
    if (!x?.url) throw new MailError("not_found", 404);
    const r = await withToken(accountId, (t) =>
      fetch(API + x.url, { headers: { Authorization: "Bearer " + t }, signal: AbortSignal.timeout(30000) }).then((res) => {
        if (!res.ok) throw Object.assign(new Error("download"), { status: res.status });
        return res;
      }),
    );
    return Buffer.from(await r.arrayBuffer());
  },
  async dispose(accountId) {
    const a = acct(accountId);
    if (a) await withToken(accountId, (t) => call("/accounts/" + a.username, { method: "DELETE", token: t })).catch(() => undefined);
    stop(accountId);
  },
};
