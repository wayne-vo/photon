// Sync with the IMAP servers: per mailbox one working connection and one waiting connection (IDLE on the inbox) = push.
// Photon keeps headers, previews and opened bodies cached; the truth stays on the mail server.
import { EventEmitter } from "node:events";
import { ImapFlow, type FetchMessageObject, type MessageStructureObject } from "imapflow";
import { simpleParser } from "mailparser";
import { all, now, one, run, tx } from "../db.js";
import { imapAuth, MailError, type AccountRow } from "./credentials.js";
import { decodePart, guessCategory, htmlToText, previewFrom } from "./text.js";

export interface NewMail {
  id: number;
  from: string;
  fromName: string;
  subject: string;
  preview: string;
  seen: boolean;
  date: number;
  category: string;
  list: boolean;
  thread: string;
}

export type MailEvent =
  | { type: "account"; userId: string; accountId: number }
  | { type: "messages"; userId: string; accountId: number; folderId?: number }
  | { type: "new"; userId: string; accountId: number; folderId: number; mails: NewMail[] }
  | { type: "sent" | "sendError"; userId: string; outboxId: number; error?: string }
  | { type: "dav"; userId: string };

/** Hook for mail rules: gets new inbox mails, returns the ones that should still be announced (push, banner). */
let newMailFilter: ((userId: string, accountId: number, mails: NewMail[]) => NewMail[]) | null = null;
export function setNewMailFilter(fn: typeof newMailFilter) {
  newMailFilter = fn;
}

export const events = new EventEmitter();
events.setMaxListeners(500);
export const emit = (e: MailEvent) => events.emit("mail", e);

export interface FolderRow {
  id: number;
  account_id: number;
  path: string;
  name: string;
  role: string;
  delimiter: string;
  uidvalidity: string;
  uidnext: number;
  total: number;
  unread: number;
  complete: number;
  synced_at: number;
  selectable: number;
  /** The one that is used when a mailbox has several folders with the same role. */
  main: number;
}

const FIRST_BATCH: Record<string, number> = { inbox: 1500, sent: 800, drafts: 300, archive: 500, "": 300, trash: 200, junk: 100 };
const LOAD_OLDER = 300;
const VIEWS = ["all", "flagged", "important"];

const SPECIAL: Record<string, string> = {
  "\\Inbox": "inbox", "\\Sent": "sent", "\\Drafts": "drafts", "\\Trash": "trash", "\\Junk": "junk", "\\Archive": "archive",
  "\\Flagged": "flagged", "\\All": "all", "\\Important": "important",
};
const NAMES: [RegExp, string][] = [
  [/^(inbox)$/i, "inbox"],
  [/^(sent|sent messages|sent items|sent mail|gesendet|gesendete (objekte|elemente|nachrichten))$/i, "sent"],
  [/^(drafts|entwürfe|entwuerfe)$/i, "drafts"],
  [/^(trash|deleted messages|deleted items|papierkorb|gelöschte (objekte|elemente))$/i, "trash"],
  [/^(junk|spam|junk-e-mail|junk e-mail|werbung)$/i, "junk"],
  [/^(archive|archiv)$/i, "archive"],
  [/^(all mail|alle nachrichten)$/i, "all"],
  [/^(starred)$/i, "flagged"],
];

/** Local servers (test servers, bridges on the same host) have their own certificates. */
export const localHost = (h: string) => !!process.env.PHOTON_TLS_LAX || ["127.0.0.1", "localhost", "::1"].includes(String(h));
const addr = (a?: { address?: string }) => String(a?.address || "").toLowerCase();
const addrList = (l?: { name?: string; address?: string }[]) => (l || []).map((a) => ({ name: a.name || "", address: addr(a) })).filter((a) => a.address);
function log(...t: unknown[]) {
  console.log("[photon]", ...t);
}

export function errorCode(e: unknown): string {
  const x = e as { responseText?: string; message?: string; authenticationFailed?: boolean; code?: string };
  if (x instanceof MailError) return x.code;
  const m = String(x?.responseText || x?.message || e || "");
  // Outlook.com switches sending from other mail apps off for many new accounts; receiving still works.
  if (/SmtpClientAuthentication is disabled/i.test(`${m} ${x?.message ?? ""} ${(e as { response?: string })?.response ?? ""}`)) return "smtp_disabled";
  if (x?.authenticationFailed || /auth|login|credentials|password/i.test(m)) return "mail_auth";
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return "mail_not_found";
  if (/ECONNREFUSED|ETIMEDOUT|timeout/i.test(m)) return "mail_unreachable";
  if (/certificate|self.signed/i.test(m)) return "mail_certificate";
  return "mail_failed";
}
export function errorDetail(e: unknown) {
  const x = e as { responseText?: string; message?: string };
  return String(x?.responseText || x?.message || e || "").slice(0, 300);
}

const account = (id: number) => one<AccountRow>("SELECT * FROM accounts WHERE id = ?", id);

/** All addresses of a user: mailbox addresses and their aliases. */
export function ownAddresses(userId: string) {
  const set = new Set<string>();
  for (const r of all<{ email: string }>("SELECT email FROM accounts WHERE user_id = ? UNION SELECT i.email FROM identities i JOIN accounts a ON a.id = i.account_id WHERE a.user_id = ?", userId, userId))
    set.add(r.email.toLowerCase());
  return set;
}

class Connection {
  state: "connecting" | "ready" | "error" = "connecting";
  error = "";
  worker: ImapFlow | null = null;
  idler: ImapFlow | null = null;
  queue: Promise<unknown> = Promise.resolve();
  scheduled = new Map<number, NodeJS.Timeout>();
  stopped = false;
  attempts = 0;
  timer?: NodeJS.Timeout;
  inboxTimer?: NodeJS.Timeout;
  restart?: NodeJS.Timeout;
  idleRestart?: NodeJS.Timeout;

  constructor(public id: number, public userId: string) {}

  account() {
    const a = account(this.id);
    if (!a) throw new MailError("not_found", 404);
    return a;
  }

  async client() {
    const a = this.account();
    const c = new ImapFlow({
      host: a.imap_host,
      port: a.imap_port,
      secure: !!a.imap_tls,
      auth: await imapAuth(a),
      logger: false,
      emitLogs: false,
      clientInfo: { name: "Photon" },
      connectionTimeout: 20000,
      greetingTimeout: 15000,
      socketTimeout: 6 * 60000,
      maxIdleTime: 4 * 60000,
      tls: { rejectUnauthorized: !localHost(a.imap_host) },
    });
    c.on("error", (e: Error) => log("IMAP error", this.id, e.message));
    return c;
  }

