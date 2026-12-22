// Sending via SMTP with an undo window and "send later". Only on request from the app – never on its own.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import type Mail from "nodemailer/lib/mailer/index.js";
import { config } from "../config.js";
import { all, now, one, run } from "../db.js";
import { MailError, smtpAuth, type AccountRow } from "./credentials.js";
import * as sync from "./sync.js";
import { htmlToText } from "./text.js";

const UPLOADS = path.join(config.dataDir, "uploads");
const MAX_UPLOAD = 30 * 1024 * 1024;

export interface Address {
  name?: string;
  address: string;
}

export interface Outgoing {
  accountId: number;
  /** Sender address: the mailbox address or one of its aliases. */
  from?: string;
  to: Address[];
  cc?: Address[];
  bcc?: Address[];
  subject?: string;
  html?: string;
  text?: string;
  attachments?: ({ upload: string } | { message: number; part: string; name?: string; type?: string })[];
  /** Answer/forward: the original. */
  replyToId?: number;
  replyToMsgid?: string;
  refs?: string;
  kind?: "reply" | "forward" | "new";
  draftId?: string;
  /** Remind me in n days if nobody answers. */
  followUpDays?: number;
  msgid?: string;
  /** An iCalendar answer (invitation reply) sent as text/calendar alternative. */
  icalEvent?: { method: string; content: string };
}

export function setup() {
  fs.mkdirSync(UPLOADS, { recursive: true, mode: 0o700 });
  setInterval(() => void work(), 3000);
  cleanUploads();
  setInterval(cleanUploads, 3600e3);
}

function cleanUploads() {
  try {
    for (const f of fs.readdirSync(UPLOADS)) {
      const p = path.join(UPLOADS, f);
      if (Date.now() - fs.statSync(p).mtimeMs > 7 * 864e5) fs.rmSync(p, { force: true });
    }
  } catch {
    /* folder missing */
  }
}

function uploadPath(userId: string, id: string) {
  if (!/^[a-zA-Z0-9_-]{16,}$/.test(id)) throw new MailError("invalid", 400);
  return path.join(UPLOADS, `${crypto.createHash("sha256").update(userId).digest("hex").slice(0, 16)}-${id}`);
}

/** A finished upload: its path on disk and what it is. */
export function uploaded(userId: string, id: string) {
  const file = uploadPath(userId, id);
  if (!fs.existsSync(file)) throw new MailError("attachment_missing", 400);
  return { file, ...(JSON.parse(fs.readFileSync(file + ".json", "utf8")) as { name: string; type: string; size: number }) };
}

export async function upload(userId: string, stream: ReadableStream<Uint8Array>, name: string, type: string) {
  const id = crypto.randomBytes(16).toString("base64url");
  const file = uploadPath(userId, id);
  const out = fs.createWriteStream(file, { mode: 0o600 });
  let n = 0;
  try {
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
      n += chunk.length;
      if (n > MAX_UPLOAD) throw new MailError("attachment_too_large", 413);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
  } catch (e) {
    out.destroy();
    fs.rmSync(file, { force: true });
    throw e;
  }
  await new Promise<void>((r) => out.end(() => r()));
  const meta = { name: String(name || "attachment").slice(0, 200), type: String(type || "application/octet-stream").slice(0, 100), size: n };
  fs.writeFileSync(file + ".json", JSON.stringify(meta), { mode: 0o600 });
  return { id, ...meta };
}

const transport = async (a: AccountRow) =>
  nodemailer.createTransport({
    host: a.smtp_host,
    port: a.smtp_port,
    secure: !!a.smtp_tls,
    requireTLS: !a.smtp_tls && !sync.localHost(a.smtp_host),
    auth: await smtpAuth(a),
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 60000,
    tls: { rejectUnauthorized: !sync.localHost(a.smtp_host) },
  });

export async function testSmtp(o: { host: string; port: number; tls: boolean; user: string; pass?: string; accessToken?: string }) {
  const t = nodemailer.createTransport({
    host: o.host, port: o.port, secure: o.tls, requireTLS: !o.tls && !sync.localHost(o.host),
    auth: o.accessToken ? { type: "OAuth2", user: o.user, accessToken: o.accessToken } : { user: o.user, pass: o.pass || "" },
    connectionTimeout: 15000, tls: { rejectUnauthorized: !sync.localHost(o.host) },
  });
  try {
    await t.verify();
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: sync.errorCode(e), detail: sync.errorDetail(e) };
  } finally {
    t.close();
  }
}