  /** Work runs one after another on one connection (folder locks). */
  enqueue<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const p = this.queue.then(async () => {
      if (this.stopped) throw new MailError("mailbox_disconnected", 409);
      await this.ensureConnected();
      return fn(this.worker!);
    });
    this.queue = p.catch(() => undefined);
    return p;
  }

  async ensureConnected() {
    if (this.worker?.usable) return;
    try {
      this.worker?.close();
    } catch {
      /* already closed */
    }
    try {
      this.worker = await this.client();
      await this.worker.connect();
      this.state = "ready";
      this.error = "";
      this.attempts = 0;
    } catch (e) {
      this.state = "error";
      this.error = errorCode(e);
      emit({ type: "account", userId: this.userId, accountId: this.id });
      throw e;
    }
  }

  async start() {
    try {
      await this.enqueue(async (c) => {
        await syncFolders(this, c);
        // Create missing standard folders (like Apple Mail), so Sent/Drafts/Trash always exist.
        let created = false;
        for (const [role, path] of [["sent", "Sent"], ["drafts", "Drafts"], ["trash", "Trash"]]) {
          if (!one("SELECT 1 FROM folders WHERE account_id = ? AND role = ?", this.id, role)) {
            try {
              await c.mailboxCreate(path);
              created = true;
            } catch {
              /* not allowed */
            }
          }
        }
        if (created) {
          await syncFolders(this, c);
          for (const [role, path] of [["sent", "Sent"], ["drafts", "Drafts"], ["trash", "Trash"]])
            run("UPDATE folders SET role = ? WHERE account_id = ? AND path = ? AND role = ''", role, this.id, path);
        }
      });
      emit({ type: "account", userId: this.userId, accountId: this.id });
      const inbox = roleFolder(this.id, "inbox");
      if (inbox) await this.enqueue((c) => syncMessages(this, c, inbox.id, { first: true }));
      void this.startIdle();
      for (const f of all<FolderRow>(
        `SELECT * FROM folders WHERE account_id = ? AND role NOT IN ('inbox','all','flagged','important') AND selectable = 1
         ORDER BY CASE role WHEN 'sent' THEN 0 WHEN 'drafts' THEN 1 WHEN 'archive' THEN 2 ELSE 3 END`,
        this.id,
      )) {
        await this.enqueue((c) => syncMessages(this, c, f.id, { first: true })).catch((e: Error) => log("folder", f.path, e.message));
      }
    } catch (e) {
      log("start", this.id, (e as Error).message);
      this.retryLater();
    }
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.round().catch(() => undefined), 120_000);
    // Some servers (iCloud) announce new mail over IDLE late or not at all: look into the inbox every minute too.
    clearInterval(this.inboxTimer);
    this.inboxTimer = setInterval(() => {
      const inbox = roleFolder(this.id, "inbox");
      if (inbox) this.schedule(inbox.id, 0);
    }, 60_000);
  }

  retryLater() {
    if (this.stopped) return;
    const ms = Math.min(15 * 60000, 15000 * 2 ** Math.min(this.attempts++, 6));
    clearTimeout(this.restart);
    this.restart = setTimeout(() => void this.start(), ms);
  }

  /** Push: a separate connection waits in the inbox (IDLE). New mail → sync right away. */
  async startIdle() {
    if (this.stopped) return;
    try {
      this.idler?.close();
    } catch {
      /* closed */
    }
    const inbox = roleFolder(this.id, "inbox");
    if (!inbox) return;
    const again = (ms: number) => {
      clearTimeout(this.idleRestart);
      this.idleRestart = setTimeout(() => void this.startIdle(), ms);
    };
    let c: ImapFlow;
    try {
      c = await this.client();
    } catch (e) {
      log("IDLE", this.id, (e as Error).message);
      return again(60000);
    }
    this.idler = c;
    c.on("exists", () => this.schedule(inbox.id, 300));
    c.on("expunge", () => this.schedule(inbox.id, 800));
    c.on("flags", (d: { uid?: number; flags?: Set<string> }) => {
      if (d.uid && d.flags) applyFlags(this.userId, this.id, inbox.id, d.uid, d.flags);
      else this.schedule(inbox.id, 800);
    });
    c.on("close", () => {
      if (!this.stopped && this.idler === c) again(20000);
    });
    try {
      await c.connect();
      await c.mailboxOpen(inbox.path, { readOnly: true });
    } catch (e) {
      log("IDLE", this.id, (e as Error).message);
      again(60000);
    }
  }

  schedule(folderId: number, ms = 500) {
    if (this.scheduled.has(folderId)) return;
    this.scheduled.set(
      folderId,
      setTimeout(() => {
        this.scheduled.delete(folderId);
        this.enqueue((c) => syncMessages(this, c, folderId, {})).catch((e: Error) => log("sync", folderId, e.message));
      }, ms),
    );
  }

  async round() {
    await this.enqueue(async (c) => {
      const before = new Map(all<FolderRow>("SELECT * FROM folders WHERE account_id = ?", this.id).map((f) => [f.id, f]));
      await syncFolders(this, c);
      // Folders created, renamed or emptied in another app.
      const sign = (list: FolderRow[]) => list.map((f) => `${f.id}:${f.path}:${f.role}:${f.total}:${f.unread}:${f.selectable}:${f.main}`).sort().join("|");
      if (sign([...before.values()]) !== sign(all<FolderRow>("SELECT * FROM folders WHERE account_id = ?", this.id))) emit({ type: "account", userId: this.userId, accountId: this.id });
      for (const f of all<FolderRow>("SELECT * FROM folders WHERE account_id = ? AND selectable = 1 AND role NOT IN ('all','flagged','important')", this.id)) {
        const b = before.get(f.id);
        if (f.role === "inbox" || !b || b.uidnext !== f.uidnext || b.total !== f.total || b.unread !== f.unread || now() - f.synced_at > 15 * 60000)
          await syncMessages(this, c, f.id, {}).catch((e: Error) => log("round", f.path, e.message));
      }
    });
    if (!this.idler?.usable) void this.startIdle();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearInterval(this.inboxTimer);
    clearTimeout(this.restart);
    clearTimeout(this.idleRestart);
    for (const t of this.scheduled.values()) clearTimeout(t);
    try {
      await this.worker?.logout();
    } catch {
      /* gone */
    }
    try {
      await this.idler?.logout();
    } catch {
      /* gone */
    }
  }
}

// ---------- Folders ----------
/** Folder names of providers that don't (always) mark their own folders. */
const OWN_NAMES: Record<string, string[]> = { icloud: ["Sent Messages", "Deleted Messages"] };

/**
 * Which folder of each role is the main one: what the server says, then the provider's own name, then the choice made
 * before (so it doesn't jump around), then the one with the most mails.
 */
export function pickMainFolders(accountId: number, marked: Set<string>) {
  const own = OWN_NAMES[account(accountId)?.provider || ""] ?? [];
  const best = new Map<string, FolderRow>();
  const rank = (f: FolderRow) => [f.selectable, marked.has(f.path) ? 1 : 0, own.includes(f.path) ? 1 : 0, f.main, f.total, -f.path.length];
  for (const f of all<FolderRow>("SELECT * FROM folders WHERE account_id = ? AND role != '' ORDER BY path", accountId)) {
    const b = best.get(f.role);
    const [x, y] = [rank(f), b ? rank(b) : []];
    const i = x.findIndex((n, k) => n !== y[k]);
    if (!b || (i >= 0 && x[i] > y[i])) best.set(f.role, f);
  }
  const ids = new Set([...best.values()].map((f) => f.id));
  for (const f of all<FolderRow>("SELECT * FROM folders WHERE account_id = ?", accountId)) {
    const main = ids.has(f.id) ? 1 : 0;
    if (main !== f.main) run("UPDATE folders SET main = ? WHERE id = ?", main, f.id);
  }
}

async function syncFolders(v: Connection, c: ImapFlow) {
  const list = await c.list({ statusQuery: { messages: true, unseen: true, uidNext: true, uidValidity: true } });
  const seen = new Set<string>();
  const marked = new Set(list.filter((f) => f.specialUse && f.specialUseSource === "extension").map((f) => f.path));
  for (const f of list) {
    let role = SPECIAL[f.specialUse || ""] || "";
    if (!role) for (const [re, r] of NAMES) if (re.test(f.name) && (r !== "inbox" || f.path.toUpperCase() === "INBOX")) { role = r; break; }
    if (f.path.toUpperCase() === "INBOX") role = "inbox";
    if (f.flags?.has("\\Important")) role = "important"; // Gmail "Important": just a view onto the same mails
    const selectable = f.flags?.has("\\Noselect") || f.flags?.has("\\NonExistent") ? 0 : 1;
    const st = f.status || ({} as { messages?: number; unseen?: number; uidNext?: number });
    const old = one<{ id: number; role: string }>("SELECT id, role FROM folders WHERE account_id = ? AND path = ?", v.id, f.path);
    if (old) {
      // A role set by Photon (e.g. a created "Archive" folder) stays.
      run(
        "UPDATE folders SET name = ?, role = ?, delimiter = ?, total = ?, unread = ?, uidnext = ?, selectable = ? WHERE id = ?",
        f.name, role || old.role, f.delimiter || "/", st.messages ?? 0, st.unseen ?? 0, Number(st.uidNext ?? 0), selectable, old.id,
      );
    } else {
      run(
        "INSERT INTO folders (account_id, path, name, role, delimiter, total, unread, uidnext, selectable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        v.id, f.path, f.name, role, f.delimiter || "/", st.messages ?? 0, st.unseen ?? 0, Number(st.uidNext ?? 0), selectable,
      );
    }
    seen.add(f.path);
  }
  for (const f of all<{ id: number; path: string }>("SELECT id, path FROM folders WHERE account_id = ?", v.id)) if (!seen.has(f.path)) run("DELETE FROM folders WHERE id = ?", f.id);
  pickMainFolders(v.id, marked);
  // Views (Gmail: All Mail, Starred, Important) keep no mails of their own.
  run(`DELETE FROM messages WHERE folder_id IN (SELECT id FROM folders WHERE account_id = ? AND role IN ('all','flagged','important'))`, v.id);
}

// ---------- Messages ----------
const QUERY = {
  uid: true, flags: true, envelope: true, bodyStructure: true, internalDate: true, size: true,
  headers: ["references", "list-unsubscribe", "list-unsubscribe-post", "list-id", "precedence", "auto-submitted"],
};

export interface Part {
  part: string;
  name: string;
  type: string;
  size: number;
  cid: string;
  inline?: boolean;
}
interface TextPart {
  part: string;
  encoding?: string;
  charset?: string;
}

export function parts(
  node: MessageStructureObject | undefined,
  out = { text: null as TextPart | null, html: null as TextPart | null, calendar: null as TextPart | null, attachments: [] as Part[], inline: [] as Part[] },
) {
  if (!node) return out;
  if (node.childNodes?.length) {
    for (const k of node.childNodes) parts(k, out);
    return out;
  }
  const type = String(node.type || "").toLowerCase();
  const file = node.dispositionParameters?.filename || node.parameters?.name || "";
  const isFile = node.disposition === "attachment" || (file && !type.startsWith("text/")) || (!type.startsWith("text/") && !type.startsWith("multipart/") && type !== "message/delivery-status");
  const part = node.part || "1";
  if (isFile) {
    const e: Part = { part, name: file || (type.startsWith("image/") ? "image" : "attachment"), type, size: node.size || 0, cid: String(node.id || "").replace(/[<>]/g, "") };
    if (e.cid && node.disposition !== "attachment") out.inline.push(e);
    else out.attachments.push(e);
  } else if (type === "text/plain" && !out.text) out.text = { part, encoding: node.encoding, charset: node.parameters?.charset };
  else if (type === "text/html" && !out.html) out.html = { part, encoding: node.encoding, charset: node.parameters?.charset };
  else if (type === "text/calendar" && !out.calendar) out.calendar = { part, encoding: node.encoding, charset: node.parameters?.charset };
  return out;
}

function header(m: FetchMessageObject, name: string) {
  const h = m.headers?.toString("utf8") || "";
  const re = new RegExp(`^${name}:([^\\n]*(?:\\n[ \\t][^\\n]*)*)`, "im");
  return (re.exec(h)?.[1] || "").replace(/\r?\n[ \t]+/g, " ").trim();
}

function threadFor(accountUser: string, msgid: string, inReplyTo: string, refs: string) {
  const list = refs.match(/<[^>]+>/g) || [];
  const find = (id: string) =>
    one<{ thread: string }>(
      "SELECT m.thread FROM messages m JOIN accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.msgid = ? AND m.thread != '' LIMIT 1",
      accountUser, id,
    )?.thread;
  if (inReplyTo) {
    const t = find(inReplyTo);
    if (t) return t;
  }
  for (const r of list) {
    const t = find(r);
    if (t) return t;
  }
  return list[0] || inReplyTo || msgid;
}