/** Which sender to use: the requested address if it belongs to the mailbox, otherwise its default identity. */
export function senderFor(a: AccountRow, wanted?: string) {
  const ids = all<{ email: string; name: string; is_default: number }>("SELECT email, name, is_default FROM identities WHERE account_id = ? ORDER BY position, id", a.id);
  const w = String(wanted || "").toLowerCase();
  const hit = ids.find((i) => i.email.toLowerCase() === w);
  if (hit) return { address: hit.email, name: hit.name || a.name };
  if (w === a.email.toLowerCase()) return { address: a.email, name: a.name };
  const def = ids.find((i) => i.is_default);
  return def ? { address: def.email, name: def.name || a.name } : { address: a.email, name: a.name };
}

async function compose(userId: string, d: Outgoing, a: AccountRow): Promise<Mail.Options> {
  const from = senderFor(a, d.from);
  const m: Mail.Options = {
    from,
    to: d.to,
    cc: d.cc || [],
    bcc: d.bcc || [],
    subject: d.subject || "",
    html: d.html || undefined,
    text: d.html ? htmlToText(d.html) : d.text || "",
    messageId: d.msgid,
    date: new Date(),
    headers: { "X-Mailer": "Photon" },
    attachments: [],
  };
  // Pictures pasted into the text or the signature (data: URLs) travel as inline attachments: many mail apps block data: images.
  if (m.html) {
    let n = 0;
    m.html = (m.html as string).replace(/(<img\b[^>]*?\bsrc=")data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)(")/gi, (_all, pre: string, type: string, b64: string, post: string) => {
      if (n >= 40) return _all;
      const cid = `img${++n}.${crypto.randomBytes(6).toString("hex")}@photon`;
      m.attachments!.push({ cid, filename: `bild${n}.${type.split("/")[1].replace("jpeg", "jpg")}`, contentType: type, content: Buffer.from(b64.replace(/\s+/g, ""), "base64"), contentDisposition: "inline" });
      return `${pre}cid:${cid}${post}`;
    });
  }
  if (d.icalEvent) m.icalEvent = { method: d.icalEvent.method, content: d.icalEvent.content, filename: "invite.ics" };
  if (d.replyToMsgid) {
    m.inReplyTo = d.replyToMsgid;
    m.references = [...((d.refs || "").match(/<[^>]+>/g) || []), d.replyToMsgid].slice(-20).join(" ");
  }
  for (const x of d.attachments || []) {
    if ("upload" in x) {
      const file = uploadPath(userId, x.upload);
      if (!fs.existsSync(file)) throw new MailError("attachment_missing", 400);
      const meta = JSON.parse(fs.readFileSync(file + ".json", "utf8")) as { name: string; type: string };
      m.attachments!.push({ filename: meta.name, contentType: meta.type, path: file });
    } else {
      // An attachment of the original mail (forwarding).
      const owner = one("SELECT 1 FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ? AND a.user_id = ?", x.message, userId);
      if (!owner) throw new MailError("not_found", 404);
      m.attachments!.push({ filename: x.name || "attachment", contentType: x.type, content: await sync.part(x.message, x.part) });
    }
  }
  return m;
}

export function raw(m: Mail.Options) {
  return new Promise<Buffer>((ok, no) => new MailComposer(m).compile().build((e, b) => (e ? no(e) : ok(b))));
}

export async function draftRaw(userId: string, d: Outgoing) {
  const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ?", d.accountId, userId);
  if (!a) throw new MailError("not_found", 404);
  const m = await compose(userId, { ...d, msgid: d.msgid || `<${crypto.randomUUID()}@photon.draft>` }, a);
  return { raw: await raw(m), msgid: String(m.messageId) };
}

/** Into the outbox: send_at = now + undo window, or the planned time. */
export function enqueue(userId: string, d: Outgoing, sendAt: number) {
  const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ?", d.accountId, userId);
  if (!a) throw new MailError("not_found", 404);
  if (a.provider === "disposable") throw new MailError("cannot_send_from_disposable", 400);
  if (a.provider === "outlookweb") throw new MailError("cannot_send_from_webmail", 400);
  if (![...(d.to || []), ...(d.cc || []), ...(d.bcc || [])].length) throw new MailError("no_recipient", 400);
  const domain = senderFor(a, d.from).address.split("@")[1] || "photon.local";
  d.msgid = `<${crypto.randomUUID()}@${domain}>`;
  const r = run("INSERT INTO outbox (user_id, account_id, data, send_at, created_at) VALUES (?, ?, ?, ?, ?)", userId, a.id, JSON.stringify(d), sendAt, now());
  return Number(r.lastInsertRowid);
}