export function searchIndex(id: number, subject: string, people: string, body: string) {
  run("DELETE FROM message_search WHERE rowid = ?", id);
  run("INSERT INTO message_search (rowid, subject, people, body) VALUES (?, ?, ?, ?)", id, subject, people, body.slice(0, 200000));
}

function rememberContact(userId: string, a: { address: string; name: string }, field: "to_me" | "from_me", date: number, own: Set<string>) {
  if (!a.address || own.has(a.address)) return;
  run(
    `INSERT INTO contacts (user_id, address, name, ${field}, last_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(user_id, address) DO UPDATE SET ${field} = ${field} + 1, last_at = max(last_at, excluded.last_at),
     name = CASE WHEN excluded.name != '' THEN excluded.name ELSE name END`,
    userId, a.address, a.name || "", date,
  );
}

function store(v: Connection, folder: FolderRow, m: FetchMessageObject, preview: string, own: Set<string>): NewMail | null {
  const e = m.envelope || ({} as NonNullable<FetchMessageObject["envelope"]>);
  const msgid = e.messageId || `<uid-${folder.id}-${m.uid}@photon>`;
  const inReplyTo = String(e.inReplyTo || "").trim();
  const refs = header(m, "references");
  const t = parts(m.bodyStructure);
  const from = addr(e.from?.[0]);
  const fromName = e.from?.[0]?.name || "";
  const unsub = header(m, "list-unsubscribe");
  const isList = !!(unsub || header(m, "list-id") || /bulk|list/i.test(header(m, "precedence")));
  const listInfo = unsub ? JSON.stringify({ u: unsub, post: header(m, "list-unsubscribe-post") }) : isList ? "{}" : "";
  const flags = m.flags || new Set<string>();
  const dateRaw = e.date || m.internalDate || new Date();
  const date = new Date(dateRaw).getTime() || now();
  const category = folder.role === "inbox" ? guessCategory({ subject: e.subject || "", preview, from, list: !!listInfo, attachments: t.attachments.map((a) => a.name) }) : "";
  const thread = threadFor(v.userId, msgid, inReplyTo, refs);
  const to = addrList(e.to);
  const cc = addrList(e.cc);
  const replyTo = addr(e.replyTo?.[0]);
  const r = run(
    `INSERT INTO messages (account_id, folder_id, uid, msgid, subject, from_name, from_addr, to_json, cc_json, reply_to, date, seen, flagged, answered,
       forwarded, draft, size, preview, has_attachments, thread, in_reply_to, refs, list_info, category, structure)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(folder_id, uid) DO NOTHING`,
    v.id, folder.id, m.uid, msgid, e.subject || "", fromName, from, JSON.stringify(to), JSON.stringify(cc), replyTo !== from ? replyTo : "",
    date, flags.has("\\Seen") ? 1 : 0, flags.has("\\Flagged") ? 1 : 0, flags.has("\\Answered") ? 1 : 0, flags.has("$Forwarded") ? 1 : 0,
    flags.has("\\Draft") ? 1 : 0, m.size || 0, preview, t.attachments.length ? 1 : 0, thread, inReplyTo, refs, listInfo, category,
    JSON.stringify(m.bodyStructure || {}),
  );
  if (!r.changes) return null;
  const id = Number(r.lastInsertRowid);
  const people = [fromName, from, ...to.flatMap((a) => [a.name, a.address]), ...cc.flatMap((a) => [a.name, a.address])].join(" ");
  searchIndex(id, e.subject || "", people, preview + " " + t.attachments.map((a) => a.name).join(" "));
  if (folder.role === "sent") for (const a of [...to, ...cc]) rememberContact(v.userId, a, "from_me", date, own);
  else if (from) rememberContact(v.userId, { address: from, name: fromName }, "to_me", date, own);
  return { id, from, fromName, subject: e.subject || "", preview, seen: flags.has("\\Seen"), date, category, list: !!listInfo, thread };
}

async function fetchPreviews(c: ImapFlow, msgs: FetchMessageObject[]) {
  // Per message the text part; same part numbers are fetched together (only the first 3 KB).
  const groups = new Map<string, { m: FetchMessageObject; z: TextPart; html: boolean }[]>();
  const out = new Map<number, string>();
  for (const m of msgs) {
    const t = parts(m.bodyStructure);
    const z = t.text || t.html;
    if (!z) continue;
    if (!groups.has(z.part)) groups.set(z.part, []);
    groups.get(z.part)!.push({ m, z, html: !t.text });
  }
  for (const [part, list] of groups) {
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      const byUid = new Map(chunk.map((x) => [x.m.uid, x]));
      try {
        for await (const r of c.fetch(chunk.map((x) => x.m.uid).join(","), { uid: true, bodyParts: [{ key: part, start: 0, maxLength: 3000 }] }, { uid: true })) {
          const x = byUid.get(r.uid);
          if (!x) continue;
          const buf = r.bodyParts?.get(part) || [...(r.bodyParts?.values() || [])][0];
          if (!buf) continue;
          let s = decodePart(buf, x.z.encoding, x.z.charset, !!r.binaryParts?.has(part));
          if (x.html) s = htmlToText(s);
          out.set(r.uid, previewFrom(s));
        }
      } catch (e) {
        log("preview", (e as Error).message);
      }
    }
  }
  return out;
}

export function applyFlags(userId: string, accountId: number, folderId: number, uid: number, flags: Set<string>) {
  const r = run(
    "UPDATE messages SET seen = ?, flagged = ?, answered = ?, forwarded = ? WHERE folder_id = ? AND uid = ?",
    flags.has("\\Seen") ? 1 : 0, flags.has("\\Flagged") ? 1 : 0, flags.has("\\Answered") ? 1 : 0, flags.has("$Forwarded") ? 1 : 0, folderId, uid,
  );
  if (r.changes) {
    recount(folderId);
    emit({ type: "messages", userId, accountId, folderId });
  }
}

export function recount(folderId: number) {
  run("UPDATE folders SET unread = (SELECT count(*) FROM messages WHERE folder_id = ? AND seen = 0) WHERE id = ?", folderId, folderId);
}

/**
 * Mails being moved or deleted: gone from the database at once, but still on the IMAP server until their
 * queued job has run. A sync of the folder in between (an earlier move, IDLE, the timer) must not bring
 * them back – that's what made quickly deleted mails reappear.
 */
const leaving = new Map<number, Map<number, number>>();
function markLeaving(folderId: number, uids: number[]) {
  const m = leaving.get(folderId) ?? new Map<number, number>();
  for (const u of uids) m.set(u, (m.get(u) ?? 0) + 1);
  leaving.set(folderId, m);
}
function doneLeaving(folderId: number, uids: number[]) {
  const m = leaving.get(folderId);
  if (!m) return;
  for (const u of uids) {
    const n = (m.get(u) ?? 1) - 1;
    if (n > 0) m.set(u, n);
    else m.delete(u);
  }
  if (!m.size) leaving.delete(folderId);
}
const isLeaving = (folderId: number, uid: number) => !!leaving.get(folderId)?.has(uid);

async function syncMessages(v: Connection, c: ImapFlow, folderId: number, { first = false, older = false } = {}) {
  const folder = one<FolderRow>("SELECT * FROM folders WHERE id = ?", folderId);
  if (!folder || !folder.selectable || VIEWS.includes(folder.role)) return;
  const own = ownAddresses(v.userId);
  const lock = await c.getMailboxLock(folder.path);
  const fresh: NewMail[] = [];
  // The inbox is looked at every minute. Open apps are only told when something is different, otherwise
  // every phone and tab would reload all its lists each time for nothing.
  let changed = first || older;
  try {
    const mb = c.mailbox as { uidValidity: bigint; uidNext: number; exists: number };
    if (String(mb.uidValidity) !== folder.uidvalidity) {
      changed = true;
      if (folder.uidvalidity) run("DELETE FROM messages WHERE folder_id = ?", folder.id);
      run("UPDATE folders SET uidvalidity = ?, complete = 0 WHERE id = ?", String(mb.uidValidity), folder.id);
    }
    const st = one<{ min: number | null; max: number | null; n: number }>("SELECT min(uid) AS min, max(uid) AS max, count(*) AS n FROM messages WHERE folder_id = ?", folder.id)!;
    let range: string | { seq: string } | null = null;
    if (older) {
      if (!st.min || st.min <= 1) {
        run("UPDATE folders SET complete = 1 WHERE id = ?", folder.id);
        return;
      }
      const uids = ((await c.search({ uid: `1:${st.min - 1}` }, { uid: true })) || []) as number[];
      if (!uids.length) {
        run("UPDATE folders SET complete = 1 WHERE id = ?", folder.id);
        return;
      }
      range = uids.slice(-LOAD_OLDER).join(",");
      if (uids.length <= LOAD_OLDER) run("UPDATE folders SET complete = 1 WHERE id = ?", folder.id);
    } else if (!st.n) {
      if (mb.exists) {
        const amount = Number(process.env.PHOTON_FIRST_BATCH) || (FIRST_BATCH[folder.role] ?? FIRST_BATCH[""]);
        const from = Math.max(1, mb.exists - amount + 1);
        range = { seq: `${from}:*` };
        if (from === 1) run("UPDATE folders SET complete = 1 WHERE id = ?", folder.id);
      } else run("UPDATE folders SET complete = 1 WHERE id = ?", folder.id);
    } else {
      // Known mails: flags and deletions in one go.
      const present = new Map<number, Set<string>>();
      for await (const m of c.fetch(`${st.min}:*`, { uid: true, flags: true }, { uid: true })) present.set(m.uid, m.flags || new Set());
      const gone: number[] = [];
      tx(() => {
        for (const z of all<{ id: number; uid: number; seen: number; flagged: number; answered: number; forwarded: number }>(
          "SELECT id, uid, seen, flagged, answered, forwarded FROM messages WHERE folder_id = ?", folder.id,
        )) {
          const f = present.get(z.uid);
          if (!f) {
            gone.push(z.id);
            continue;
          }
          const n = [f.has("\\Seen") ? 1 : 0, f.has("\\Flagged") ? 1 : 0, f.has("\\Answered") ? 1 : 0, f.has("$Forwarded") ? 1 : 0];
          if (n[0] !== z.seen || n[1] !== z.flagged || n[2] !== z.answered || n[3] !== z.forwarded) {
            changed = true;
            run("UPDATE messages SET seen = ?, flagged = ?, answered = ?, forwarded = ? WHERE id = ?", n[0], n[1], n[2], n[3], z.id);
          }
        }
        if (gone.length) changed = true;
        for (const id of gone) run("DELETE FROM messages WHERE id = ?", id);
      });
      const higher = [...present.keys()].filter((u) => u > (st.max ?? 0) && !isLeaving(folder.id, u));
      if (higher.length) range = higher.join(",");
    }
    if (range) {
      const raw: FetchMessageObject[] = [];
      const isSeq = typeof range === "object";
      for await (const m of c.fetch(isSeq ? (range as { seq: string }).seq : (range as string), QUERY, isSeq ? {} : { uid: true })) raw.push(m);
      const previews = await fetchPreviews(c, raw);
      tx(() => {
        for (const m of raw) {
          if (isLeaving(folder.id, m.uid)) continue;
          const n = store(v, folder, m, previews.get(m.uid) || "", own);
          if (n) changed = true;
          if (n && !first && !older) fresh.push(n);
        }
      });
    }
    run(
      "UPDATE folders SET synced_at = ?, total = ?, uidnext = ?, unread = (SELECT count(*) FROM messages WHERE folder_id = ? AND seen = 0) WHERE id = ?",
      now(), mb.exists, Number(mb.uidNext || 0), folder.id, folder.id,
    );
    const after = one<{ total: number; unread: number }>("SELECT total, unread FROM folders WHERE id = ?", folder.id);
    if (after?.total !== folder.total || after?.unread !== folder.unread) changed = true;
  } finally {
    lock.release();
  }
  if (changed) emit({ type: "messages", userId: v.userId, accountId: v.id, folderId: folder.id });
  if (fresh.length && folder.role === "inbox") {
    // Rules may move or mark new mails first; those are not announced.
    const announce = newMailFilter ? newMailFilter(v.userId, v.id, fresh) : fresh;
    if (announce.length) emit({ type: "new", userId: v.userId, accountId: v.id, folderId: folder.id, mails: announce });
  }
}

// ---------- Mailboxes without IMAP (disposable addresses) hook in here ----------
export interface Foreign {
  start(id: number): void;
  stop(id: number): void;
  state(id: number): { state: string; error: string; push: boolean };
  now(id: number): Promise<void>;
  markSeen(accountId: number, ids: number[], on: boolean): Promise<void>;
  remove(accountId: number, ids: number[]): Promise<void>;
  body(accountId: number, id: number): Promise<BodyRow>;
  part(accountId: number, id: number, part: string): Promise<Buffer>;
  dispose(accountId: number): Promise<void>;
}
export const foreign: Record<string, Foreign> = {};
const foreignOf = (accountId: number) => foreign[account(accountId)?.provider || ""] || null;

// ---------- Public interface ----------
const connections = new Map<number, Connection>();