export function undo(userId: string, id: number): Outgoing {
  const z = one<{ data: string }>("SELECT data FROM outbox WHERE id = ? AND user_id = ? AND state = 'waiting'", id, userId);
  if (!z) throw new MailError("already_sent", 409);
  run("UPDATE outbox SET state = 'undone' WHERE id = ?", id);
  return JSON.parse(z.data) as Outgoing;
}

export function outbox(userId: string) {
  return all<{ id: number; account_id: number; data: string; send_at: number; state: string; error: string }>(
    "SELECT id, account_id, data, send_at, state, error FROM outbox WHERE user_id = ? AND state IN ('waiting', 'failed') ORDER BY send_at",
    userId,
  ).map((z) => {
    const d = JSON.parse(z.data) as Outgoing;
    return { id: z.id, accountId: z.account_id, sendAt: z.send_at, state: z.state, error: z.error, to: d.to, subject: d.subject || "" };
  });
}

export const retry = (userId: string, id: number) =>
  run("UPDATE outbox SET state = 'waiting', send_at = ?, error = '' WHERE id = ? AND user_id = ? AND state = 'failed'", now(), id, userId);
export const discard = (userId: string, id: number) =>
  run("UPDATE outbox SET state = 'discarded' WHERE id = ? AND user_id = ? AND state IN ('failed', 'waiting')", id, userId);

let busy = false;
async function work() {
  if (busy) return;
  busy = true;
  try {
    for (const z of all<{ id: number; user_id: string; data: string }>("SELECT id, user_id, data FROM outbox WHERE state = 'waiting' AND send_at <= ? ORDER BY send_at LIMIT 5", now())) {
      if (!run("UPDATE outbox SET state = 'sending' WHERE id = ? AND state = 'waiting'", z.id).changes) continue;
      try {
        await sendNow(z.user_id, JSON.parse(z.data) as Outgoing);
        run("UPDATE outbox SET state = 'sent', sent_at = ? WHERE id = ?", now(), z.id);
        sync.emit({ type: "sent", userId: z.user_id, outboxId: z.id });
      } catch (e) {
        console.log("[photon] sending failed", z.id, (e as Error).message);
        const code = sync.errorCode(e);
        run("UPDATE outbox SET state = 'failed', error = ? WHERE id = ?", code, z.id);
        sync.emit({ type: "sendError", userId: z.user_id, outboxId: z.id, error: code });
      }
    }
  } finally {
    busy = false;
  }
}

async function sendNow(userId: string, d: Outgoing) {
  const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ?", d.accountId, userId);
  if (!a) throw new MailError("not_found", 404);
  const m = await compose(userId, d, a);
  const t = await transport(a);
  try {
    await t.sendMail(m);
  } finally {
    t.close();
  }
  // File it in "Sent" unless the provider does that itself.
  void (async () => {
    try {
      const saves = a.saves_sent;
      if (saves == null || saves === 1) {
        await new Promise((r) => setTimeout(r, 6000));
        const there = await sync.sentPresent(a.id, String(m.messageId));
        if (saves == null) run("UPDATE accounts SET saves_sent = ? WHERE id = ?", there ? 1 : 0, a.id);
        if (there) {
          const f = sync.roleFolder(a.id, "sent");
          if (f) await sync.syncNow(a.id, f.id);
          return;
        }
      }
      await sync.append(a.id, "sent", await raw(m), ["\\Seen"]);
    } catch (e) {
      console.log("[photon] filing sent mail", (e as Error).message);
    }
  })();
  // Mark the original as answered/forwarded, remove the draft.
  if (d.replyToId) void sync.setFlag(userId, [d.replyToId], d.kind === "forward" ? "forwarded" : "answered", true).catch(() => undefined);
  if (d.draftId) {
    const e = one<{ id: string; account_id: number | null; server_uid: number }>("SELECT id, account_id, server_uid FROM drafts WHERE id = ? AND user_id = ?", d.draftId, userId);
    if (e) {
      run("DELETE FROM drafts WHERE id = ?", e.id);
      if (e.server_uid && e.account_id) void sync.deleteByUid(e.account_id, "drafts", e.server_uid).catch(() => undefined);
    }
  }
  for (const x of d.attachments || [])
    if ("upload" in x) {
      try {
        fs.rmSync(uploadPath(userId, x.upload));
        fs.rmSync(uploadPath(userId, x.upload) + ".json");
      } catch {
        /* gone */
      }
    }
  if (d.followUpDays && d.msgid)
    run(
      "INSERT OR REPLACE INTO reminders (account_id, msgid, kind, due_at, thread, subject) VALUES (?, ?, 'followup', ?, ?, ?)",
      a.id, d.msgid, now() + d.followUpDays * 864e5, d.replyToMsgid || d.msgid, d.subject || "",
    );
}