export function connectionState(id: number) {
  const f = foreignOf(id);
  if (f) return f.state(id);
  const c = connections.get(id);
  return c ? { state: c.state, error: c.error, push: !!c.idler?.usable } : { state: "off", error: "", push: false };
}

export function startAll() {
  for (const a of all<{ id: number }>("SELECT id FROM accounts WHERE enabled = 1")) startAccount(a.id);
}

export function startAccount(id: number) {
  const a = account(id);
  if (!a) return;
  const f = foreignOf(id);
  if (f) return f.start(id);
  void connections.get(id)?.stop();
  const c = new Connection(id, a.user_id);
  connections.set(id, c);
  void c.start();
}

export async function stopAccount(id: number) {
  const f = foreignOf(id);
  if (f) return f.stop(id);
  await connections.get(id)?.stop();
  connections.delete(id);
}

function conn(id: number) {
  const c = connections.get(id);
  if (!c) throw new MailError("mailbox_disconnected", 409);
  return c;
}

/** Tests a connection with the given settings (before a mailbox is saved). */
export async function testImap(o: { host: string; port: number; tls: boolean; user: string; pass?: string; accessToken?: string }) {
  const c = new ImapFlow({
    host: o.host, port: o.port, secure: o.tls,
    auth: o.accessToken ? { user: o.user, accessToken: o.accessToken } : { user: o.user, pass: o.pass || "" },
    logger: false, connectionTimeout: 15000, greetingTimeout: 10000, tls: { rejectUnauthorized: !localHost(o.host) },
  });
  c.on("error", () => undefined);
  try {
    await c.connect();
    await c.list();
    await c.logout();
    return { ok: true as const };
  } catch (e) {
    try {
      c.close();
    } catch {
      /* closed */
    }
    return { ok: false as const, error: errorCode(e), detail: errorDetail(e) };
  }
}

export function syncNow(accountId: number, folderId?: number) {
  const f = foreignOf(accountId);
  if (f) return f.now(accountId);
  const c = conn(accountId);
  if (folderId) return c.enqueue((x) => syncMessages(c, x, folderId, {}));
  return c.round();
}

export function loadOlder(folderId: number) {
  const f = one<FolderRow>("SELECT * FROM folders WHERE id = ?", folderId);
  if (!f) return;
  const c = conn(f.account_id);
  return c.enqueue((x) => syncMessages(c, x, f.id, { older: true }));
}

export function roleFolder(accountId: number, role: string) {
  return one<FolderRow>("SELECT * FROM folders WHERE account_id = ? AND role = ? ORDER BY main DESC, length(path) LIMIT 1", accountId, role);
}

/** Roles whose folders are shown as one list when a mailbox has several of them. */
const GROUPED = "('sent','drafts','archive','trash','junk')";
/** SQL: the ids of a folder (one parameter) and of the other folders of its mailbox with the same role. */
export const FOLDER_GROUP = `SELECT s.id FROM folders p JOIN folders s ON s.id = p.id
  OR (s.account_id = p.account_id AND s.role = p.role AND p.role IN ${GROUPED}) WHERE p.id = ?`;
export function folderGroup(folderId: number) {
  return all<FolderRow>(`SELECT * FROM folders WHERE id IN (${FOLDER_GROUP}) AND (selectable = 1 OR id = ?) ORDER BY main DESC, id`, folderId, folderId);
}

interface Group {
  folder: number;
  account: number;
  path: string;
  role: string;
  uids: number[];
  ids: number[];
}
function byFolder(ids: number[]) {
  const g = new Map<number, Group>();
  for (const id of ids) {
    const m = one<{ id: number; uid: number; folder_id: number; account_id: number; path: string; role: string }>(
      "SELECT m.id, m.uid, m.folder_id, m.account_id, f.path, f.role FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?", id,
    );
    if (!m) continue;
    if (!g.has(m.folder_id)) g.set(m.folder_id, { folder: m.folder_id, account: m.account_id, path: m.path, role: m.role, uids: [], ids: [] });
    g.get(m.folder_id)!.uids.push(m.uid);
    g.get(m.folder_id)!.ids.push(m.id);
  }
  return [...g.values()];
}

const FLAG = { seen: "\\Seen", flagged: "\\Flagged", answered: "\\Answered", forwarded: "$Forwarded" } as const;
export type FlagField = keyof typeof FLAG;

export async function setFlag(userId: string, ids: number[], field: FlagField, on: boolean) {
  const flag = FLAG[field];
  for (const g of byFolder(ids)) {
    run(`UPDATE messages SET ${field} = ? WHERE id IN (${g.ids.map(() => "?").join(",")})`, on ? 1 : 0, ...g.ids);
    recount(g.folder);
    emit({ type: "messages", userId, accountId: g.account, folderId: g.folder });
    const f = foreignOf(g.account);
    if (f) {
      if (field === "seen") await f.markSeen(g.account, g.ids, on);
      continue;
    }
    const c = conn(g.account);
    await c.enqueue(async (x) => {
      const lock = await x.getMailboxLock(g.path);
      try {
        if (on) await x.messageFlagsAdd(g.uids.join(","), [flag], { uid: true });
        else await x.messageFlagsRemove(g.uids.join(","), [flag], { uid: true });
      } finally {
        lock.release();
      }
    });
  }
}

export interface MoveRecord {
  account: number;
  from: number;
  to: number;
  uids: number[];
}

/** target = folder id or a role ('archive', 'trash', 'junk', 'inbox'). Returns what moved where (for undo). */
export async function move(userId: string, ids: number[], target: number | string): Promise<MoveRecord[]> {
  const records: MoveRecord[] = [];
  for (const g of byFolder(ids)) {
    const f = foreignOf(g.account);
    if (f) {
      // Disposable mailboxes have no folders: putting away means deleting.
      await f.remove(g.account, g.ids);
      emit({ type: "messages", userId, accountId: g.account });
      continue;
    }
    let to = typeof target === "number" ? one<FolderRow>("SELECT * FROM folders WHERE id = ? AND account_id = ?", target, g.account) : roleFolder(g.account, target);
    if (!to && target === "archive") to = roleFolder(g.account, "all"); // Gmail: archive = only in "All Mail"
    if (!to && target === "archive") {
      // No archive folder: create one (like Apple Mail).
      const c = conn(g.account);
      await c.enqueue(async (x) => {
        await x.mailboxCreate("Archive").catch(() => undefined);
        await syncFolders(c, x);
      });
      to = one<FolderRow>("SELECT * FROM folders WHERE account_id = ? AND path = 'Archive'", g.account);
      if (to && !to.role) run("UPDATE folders SET role = 'archive' WHERE id = ?", to.id);
    }
    if (!to) throw new MailError("target_folder_missing", 400);
    if (to.id === g.folder) continue;
    const c = conn(g.account);
    markLeaving(g.folder, g.uids);
    tx(() => {
      for (const id of g.ids) run("DELETE FROM messages WHERE id = ?", id);
    });
    recount(g.folder);
    emit({ type: "messages", userId, accountId: g.account, folderId: g.folder });
    const dest = to;
    // The marks go when the job is over – also when it never ran (connection gone): then the next sync shows them again.
    await c.enqueue(async (x) => {
      const lock = await x.getMailboxLock(g.path);
      try {
        const r = await x.messageMove(g.uids.join(","), dest.path, { uid: true });
        const map = r && r.uidMap ? [...r.uidMap.values()] : [];
        if (map.length) records.push({ account: g.account, from: g.folder, to: dest.id, uids: map });
      } finally {
        lock.release();
      }
      if (!VIEWS.includes(dest.role)) await syncMessages(c, x, dest.id, {});
      await syncMessages(c, x, g.folder, {});
    }).finally(() => doneLeaving(g.folder, g.uids));
  }
  return records;
}

/** Moves mails back (undo). Returns how many came back. */
export async function moveBack(userId: string, records: MoveRecord[]) {
  let n = 0;
  for (const r of records) {
    const from = one<FolderRow>("SELECT * FROM folders WHERE id = ?", r.from);
    const to = one<FolderRow>("SELECT * FROM folders WHERE id = ?", r.to);
    if (!from || !to) continue;
    const c = conn(r.account);
    await c.enqueue(async (x) => {
      const lock = await x.getMailboxLock(to.path);
      try {
        const res = await x.messageMove(r.uids.join(","), from.path, { uid: true });
        n += res && res.uidMap ? res.uidMap.size : 0;
      } finally {
        lock.release();
      }
      if (!VIEWS.includes(to.role)) await syncMessages(c, x, to.id, {});
      await syncMessages(c, x, from.id, {});
    });
    emit({ type: "messages", userId, accountId: r.account });
  }
  return n;
}

/** Delete: into the trash; if it is already there (or there is none), for good. */
export async function remove(userId: string, ids: number[], { permanent = false } = {}): Promise<MoveRecord[]> {
  const records: MoveRecord[] = [];
  for (const g of byFolder(ids)) {
    const f = foreignOf(g.account);
    if (f) {
      await f.remove(g.account, g.ids);
      emit({ type: "messages", userId, accountId: g.account, folderId: g.folder });
      continue;
    }
    const trash = roleFolder(g.account, "trash");
    if (!permanent && trash && trash.id !== g.folder) {
      records.push(...(await move(userId, g.ids, "trash")));
      continue;
    }
    const c = conn(g.account);
    markLeaving(g.folder, g.uids);
    tx(() => {
      for (const id of g.ids) run("DELETE FROM messages WHERE id = ?", id);
    });
    recount(g.folder);
    await c.enqueue(async (x) => {
      const lock = await x.getMailboxLock(g.path);
      try {
        await x.messageDelete(g.uids.join(","), { uid: true });
      } finally {
        lock.release();
      }
    }).finally(() => doneLeaving(g.folder, g.uids));
    emit({ type: "messages", userId, accountId: g.account, folderId: g.folder });
  }
  return records;
}

export async function emptyFolder(userId: string, folderId: number) {
  const f = one<FolderRow>("SELECT * FROM folders WHERE id = ?", folderId);
  if (!f || !["trash", "junk"].includes(f.role)) throw new MailError("invalid", 400);
  const c = conn(f.account_id);
  await c.enqueue(async (x) => {
    const lock = await x.getMailboxLock(f.path);
    try {
      if ((x.mailbox as { exists: number }).exists) await x.messageDelete("1:*");
    } finally {
      lock.release();
    }
  });
  run("DELETE FROM messages WHERE folder_id = ?", f.id);
  recount(f.id);
  emit({ type: "messages", userId, accountId: f.account_id, folderId: f.id });
}

export async function createFolder(userId: string, accountId: number, name: string, parentId: number | null) {
  const c = conn(accountId);
  const p = parentId ? one<FolderRow>("SELECT * FROM folders WHERE id = ? AND account_id = ?", parentId, accountId) : null;
  const path = p ? p.path + p.delimiter + name : name;
  await c.enqueue(async (x) => {
    await x.mailboxCreate(path);
    await syncFolders(c, x);
  });
  emit({ type: "account", userId, accountId });
  return one<{ id: number }>("SELECT id FROM folders WHERE account_id = ? AND path = ?", accountId, path)?.id ?? null;
}

export async function renameFolder(userId: string, folderId: number, name: string) {
  const f = one<FolderRow>("SELECT * FROM folders WHERE id = ?", folderId);
  if (!f || f.role) throw new MailError("folder_fixed", 400);
  const c = conn(f.account_id);
  const segs = f.path.split(f.delimiter);
  segs[segs.length - 1] = name;
  await c.enqueue(async (x) => {
    await x.mailboxRename(f.path, segs.join(f.delimiter));
    await syncFolders(c, x);
  });
  emit({ type: "account", userId, accountId: f.account_id });
}

export async function deleteFolder(userId: string, folderId: number) {
  const f = one<FolderRow>("SELECT * FROM folders WHERE id = ?", folderId);
  if (!f || f.role) throw new MailError("folder_fixed", 400);
  const c = conn(f.account_id);
  await c.enqueue(async (x) => {
    await x.mailboxDelete(f.path);
    await syncFolders(c, x);
  });
  emit({ type: "account", userId, accountId: f.account_id });
}

// ---------- Bodies, parts, source ----------
export interface BodyRow {
  message_id: number;
  text: string;
  html: string;
  attachments: string;
  headers: string;
  fetched_at: number;
}

interface MessageWithPath {
  id: number;
  account_id: number;
  uid: number;
  size: number;
  structure: string;
  path: string;
  subject: string;
  from_name: string;
  from_addr: string;
  to_json: string;
  cc_json: string;
}

export async function body(id: number): Promise<BodyRow> {
  const cached = one<BodyRow>("SELECT * FROM bodies WHERE message_id = ?", id);
  if (cached) return cached;
  const m = one<MessageWithPath>("SELECT m.*, f.path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?", id);
  if (!m) throw new MailError("not_found", 404);
  const f = foreignOf(m.account_id);
  if (f) return f.body(m.account_id, id);
  const c = conn(m.account_id);
  const t = parts(JSON.parse(m.structure || "{}"));
  let text = "";
  let html = "";
  const headers: Record<string, string> = {};
  await c.enqueue(async (x) => {
    const lock = await x.getMailboxLock(m.path);
    try {
      if (m.size < 6 * 1024 * 1024) {
        const r = await x.fetchOne(String(m.uid), { uid: true, source: true }, { uid: true });
        if (!r || !r.source) throw new MailError("message_gone", 410);
        const p = await simpleParser(r.source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true });
        text = p.text || "";
        html = typeof p.html === "string" ? p.html : "";
        for (const [k, val] of p.headers) {
          if (["list-unsubscribe", "list-unsubscribe-post", "reply-to", "x-mailer", "disposition-notification-to"].includes(k))
            headers[k] = typeof val === "string" ? val : (val as { text?: string })?.text || JSON.stringify(val);
        }
      } else {
        for (const [field, z] of [["text", t.text], ["html", t.html]] as const) {
          if (!z) continue;
          const r = await x.fetchOne(String(m.uid), { uid: true, bodyParts: [{ key: z.part, start: 0, maxLength: 4 * 1024 * 1024 }] }, { uid: true });
          if (!r) continue;
          const buf = r.bodyParts?.get(z.part) || [...(r.bodyParts?.values() || [])][0];
          if (!buf) continue;
          const s = decodePart(buf, z.encoding, z.charset, !!r.binaryParts?.has(z.part));
          if (field === "text") text = s;
          else html = s;
        }
      }
    } finally {
      lock.release();
    }
  });
  const attachments = [...t.attachments, ...t.inline.map((a) => ({ ...a, inline: true }))];
  // Deleted or moved while the body was fetched: nothing to keep.
  if (!one("SELECT 1 FROM messages WHERE id = ?", id)) throw new MailError("not_found", 404);
  run(
    "INSERT OR REPLACE INTO bodies (message_id, text, html, attachments, headers, fetched_at) VALUES (?, ?, ?, ?, ?, ?)",
    id, text, html, JSON.stringify(attachments), JSON.stringify(headers), now(),
  );
  searchIndex(
    id, m.subject, [m.from_name, m.from_addr, m.to_json, m.cc_json].join(" "),
    (text || htmlToText(html)) + " " + attachments.map((a) => a.name).join(" "),
  );
  return one<BodyRow>("SELECT * FROM bodies WHERE message_id = ?", id)!;
}

/** One part (attachment, inline image), decoded. */
export async function part(id: number, partId: string): Promise<Buffer> {
  const m = one<MessageWithPath>("SELECT m.*, f.path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?", id);
  if (!m) throw new MailError("not_found", 404);
  const f = foreignOf(m.account_id);
  if (f) return f.part(m.account_id, id, partId);
  const c = conn(m.account_id);
  return c.enqueue(async (x) => {
    const lock = await x.getMailboxLock(m.path);
    try {
      const d = await x.download(String(m.uid), partId, { uid: true });
      if (!("content" in d) || !d.content) throw new MailError("message_gone", 410);
      const chunks: Buffer[] = [];
      for await (const ch of d.content) chunks.push(ch as Buffer);
      return Buffer.concat(chunks);
    } finally {
      lock.release();
    }
  });
}

export async function source(id: number): Promise<Buffer> {
  const m = one<MessageWithPath>("SELECT m.*, f.path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id = ?", id);
  if (!m) throw new MailError("not_found", 404);
  if (foreignOf(m.account_id)) throw new MailError("not_found", 404);
  const c = conn(m.account_id);
  return c.enqueue(async (x) => {
    const lock = await x.getMailboxLock(m.path);
    try {
      const r = await x.fetchOne(String(m.uid), { uid: true, source: true }, { uid: true });
      if (!r || !r.source) throw new MailError("message_gone", 410);
      return r.source;
    } finally {
      lock.release();
    }
  });
}

/** File a raw message (sent mail, draft) into the folder with the given role. */
export async function append(accountId: number, role: string, raw: Buffer, flags: string[]) {
  const f = roleFolder(accountId, role);
  if (!f) return null;
  const c = conn(accountId);
  return c.enqueue(async (x) => {
    const r = await x.append(f.path, raw, flags);
    await syncMessages(c, x, f.id, {});
    return r ? r.uid ?? null : null;
  });
}

export async function deleteByUid(accountId: number, role: string, uid: number) {
  const f = roleFolder(accountId, role);
  if (!f || !uid) return;
  const c = conn(accountId);
  await c.enqueue(async (x) => {
    const lock = await x.getMailboxLock(f.path);
    try {
      await x.messageDelete(String(uid), { uid: true });
    } finally {
      lock.release();
    }
  });
  run("DELETE FROM messages WHERE folder_id = ? AND uid = ?", f.id, uid);
}

/** Is a sent mail already in "Sent"? (iCloud and Gmail file it themselves.) */
export async function sentPresent(accountId: number, msgid: string) {
  const f = roleFolder(accountId, "sent");
  if (!f) return true;
  const c = conn(accountId);
  return c.enqueue(async (x) => {
    for (const s of folderGroup(f.id)) {
      const lock = await x.getMailboxLock(s.path);
      try {
        const r = await x.search({ header: { "message-id": msgid } }, { uid: true });
        if (Array.isArray(r) && r.length > 0) return true;
      } finally {
        lock.release();
      }
    }
    return false;
  });
}

/** Search on the server (the whole folder, also older mails not cached yet). */
export async function serverSearch(accountId: number, folderId: number, text: string) {
  const f = one<FolderRow>("SELECT * FROM folders WHERE id = ? AND account_id = ?", folderId, accountId);
  if (!f || foreignOf(accountId)) return [];
  const c = conn(accountId);
  return c.enqueue(async (x) => {
    const lock = await x.getMailboxLock(f.path);
    try {
      const uids = (((await x.search({ text }, { uid: true })) || []) as number[]).slice(-150);
      const missing = uids.filter((u) => !one("SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?", f.id, u));
      if (missing.length) {
        const own = ownAddresses(c.userId);
        const raw: FetchMessageObject[] = [];
        for await (const m of x.fetch(missing.join(","), QUERY, { uid: true })) raw.push(m);
        const pv = await fetchPreviews(x, raw);
        tx(() => {
          for (const m of raw) store(c, f, m, pv.get(m.uid) || "", own);
        });
      }
      return uids.map((u) => one<{ id: number }>("SELECT id FROM messages WHERE folder_id = ? AND uid = ?", f.id, u)?.id).filter((v): v is number => !!v);
    } finally {
      lock.release();
    }
  });
}
