import { currentIds } from "../mail/resolve.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import crypto from "node:crypto";
import { requireUser, type AppEnv } from "../auth.js";
import { all, now, one, run, tx } from "../db.js";
import { MailError, msPoll, msStart, readSecret, rememberToken, sealSecret, forget, type AccountRow, type Secret } from "../mail/credentials.js";
import { detect, OUTLOOK_PERSONAL_SMTP, PROVIDERS } from "../mail/providers.js";
import * as sync from "../mail/sync.js";
import * as send from "../mail/send.js";
import * as disposable from "../mail/disposable.js";
import * as webmail from "../mail/webmail.js";
import * as push from "../mail/push.js";
import { baseDomain, fetchImage, oneClickUnsubscribe, prepareHtml } from "../mail/html.js";
import { safeFetch } from "../mail/safeFetch.js";
import { htmlToText } from "../mail/text.js";
import { searchAddresses } from "./dav.js";
import * as rules from "../mail/rules.js";
import * as dav from "../dav/sync.js";
import { inviteForCalendar, inviteReply, parseInvite } from "../dav/ical.js";
import * as files from "../dav/files.js";
import { vcardPhoto } from "../dav/vcard.js";
import * as paperless from "../paperless.js";
import * as archive from "../mail/archive.js";
import { paperlessSuggest } from "../ai/features.js";
import dns from "node:dns/promises";

// ---------- helpers ----------
const area = z.enum(["private", "work"]);
const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

function myAccount(userId: string, id: number) {
  const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ?", id, userId);
  if (!a) throw new HTTPException(404, { message: "not_found" });
  return a;
}
function myFolder(userId: string, id: number) {
  const f = one<sync.FolderRow>("SELECT f.* FROM folders f JOIN accounts a ON a.id = f.account_id WHERE f.id = ? AND a.user_id = ?", id, userId);
  if (!f) throw new HTTPException(404, { message: "not_found" });
  return f;
}
function myMessage(userId: string, id: number) {
  const m = one<MessageRow>(
    `SELECT m.*, f.role, f.path FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
     WHERE m.id = ? AND a.user_id = ?`,
    id, userId,
  );
  if (!m) throw new HTTPException(404, { message: "not_found" });
  return m;
}
/** Only ids that belong to the user. */
function ownIds(userId: string, ids: number[]) {
  if (!ids.length) return [];
  return all<{ id: number }>(
    `SELECT m.id FROM messages m JOIN accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.id IN (${ids.map(() => "?").join(",")})`,
    userId, ...ids,
  ).map((r) => r.id);
}

interface MessageRow {
  structure?: string;
  id: number;
  account_id: number;
  folder_id: number;
  uid: number;
  msgid: string;
  subject: string;
  from_name: string;
  from_addr: string;
  to_json: string;
  cc_json: string;
  reply_to: string;
  date: number;
  seen: number;
  flagged: number;
  answered: number;
  forwarded: number;
  draft: number;
  size: number;
  preview: string;
  has_attachments: number;
  thread: string;
  in_reply_to: string;
  refs: string;
  list_info: string;
  category: string;
  role: string;
  path: string;
}

function publicAccount(a: AccountRow) {
  let auth: Secret["kind"] = "password";
  try {
    auth = readSecret(a).kind;
  } catch {
    /* unreadable secret (changed PHOTON_SECRET) */
  }
  const st = sync.connectionState(a.id);
  return {
    id: a.id,
    email: a.email,
    name: a.name,
    label: a.label,
    color: a.color,
    icon: a.icon ?? "",
    provider: a.provider,
    area: a.area,
    enabled: !!a.enabled,
    notify: !!a.notify,
    signature: a.signature,
    imapHost: a.imap_host,
    imapPort: a.imap_port,
    imapTls: !!a.imap_tls,
    smtpHost: a.smtp_host,
    smtpPort: a.smtp_port,
    smtpTls: !!a.smtp_tls,
    username: a.username,
    auth,
    aliases: !!PROVIDERS[a.provider]?.aliases || a.provider === "imap",
    identities: all<{ id: number; email: string; name: string; is_default: number; signature: string }>(
      "SELECT id, email, name, is_default, signature FROM identities WHERE account_id = ? ORDER BY position, id", a.id,
    ).map((i) => ({ id: i.id, email: i.email, name: i.name, isDefault: !!i.is_default, signature: i.signature })),
    state: st.state,
    error: st.error,
    push: st.push,
  };
}

function publicFolder(f: sync.FolderRow) {
  return { id: f.id, accountId: f.account_id, path: f.path, name: f.name, role: f.role, delimiter: f.delimiter, unread: f.unread, total: f.total, complete: !!f.complete, selectable: !!f.selectable };
}

function publicMessage(m: MessageRow & { vip?: number; n?: number; unread_n?: number; flagged_any?: number; snoozed_until?: number | null }) {
  return {
    id: m.id,
    accountId: m.account_id,
    folderId: m.folder_id,
    role: m.role,
    subject: m.subject,
    fromName: m.from_name,
    from: m.from_addr,
    to: JSON.parse(m.to_json || "[]") as { name: string; address: string }[],
    cc: JSON.parse(m.cc_json || "[]") as { name: string; address: string }[],
    replyTo: m.reply_to,
    date: m.date,
    seen: !!m.seen,
    flagged: !!m.flagged,
    answered: !!m.answered,
    forwarded: !!m.forwarded,
    draft: !!m.draft,
    preview: m.preview,
    attachments: !!m.has_attachments,
    thread: m.thread,
    msgid: m.msgid,
    category: m.category,
    list: !!m.list_info,
    vip: !!m.vip,
    count: m.n ?? 1,
    unreadCount: m.unread_n ?? (m.seen ? 0 : 1),
    flaggedAny: !!(m.flagged_any ?? m.flagged),
    snoozedUntil: m.snoozed_until ?? null,
  };
}

const notGone = "f.role NOT IN ('trash','junk')";
/** Written as a list, not per mail: the few open reminders are read once instead of once for every mail. */
const notSnoozed = (ts: number) =>
  `(m.account_id, m.msgid) NOT IN (SELECT r.account_id, r.msgid FROM reminders r WHERE r.kind = 'snooze' AND r.done = 0 AND r.due_at > ${ts})`;

/** SQL condition for a list ("box"). */
function boxCondition(box: string): [string, (string | number)[]] {
  const [kind, arg] = box.split(":");
  const ts = now();
  switch (kind) {
    case "inbox":
      return arg ? [`f.role = 'inbox' AND m.account_id = ? AND ${notSnoozed(ts)}`, [Number(arg)]] : [`f.role = 'inbox' AND ${notSnoozed(ts)}`, []];
    case "folder":
      return ["m.folder_id = ?", [Number(arg)]];
    case "vip":
      return [`c.vip = 1 AND ${notGone} AND f.role != 'sent'`, []];
    case "flagged":
      return [`m.flagged = 1 AND ${notGone}`, []];
    case "unread":
      return ["m.seen = 0 AND f.role = 'inbox'", []];
    case "attachments":
      return [`m.has_attachments = 1 AND ${notGone}`, []];
    case "today":
      return ["m.date > ? AND f.role = 'inbox'", [new Date().setHours(0, 0, 0, 0)]];
    case "invoices":
      return [`m.category = 'invoice' AND ${notGone}`, []];
    case "sent":
    case "drafts":
    case "archive":
    case "trash":
    case "junk":
      return [`f.role = '${kind}'`, []];
    case "snoozed":
      return ["EXISTS (SELECT 1 FROM reminders r WHERE r.msgid = m.msgid AND r.account_id = m.account_id AND r.kind = 'snooze' AND r.done = 0)", []];
    default:
      throw new HTTPException(400, { message: "unknown_box" });
  }
}

function areaCondition(a: string | undefined): [string, string[]] {
  return a === "private" || a === "work" ? [" AND a.area = ?", [a]] : ["", []];
}

/** One mailbox only (the mailbox picked in the sidebar); empty = all mailboxes. */
function accountCondition(v: string | number | undefined | null): [string, number[]] {
  const id = Number(v);
  return Number.isInteger(id) && id > 0 ? [" AND a.id = ?", [id]] : ["", []];
}


// ---------- rules ----------
const ruleSchema = z.object({
  name: z.string().trim().max(120).default(""),
  enabled: z.boolean().default(true),
  accountId: z.number().int().nullable().optional(),
  match: z.enum(["all", "any"]).default("all"),
  conditions: z
    .array(z.object({ field: z.enum(["from", "to", "subject", "text", "any", "list", "ai"]), op: z.enum(["contains", "is", "endsWith", "startsWith", "notContains"]).default("contains"), value: z.string().max(500).default("") }))
    .min(1)
    .max(20),
  actions: z
    .object({
      move: z.number().int().nullable().optional(),
      archive: z.boolean().optional(),
      read: z.boolean().optional(),
      flag: z.boolean().optional(),
      delete: z.boolean().optional(),
      silent: z.boolean().optional(),
      stop: z.boolean().optional(),
      paperless: z.boolean().optional(),
    })
    .refine((a) => a.move || a.archive || a.read || a.flag || a.delete || a.silent || a.paperless, { message: "no_action" }),
});
function publicRule(r: rules.RuleRow) {
  return {
    id: r.id, name: r.name, enabled: !!r.enabled, accountId: r.account_id, match: r.match,
    conditions: JSON.parse(r.conditions) as rules.Condition[], actions: JSON.parse(r.actions) as rules.Actions, hits: r.hits,
  };
}


// ---------- trusted senders (no phishing hints) ----------
/** "address" when this exact sender is trusted, "domain" when its whole domain is, else null. */
function trustOf(userId: string, address: string): "address" | "domain" | null {
  const a = address.toLowerCase();
  const d = baseDomain(a.split("@")[1] || "");
  const rows = all<{ value: string }>("SELECT value FROM trusted_senders WHERE user_id = ? AND value IN (?, ?)", userId, a, `@${d}`);
  if (rows.some((r) => r.value === a)) return "address";
  return rows.length ? "domain" : null;
}

// ---------- phishing hints ----------
const BRANDS = ["paypal", "amazon", "apple", "icloud", "microsoft", "outlook", "netflix", "dhl", "sparkasse", "volksbank", "commerzbank", "deutsche bank", "postbank", "ing", "n26", "telekom", "vodafone", "ebay", "google", "facebook", "instagram", "whatsapp", "dpd", "hermes", "elster", "finanzamt"];
function phishingHints(userId: string, m: MessageRow, misleading: { shown: string; target: string }[]) {
  const out: { kind: "name_address" | "brand" | "reply_to" | "links"; detail: string }[] = [];
  const fromDomain = (m.from_addr.split("@")[1] || "").toLowerCase();
  const own = one("SELECT 1 FROM identities i JOIN accounts a ON a.id = i.account_id WHERE a.user_id = ? AND lower(i.email) = ?", userId, m.from_addr.toLowerCase());
  if (own || !fromDomain) return out;
  const known = one<{ n: number }>("SELECT from_me AS n FROM contacts WHERE user_id = ? AND address = ?", userId, m.from_addr)?.n ?? 0;
  // "PayPal Service <service@paypal.com>" shown as name, sent from somewhere else.
  const nameAddr = /[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/i.exec(m.from_name.slice(0, 300))?.[1];
  if (nameAddr && baseDomain(nameAddr) !== baseDomain(fromDomain)) out.push({ kind: "name_address", detail: `${nameAddr} ≠ ${fromDomain}` });
  const name = m.from_name.toLowerCase();
  const brand = BRANDS.find((b) => new RegExp(`(^|[^a-z])${b}([^a-z]|$)`).test(name));
  if (brand && !baseDomain(fromDomain).includes(brand.replace(/\s+/g, "")) && !known) out.push({ kind: "brand", detail: `${m.from_name} · ${fromDomain}` });
  const replyDomain = (m.reply_to.split("@")[1] || "").toLowerCase().replace(/>.*$/, "");
  if (replyDomain && baseDomain(replyDomain) !== baseDomain(fromDomain) && !m.list_info && !known) out.push({ kind: "reply_to", detail: m.reply_to });
  if (misleading.length) out.push({ kind: "links", detail: misleading.map((x) => `${x.shown} → ${x.target}`).join(", ") });
  return out;
}


// ---------- invitations (.ics in mails) ----------
const inviteCache = new Map<number, string | null>();
/** The iCalendar text of an invitation in this mail, if there is one. */
async function inviteText(m: MessageRow, atts: sync.Part[]) {
  if (inviteCache.has(m.id)) return inviteCache.get(m.id)!;
  let text: string | null = null;
  const st = sync.parts(JSON.parse(m.structure || "{}"));
  const part = st.calendar?.part ?? atts.find((a) => /^(text\/calendar|application\/ics)$/i.test(a.type) || /\.ics$/i.test(a.name))?.part;
  if (part) {
    const buf = await sync.part(m.id, part);
    // Line ends vary in the wild (CR CR LF from some gateways).
    if (buf.length < 512 * 1024) text = buf.toString("utf8").replace(/\r*\n/g, "\r\n");
  }
  if (inviteCache.size > 300) inviteCache.delete(inviteCache.keys().next().value!);
  inviteCache.set(m.id, text);
  return text;
}
function myAddresses(userId: string) {
  return all<{ email: string; name: string }>("SELECT i.email, i.name FROM identities i JOIN accounts a ON a.id = i.account_id WHERE a.user_id = ?", userId).map((x) => ({
    email: x.email.toLowerCase(),
    name: x.name,
  }));
}
async function inviteInfo(userId: string, m: MessageRow, atts: sync.Part[]) {
  const text = await inviteText(m, atts);
  if (!text) return null;
  const inv = parseInvite(text);
  if (!inv || !inv.uid) return null;
  const mine = myAddresses(userId).map((x) => x.email);
  const me = inv.attendees.find((a) => mine.includes(a.email.toLowerCase()));
  const saved = one<{ id: number; collection_id: number; data: string }>(
    `SELECT e.id, e.collection_id, e.data FROM dav_events e JOIN dav_collections c ON c.id = e.collection_id JOIN dav_sources s ON s.id = c.source_id WHERE s.user_id = ? AND e.uid = ? LIMIT 1`,
    userId, inv.uid,
  );
  const savedMe = saved ? parseInvite(saved.data)?.attendees.find((a) => mine.includes(a.email.toLowerCase())) : undefined;
  return {
    ...inv,
    myStatus: (savedMe?.status || me?.status || "").toUpperCase(),
    iAmOrganizer: !!inv.organizer && mine.includes(inv.organizer.email.toLowerCase()),
    savedEventId: saved?.id ?? null,
    savedCollectionId: saved?.collection_id ?? null,
  };
}


// ---------- unsubscribe ----------
/** One-click (RFC 8058) or a mail to the list; else the page to open. null = no way to unsubscribe. */
async function unsubscribe(userId: string, m: MessageRow): Promise<{ ok: boolean; url?: string } | null> {
  let info: { u?: string; post?: string } = {};
  try {
    info = JSON.parse(m.list_info || "{}");
  } catch {
    /* none */
  }
  const links = (info.u || "").match(/<[^>]+>/g)?.map((x) => x.slice(1, -1).trim()) ?? [];
  const https = links.find((l) => /^https:\/\//i.test(l));
  const mailto = links.find((l) => /^mailto:/i.test(l));
  if (https && /one-click/i.test(info.post || "")) {
    if (await oneClickUnsubscribe(https).catch(() => false)) return { ok: true };
  }
  if (mailto) {
    const u = new URL(mailto);
    const to = decodeURIComponent(u.pathname);
    const subject = u.searchParams.get("subject") || "unsubscribe";
    send.enqueue(userId, { accountId: m.account_id, to: [{ address: to }], subject, text: u.searchParams.get("body") || "unsubscribe", kind: "new" }, now());
    return { ok: true };
  }
  const page = https || links.find((l) => /^http:/i.test(l));
  return page ? { ok: false, url: page } : null;
}

// ---------- sender pictures ----------
const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com", "outlook.com", "hotmail.com", "hotmail.de", "live.com", "live.de", "msn.com", "yahoo.com", "yahoo.de",
  "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "web.de", "t-online.de", "freenet.de", "posteo.de", "posteo.net", "mailbox.org", "aol.com", "aol.de", "proton.me", "protonmail.com",
  "tutanota.com", "tuta.io", "arcor.de", "online.de", "1und1.de", "magenta.de", "vodafone.de", "ymail.com", "mail.de", "kabelmail.de",
]);
const pictureJobs = new Map<string, Promise<{ type: string; data: Buffer } | null>>();
async function domainPicture(domain: string) {
  const key = `d:${domain}`;
  const cached = one<{ type: string; data: Uint8Array | null; fetched_at: number }>("SELECT type, data, fetched_at FROM sender_images WHERE key = ?", key);
  if (cached && now() - cached.fetched_at < (cached.data ? 30 : 7) * 864e5) return cached.data ? { type: cached.type, data: Buffer.from(cached.data) } : null;
  let job = pictureJobs.get(key);
  if (!job) {
    job = (async () => {
      let found: { type: string; data: Buffer } | null = null;
      // BIMI: the brand logo a sender publishes in DNS (SVG).
      try {
        const txt = (await dns.resolveTxt(`default._bimi.${domain}`)).map((r) => r.join("")).find((r) => /v=BIMI1/i.test(r));
        const l = txt ? /l=(https:[^;\s]+)/i.exec(txt)?.[1] : null;
        if (l) {
          // The address comes from the sender's DNS: public hosts only, and never more than a logo's worth of data.
          const { status, data: b } = await safeFetch(l, { httpsOnly: true, redirects: 3, maxBytes: 64 * 1024, timeoutMs: 8000 });
          if (status >= 200 && status < 300 && /<svg/i.test(b.toString("utf8", 0, 2000))) found = { type: "image/svg+xml", data: b };
        }
      } catch {
        /* no BIMI */
      }
      // Else the site's own icon.
      for (const u of [`https://${domain}/apple-touch-icon.png`, `https://www.${domain}/apple-touch-icon.png`, `https://${domain}/favicon.ico`, `https://www.${domain}/favicon.ico`]) {
        if (found) break;
        try {
          const img = await fetchImage(u);
          if (img.data.length > 100 && img.data.length < 512 * 1024) found = img;
        } catch {
          /* next */
        }
      }
      run("INSERT OR REPLACE INTO sender_images (key, type, data, fetched_at) VALUES (?, ?, ?, ?)", key, found?.type ?? "", found?.data ?? null, now());
      return found;
    })().finally(() => pictureJobs.delete(key));
    pictureJobs.set(key, job);
  }
  return job;
}


// ---------- PDF ----------
const fileName = (s: string) => (s || "Mail").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "Mail";
const pdfOf = (m: MessageRow) => archive.mailAsPdf(m);

// ---------- undo ----------
type UndoEntry = { userId: string; until: number; moves?: sync.MoveRecord[]; flags?: { ids: number[]; field: sync.FlagField; on: boolean } };
const undoStore = new Map<string, UndoEntry>();
function remember(e: Omit<UndoEntry, "until">) {
  const token = crypto.randomBytes(12).toString("base64url");
  for (const [k, v] of undoStore) if (v.until < now()) undoStore.delete(k);
  undoStore.set(token, { ...e, until: now() + 10 * 60000 });
  return token;
}

// ---------- events for open apps ----------
let watchers = 0;
disposable.setViewers(() => watchers);

const actionSchema = z.object({
  ids: z.array(z.number().int()).min(1).max(2000),
  action: z.enum(["seen", "unseen", "flag", "unflag", "archive", "delete", "purge", "spam", "notSpam", "inbox", "move", "mute", "unmute"]),
  target: z.number().int().optional(),
});

const viewSize = { width: z.number().int().min(300).max(1600), height: z.number().int().min(300).max(1400) };

const serverSchema = z.object({
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535),
  imapTls: z.boolean(),
  smtpHost: z.string().trim().min(1).max(255),
  smtpPort: z.number().int().min(1).max(65535),
  smtpTls: z.boolean(),
  username: z.string().trim().min(1).max(255),
});

const outgoingSchema = z.object({
  accountId: z.number().int(),
  from: z.string().max(320).optional(),
  to: z.array(z.object({ name: z.string().max(200).optional(), address: z.string().email() })).max(200),
  cc: z.array(z.object({ name: z.string().max(200).optional(), address: z.string().email() })).max(200).optional(),
  bcc: z.array(z.object({ name: z.string().max(200).optional(), address: z.string().email() })).max(200).optional(),
  subject: z.string().max(998).optional(),
  html: z.string().max(5_000_000).optional(),
  text: z.string().max(5_000_000).optional(),
  attachments: z
    .array(z.union([z.object({ upload: z.string().max(64) }), z.object({ message: z.number().int(), part: z.string().max(40), name: z.string().max(255).optional(), type: z.string().max(120).optional() })]))
    .max(50)
    .optional(),
  replyToId: z.number().int().optional(),
  kind: z.enum(["reply", "forward", "new"]).optional(),
  draftId: z.string().max(64).optional(),
  followUpDays: z.number().int().min(1).max(60).optional(),
});

function nextPosition(userId: string) {
  return (one<{ p: number | null }>("SELECT max(position) AS p FROM accounts WHERE user_id = ?", userId)?.p ?? -1) + 1;
}

function insertAccount(userId: string, o: {
  email: string; name: string; label: string; color: string; provider: string; area: "private" | "work";
  imapHost: string; imapPort: number; imapTls: boolean; smtpHost: string; smtpPort: number; smtpTls: boolean; username: string;
  secret: Secret; savesSent: 0 | 1 | null;
}) {
  if (one("SELECT 1 FROM accounts WHERE user_id = ? AND lower(email) = lower(?)", userId, o.email)) throw new HTTPException(409, { message: "mailbox_exists" });
  return tx(() => {
    const r = run(
      `INSERT INTO accounts (user_id, email, name, label, color, provider, area, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, username, secret_enc, saves_sent, position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, o.email.toLowerCase(), o.name, o.label, o.color, o.provider, o.area, o.imapHost, o.imapPort, o.imapTls ? 1 : 0, o.smtpHost, o.smtpPort,
      o.smtpTls ? 1 : 0, o.username, sealSecret(o.secret), o.savesSent, nextPosition(userId), now(),
    );
    const id = Number(r.lastInsertRowid);
    run("INSERT INTO identities (account_id, email, name, is_default, position) VALUES (?, ?, ?, 1, 0)", id, o.email.toLowerCase(), o.name);
    return id;
  });
}

function mailError(e: unknown): never {
  if (e instanceof MailError) throw new HTTPException(e.status, { message: e.code });
  throw e;
}

export const mailRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .onError((err, c) => {
    if (err instanceof MailError) return c.json({ error: err.code, detail: err.message !== err.code ? err.message : undefined }, err.status);
    throw err;
  })

  // ---- Mailboxes ------------------------------------------------------------
  .post("/detect", async (c) => {
    const { email } = z.object({ email: z.string().trim().max(320) }).parse(await c.req.json());
    try {
      return c.json(await detect(email));
    } catch (e) {
      if ((e as Error).message === "invalid_email") throw new HTTPException(400, { message: "invalid_email" });
      throw e;
    }
  })

  .get("/accounts", (c) => {
    const rows = all<AccountRow>("SELECT * FROM accounts WHERE user_id = ? ORDER BY position, id", c.get("user").id);
    return c.json(rows.map(publicAccount));
  })

  /** Add a mailbox with password (tests IMAP and SMTP first). */
  .post("/accounts", async (c) => {
    const user = c.get("user");
    const b = serverSchema
      .extend({
        email: z.string().trim().email().max(320),
        name: z.string().trim().max(120).default(""),
        label: z.string().trim().max(60).default(""),
        color: colorSchema.optional(),
        provider: z.string().max(30).default("imap"),
        area: area.default("private"),
        password: z.string().min(1).max(500),
        savesSent: z.union([z.literal(0), z.literal(1), z.null()]).default(null),
      })
      .parse(await c.req.json());
    const imap = await sync.testImap({ host: b.imapHost, port: b.imapPort, tls: b.imapTls, user: b.username, pass: b.password });
    if (!imap.ok) return c.json({ error: imap.error, stage: "imap", detail: imap.detail }, 400);
    const smtp = await send.testSmtp({ host: b.smtpHost, port: b.smtpPort, tls: b.smtpTls, user: b.username, pass: b.password });
    if (!smtp.ok) return c.json({ error: smtp.error, stage: "smtp", detail: smtp.detail }, 400);
    const id = insertAccount(user.id, {
      ...b,
      color: b.color ?? PROVIDERS[b.provider]?.color ?? "#2563eb",
      secret: { kind: "password", password: b.password },
    });
    sync.startAccount(id);
    return c.json(publicAccount(myAccount(user.id, id)), 201);
  })

  /** Microsoft sign-in, step 1: a code to enter at microsoft.com/devicelogin. */
  .post("/accounts/microsoft/start", async (c) => {
    const { email } = z.object({ email: z.string().trim().email() }).parse(await c.req.json());
    try {
      return c.json(await msStart(c.get("user").id, email.toLowerCase()));
    } catch (e) {
      mailError(e);
    }
  })

  /** Step 2: ask whether the code was confirmed. When it was, the mailbox is created (or its sign-in renewed). */
  .post("/accounts/microsoft/poll", async (c) => {
    const user = c.get("user");
    const b = z
      .object({
        id: z.string().max(64),
        email: z.string().trim().email(),
        name: z.string().trim().max(120).default(""),
        label: z.string().trim().max(60).default(""),
        area: area.default("work"),
        accountId: z.number().int().optional(),
      })
      .parse(await c.req.json());
    let r;
    try {
      r = await msPoll(user.id, b.id);
    } catch (e) {
      mailError(e);
    }
    if (r.waiting) return c.json({ waiting: true });
    const p = PROVIDERS.outlook;
    const smtp = r.secret.kind === "microsoft" && r.secret.tenant === "consumers" ? OUTLOOK_PERSONAL_SMTP : p.smtp;
    // Sending can be blocked although receiving works: the mailbox is connected anyway, the app says what does not work.
    const sendCheck = async () => {
      const s = await send.testSmtp({ host: smtp[0], port: smtp[1], tls: !!smtp[2], user: r.username, accessToken: r.token });
      return s.ok ? undefined : s.error;
    };
    if (b.accountId) {
      // Renew the sign-in of an existing mailbox.
      const a = myAccount(user.id, b.accountId);
      run(
        "UPDATE accounts SET secret_enc = ?, username = ?, smtp_host = ?, smtp_port = ?, smtp_tls = ? WHERE id = ?",
        sealSecret(r.secret), r.username, smtp[0], smtp[1], smtp[2], a.id,
      );
      forget(a.id);
      rememberToken(a.id, r.token, r.until);
      sync.startAccount(a.id);
      return c.json({ waiting: false, account: publicAccount(myAccount(user.id, a.id)), sendError: await sendCheck() });
    }
    const imap = await sync.testImap({ host: p.imap[0], port: p.imap[1], tls: !!p.imap[2], user: r.username, accessToken: r.token });
    // The sign-in itself just worked, so a refusal here means IMAP is off for this mailbox (the default at Outlook.com).
    if (!imap.ok) return c.json({ error: imap.error === "mail_auth" ? "ms_imap_off" : imap.error, stage: "imap", detail: imap.detail }, 400);
    const id = insertAccount(user.id, {
      email: b.email, name: b.name, label: b.label, color: p.color, provider: "outlook", area: b.area,
      imapHost: p.imap[0], imapPort: p.imap[1], imapTls: !!p.imap[2], smtpHost: smtp[0], smtpPort: smtp[1], smtpTls: !!smtp[2],
      username: r.username, secret: r.secret, savesSent: 1,
    });
    rememberToken(id, r.token, r.until);
    sync.startAccount(id);
    return c.json({ waiting: false, account: publicAccount(myAccount(user.id, id)), sendError: await sendCheck() });
  })

  .post("/accounts/disposable", async (c) => {
    const b = z.object({ name: z.string().max(40).default(""), area: area.default("private") }).parse(await c.req.json());
    try {
      const r = await disposable.create(c.get("user").id, b.name, b.area);
      return c.json(publicAccount(myAccount(c.get("user").id, r.id)), 201);
    } catch (e) {
      mailError(e);
    }
  })

  // ---- Outlook.com through the server browser ---------------------------------
  .get("/webmail", (c) => c.json({ available: webmail.available() }))

  .post("/webmail", async (c) => {
    const b = z
      .object({ email: z.string().trim().email().max(320).optional(), name: z.string().trim().max(120).default(""), accountId: z.number().int().optional(), variant: z.enum(["private", "work"]).default("private"), ...viewSize })
      .refine((x) => !!x.email || !!x.accountId)
      .parse(await c.req.json());
    const user = c.get("user");
    if (!b.accountId && one("SELECT 1 FROM accounts WHERE user_id = ? AND lower(email) = lower(?)", user.id, b.email!)) throw new HTTPException(409, { message: "mailbox_exists" });
    return c.json({ id: await webmail.view(user.id, { email: b.email ?? "", name: b.name, accountId: b.accountId, variant: b.variant }, { width: b.width, height: b.height }) });
  })

  /** The live picture of the page and where it stands. */
  .get("/webmail/:id/events", (c) => {
    const page = webmail.pageFor(c.get("user").id, c.req.param("id"));
    const size = z.object({ width: z.coerce.number().pipe(viewSize.width), height: z.coerce.number().pipe(viewSize.height), density: z.coerce.number().min(1).max(2).default(1) }).parse(c.req.query());
    return streamSSE(c, async (stream) => {
      const state = () => JSON.stringify({ host: webmail.hostOf(page.url), signedIn: page.signedIn, closed: page.closed });
      const viewer = {
        frame: (f: webmail.Frame) => stream.writeSSE({ event: "frame", data: JSON.stringify(f) }),
        state: () => void stream.writeSSE({ event: "state", data: state() }),
      };
      stream.onAbort(() => void page.unwatch(viewer));
      await stream.writeSSE({ event: "state", data: state() });
      await page.watch(viewer, size);
      while (!stream.aborted && !page.closed && page.viewer === viewer) {
        await stream.sleep(5000);
        await stream.writeSSE({ event: "state", data: state() });
      }
      await page.unwatch(viewer);
    });
  })

  .post("/webmail/:id/input", async (c) => {
    const xy = { x: z.number().min(0).max(3000), y: z.number().min(0).max(3000) };
    const { events } = z
      .object({
        events: z
          .array(
            z.discriminatedUnion("type", [
              z.object({ type: z.literal("tap"), ...xy }),
              z.object({ type: z.literal("wheel"), ...xy, dx: z.number().min(-5000).max(5000), dy: z.number().min(-5000).max(5000) }),
              z.object({ type: z.literal("text"), text: z.string().max(20000) }),
              z.object({ type: z.literal("key"), key: z.string().max(20) }),
            ]),
          )
          .max(100),
      })
      .parse(await c.req.json());
    return c.json(await webmail.pageFor(c.get("user").id, c.req.param("id")).input(events));
  })

  .post("/webmail/:id/finish", async (c) => {
    const user = c.get("user");
    const id = await webmail.finish(webmail.pageFor(user.id, c.req.param("id")), (o) =>
      insertAccount(user.id, {
        ...o, label: "", color: PROVIDERS.outlook.color, provider: "outlookweb", area: "private",
        imapHost: "", imapPort: 0, imapTls: true, smtpHost: "", smtpPort: 0, smtpTls: true, username: o.email, savesSent: null,
      }),
    );
    return c.json(publicAccount(myAccount(user.id, id)));
  })

  .delete("/webmail/:id", async (c) => {
    await webmail.leave(webmail.pageFor(c.get("user").id, c.req.param("id")));
    return c.json({ ok: true });
  })

  .get("/accounts/:id/webmail-diagnosis", async (c) => c.json(await webmail.diagnosis(c.get("user").id, Number(c.req.param("id")))))

  .patch("/accounts/:id", async (c) => {
    const user = c.get("user");
    const a = myAccount(user.id, Number(c.req.param("id")));
    const b = z
      .object({
        name: z.string().trim().max(120).optional(),
        label: z.string().trim().max(60).optional(),
        color: colorSchema.optional(),
        icon: z.string().max(30).regex(/^[a-z0-9-]*$/).optional(),
        area: area.optional(),
        signature: z.string().max(400000).optional(),
        enabled: z.boolean().optional(),
        notify: z.boolean().optional(),
        password: z.string().min(1).max(500).optional(),
        server: serverSchema.optional(),
      })
      .parse(await c.req.json());
    let restart = false;
    if (b.password || b.server) {
      const s = b.server ?? { imapHost: a.imap_host, imapPort: a.imap_port, imapTls: !!a.imap_tls, smtpHost: a.smtp_host, smtpPort: a.smtp_port, smtpTls: !!a.smtp_tls, username: a.username };
      const old = readSecret(a);
      const pass = b.password ?? (old.kind === "password" ? old.password : "");
      if (old.kind === "password" || b.password) {
        const imap = await sync.testImap({ host: s.imapHost, port: s.imapPort, tls: s.imapTls, user: s.username, pass });
        if (!imap.ok) return c.json({ error: imap.error, stage: "imap", detail: imap.detail }, 400);
        const smtp = await send.testSmtp({ host: s.smtpHost, port: s.smtpPort, tls: s.smtpTls, user: s.username, pass });
        if (!smtp.ok) return c.json({ error: smtp.error, stage: "smtp", detail: smtp.detail }, 400);
      }
      run(
        "UPDATE accounts SET imap_host = ?, imap_port = ?, imap_tls = ?, smtp_host = ?, smtp_port = ?, smtp_tls = ?, username = ?, secret_enc = ? WHERE id = ?",
        s.imapHost, s.imapPort, s.imapTls ? 1 : 0, s.smtpHost, s.smtpPort, s.smtpTls ? 1 : 0, s.username,
        b.password ? sealSecret({ kind: "password", password: b.password }) : a.secret_enc, a.id,
      );
      restart = true;
    }
    run(
      `UPDATE accounts SET name = COALESCE(?, name), label = COALESCE(?, label), color = COALESCE(?, color), area = COALESCE(?, area),
       signature = COALESCE(?, signature), enabled = COALESCE(?, enabled), notify = COALESCE(?, notify), icon = COALESCE(?, icon) WHERE id = ?`,
      b.name ?? null, b.label ?? null, b.color ?? null, b.area ?? null, b.signature ?? null,
      b.enabled === undefined ? null : b.enabled ? 1 : 0, b.notify === undefined ? null : b.notify ? 1 : 0, b.icon ?? null, a.id,
    );
    if (b.name !== undefined) run("UPDATE identities SET name = ? WHERE account_id = ? AND lower(email) = lower(?)", b.name, a.id, a.email);
    if (b.enabled === false) await sync.stopAccount(a.id);
    else if (restart || (b.enabled === true && !a.enabled)) sync.startAccount(a.id);
    return c.json(publicAccount(myAccount(user.id, a.id)));
  })

  .put("/accounts/order", async (c) => {
    const { ids } = z.object({ ids: z.array(z.number().int()).max(200) }).parse(await c.req.json());
    const user = c.get("user");
    tx(() => ids.forEach((id, i) => run("UPDATE accounts SET position = ? WHERE id = ? AND user_id = ?", i, id, user.id)));
    return c.json({ ok: true });
  })

  .delete("/accounts/:id", async (c) => {
    const user = c.get("user");
    const a = myAccount(user.id, Number(c.req.param("id")));
    if (sync.foreign[a.provider]) await sync.foreign[a.provider].dispose(a.id);
    else await sync.stopAccount(a.id);
    forget(a.id);
    run("DELETE FROM accounts WHERE id = ?", a.id);
    return c.json({ ok: true });
  })

  /** Sync again: one mailbox/folder or all of them. */
  .post("/sync", async (c) => {
    const user = c.get("user");
    const b = z.object({ accountId: z.number().int().optional(), folderId: z.number().int().optional() }).parse(await c.req.json().catch(() => ({})));
    if (b.folderId) {
      const f = myFolder(user.id, b.folderId);
      await Promise.resolve(sync.syncNow(f.account_id, f.id)).catch(() => undefined);
    } else
      for (const a of all<AccountRow>("SELECT * FROM accounts WHERE user_id = ? AND enabled = 1", user.id)) {
        if (b.accountId && a.id !== b.accountId) continue;
        if (sync.connectionState(a.id).state === "error" || sync.connectionState(a.id).state === "off") sync.startAccount(a.id);
        else void Promise.resolve(sync.syncNow(a.id)).catch(() => undefined);
      }
    return c.json({ ok: true });
  })

  // ---- Identities (aliases) ---------------------------------------------------
  .post("/accounts/:id/identities", async (c) => {
    const user = c.get("user");
    const a = myAccount(user.id, Number(c.req.param("id")));
    const b = z.object({ email: z.string().trim().email().max(320), name: z.string().trim().max(120).default(""), isDefault: z.boolean().default(false) }).parse(await c.req.json());
    if (one("SELECT 1 FROM identities WHERE account_id = ? AND lower(email) = lower(?)", a.id, b.email)) throw new HTTPException(409, { message: "alias_exists" });
    tx(() => {
      if (b.isDefault) run("UPDATE identities SET is_default = 0 WHERE account_id = ?", a.id);
      const pos = (one<{ p: number | null }>("SELECT max(position) AS p FROM identities WHERE account_id = ?", a.id)?.p ?? 0) + 1;
      run("INSERT INTO identities (account_id, email, name, is_default, position) VALUES (?, ?, ?, ?, ?)", a.id, b.email.toLowerCase(), b.name || a.name, b.isDefault ? 1 : 0, pos);
    });
    return c.json(publicAccount(myAccount(user.id, a.id)), 201);
  })

  .patch("/identities/:id", async (c) => {
    const user = c.get("user");
    const i = one<{ id: number; account_id: number }>(
      "SELECT i.id, i.account_id FROM identities i JOIN accounts a ON a.id = i.account_id WHERE i.id = ? AND a.user_id = ?", Number(c.req.param("id")), user.id,
    );
    if (!i) throw new HTTPException(404, { message: "not_found" });
    const b = z.object({ name: z.string().trim().max(120).optional(), isDefault: z.literal(true).optional(), signature: z.string().max(400000).optional() }).parse(await c.req.json());
    tx(() => {
      if (b.name !== undefined) run("UPDATE identities SET name = ? WHERE id = ?", b.name, i.id);
      if (b.signature !== undefined) run("UPDATE identities SET signature = ? WHERE id = ?", b.signature, i.id);
      if (b.isDefault) {
        run("UPDATE identities SET is_default = 0 WHERE account_id = ?", i.account_id);
        run("UPDATE identities SET is_default = 1 WHERE id = ?", i.id);
      }
    });
    return c.json(publicAccount(myAccount(user.id, i.account_id)));
  })

  .delete("/identities/:id", (c) => {
    const user = c.get("user");
    const i = one<{ id: number; account_id: number; email: string; is_default: number }>(
      "SELECT i.* FROM identities i JOIN accounts a ON a.id = i.account_id WHERE i.id = ? AND a.user_id = ?", Number(c.req.param("id")), user.id,
    );
    if (!i) throw new HTTPException(404, { message: "not_found" });
    const a = myAccount(user.id, i.account_id);
    if (i.email.toLowerCase() === a.email.toLowerCase()) throw new HTTPException(400, { message: "alias_is_mailbox" });
    tx(() => {
      run("DELETE FROM identities WHERE id = ?", i.id);
      if (i.is_default) run("UPDATE identities SET is_default = 1 WHERE account_id = ? AND lower(email) = lower(?)", a.id, a.email);
    });
    return c.json(publicAccount(a));
  })

  // ---- Overview: mailboxes, folders, counters ----------------------------------
  .get("/overview", (c) => {
    const user = c.get("user");
    const [ac, ap] = areaCondition(c.req.query("area"));
    const accounts = all<AccountRow>(`SELECT * FROM accounts a WHERE a.user_id = ?${ac} ORDER BY position, id`, user.id, ...ap);
    const ids = accounts.map((a) => a.id);
    const folders = ids.length
      ? all<sync.FolderRow>(`SELECT * FROM folders WHERE account_id IN (${ids.map(() => "?").join(",")}) ORDER BY path`, ...ids).map(publicFolder)
      : [];
    const ts = now();
    // Counters follow the mailbox picked in the sidebar (if any); the list of mailboxes doesn't.
    const picked = accountCondition(c.req.query("account"))[1][0];
    const today = new Date().setHours(0, 0, 0, 0);
    // All counters in one pass over the narrow index (messages_list), per mailbox.
    const tally = all<{ id: number; inbox: number; vip: number; flagged: number; drafts: number; today: number }>(
      `SELECT m.account_id AS id,
         sum(CASE WHEN f.role = 'inbox' AND m.seen = 0 AND ${notSnoozed(ts)} THEN 1 ELSE 0 END) AS inbox,
         sum(CASE WHEN f.role = 'inbox' AND m.seen = 0 AND EXISTS (SELECT 1 FROM contacts c WHERE c.user_id = a.user_id AND c.address = m.from_addr AND c.vip = 1) THEN 1 ELSE 0 END) AS vip,
         sum(CASE WHEN m.flagged = 1 AND ${notGone} THEN 1 ELSE 0 END) AS flagged,
         sum(CASE WHEN f.role = 'drafts' THEN 1 ELSE 0 END) AS drafts,
         sum(CASE WHEN f.role = 'inbox' AND m.seen = 0 AND m.date > ? THEN 1 ELSE 0 END) AS today
       FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
       WHERE a.user_id = ?${ac} AND (m.seen = 0 OR m.flagged = 1 OR f.role = 'drafts') GROUP BY m.account_id`,
      today, user.id, ...ap,
    );
    const snoozed = all<{ id: number; n: number }>(
      `SELECT m.account_id AS id, count(DISTINCT m.id) AS n FROM reminders r JOIN messages m ON m.msgid = r.msgid AND m.account_id = r.account_id
       JOIN accounts a ON a.id = m.account_id WHERE a.user_id = ?${ac} AND r.kind = 'snooze' AND r.done = 0 GROUP BY m.account_id`,
      user.id, ...ap,
    );
    const mine = picked ? tally.filter((x) => x.id === picked) : tally;
    const sum = (k: "inbox" | "vip" | "flagged" | "drafts" | "today") => mine.reduce((n, x) => n + x[k], 0);
    const unreadBy = Object.fromEntries(tally.filter((x) => x.inbox).map((x) => [x.id, x.inbox]));
    return c.json({
      accounts: accounts.map(publicAccount),
      folders,
      unreadByAccount: unreadBy,
      counts: {
        inbox: sum("inbox"),
        vip: sum("vip"),
        flagged: sum("flagged"),
        drafts: sum("drafts"),
        snoozed: snoozed.reduce((n, x) => n + (picked && x.id !== picked ? 0 : x.n), 0),
        today: sum("today"),
      },
      outbox: send.outbox(user.id),
    });
  })

  // ---- Lists -------------------------------------------------------------------
  .get("/list", (c) => {
    const user = c.get("user");
    const box = c.req.query("box") || "inbox";
    const before = Number(c.req.query("before")) || 9e15;
    const q = (c.req.query("q") || "").trim();
    const category = c.req.query("category") || "";
    const onlyUnread = c.req.query("unread") === "1";
    const threads = c.req.query("threads") !== "0" && !box.startsWith("drafts");
    const limit = Math.min(Number(c.req.query("limit")) || 60, 200);
    const [ac0, ap0] = areaCondition(c.req.query("area"));
    const [sc, sp] = accountCondition(c.req.query("account"));
    const ac = ac0 + sc;
    const ap: (string | number)[] = [...ap0, ...sp];
    let cond: string;
    let params: (string | number)[];
    if (q && box === "search") {
      cond = notGone;
      params = [];
    } else [cond, params] = boxCondition(box);
    if (box.startsWith("folder:")) myFolder(user.id, Number(box.split(":")[1]));
    if (onlyUnread) cond += " AND m.seen = 0";
    if (category === "important") cond += " AND m.category = ''";
    else if (["invoice", "newsletter", "notification"].includes(category)) cond += ` AND m.category = '${category}'`;
    let fts = "";
    const ftsParams: string[] = [];
    if (q) {
      // Every word as a prefix, all words must match.
      const terms = q
        .split(/\s+/)
        .map((w) => w.replace(/["*^():]/g, ""))
        .filter(Boolean)
        .map((w) => `"${w}"*`)
        .join(" ");
      if (terms) {
        fts = " AND m.id IN (SELECT rowid FROM message_search WHERE message_search MATCH ?)";
        ftsParams.push(terms);
      }
    }
    const COLUMNS = `m.*, f.role, f.path, COALESCE(c.vip, 0) AS vip,
        (SELECT r.due_at FROM reminders r WHERE r.msgid = m.msgid AND r.account_id = m.account_id AND r.kind = 'snooze' AND r.done = 0) AS snoozed_until`;
    const from = `FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
      LEFT JOIN contacts c ON c.user_id = a.user_id AND c.address = m.from_addr`;
    const where = `WHERE a.user_id = ?${ac} AND ${cond}${fts}`;
    const p = [user.id, ...ap, ...params, ...ftsParams];
    let rows: (MessageRow & { vip: number; n?: number; unread_n?: number; flagged_any?: number })[];
    if (threads && !q) {
      // First the conversations from the narrow index (messages_list), then the full rows of this page only.
      // `id` belongs to the newest mail: SQLite takes bare columns from the row that holds the max().
      rows = all(
        `WITH hits AS (SELECT m.id, m.thread, m.date, m.seen, m.flagged ${from} ${where}),
         top AS (SELECT id, max(date) AS newest, count(*) AS n, sum(1 - seen) AS unread_n, sum(flagged) > 0 AS flagged_any
           FROM hits GROUP BY thread HAVING max(date) < ? ORDER BY newest DESC LIMIT ?)
         SELECT ${COLUMNS}, top.n, top.unread_n, top.flagged_any FROM top CROSS JOIN messages m ON m.id = top.id JOIN folders f ON f.id = m.folder_id
         JOIN accounts a ON a.id = m.account_id LEFT JOIN contacts c ON c.user_id = a.user_id AND c.address = m.from_addr ORDER BY m.date DESC`,
        ...p, before, limit,
      );
    } else {
      rows = all(`SELECT ${COLUMNS} ${from} ${where} AND m.date < ? ORDER BY m.date DESC LIMIT ?`, ...p, before, limit);
    }
    const folder = box.startsWith("folder:") ? one<sync.FolderRow>("SELECT * FROM folders WHERE id = ?", Number(box.split(":")[1])) : undefined;
    return c.json({ messages: rows.map(publicMessage), more: rows.length === limit, complete: folder ? !!folder.complete : true });
  })

  /** All mails of a conversation (own replies included), oldest first. */
  .get("/threads/:id", (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const inBin = ["trash", "junk"].includes(m.role);
    const rows = all<MessageRow & { vip: number }>(
      `SELECT m.*, f.role, f.path, COALESCE(c.vip, 0) AS vip FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
       LEFT JOIN contacts c ON c.user_id = a.user_id AND c.address = m.from_addr
       WHERE a.user_id = ? AND m.thread = ? ${inBin ? "" : `AND ${notGone}`} AND f.role NOT IN ('all','flagged','important') ORDER BY m.date`,
      user.id, m.thread,
    );
    // The same mail can lie in two folders (e.g. sent to yourself): keep one.
    const seen = new Set<string>();
    const out = rows.filter((r) => {
      const k = r.msgid || String(r.id);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const muted = !!one("SELECT 1 FROM muted_threads WHERE user_id = ? AND thread = ?", user.id, m.thread);
    return c.json({ thread: m.thread, muted, messages: (out.length ? out : [m as MessageRow & { vip: number }]).map(publicMessage) });
  })

  /** Load older mails of a folder from the server. */
  .post("/folders/:id/older", async (c) => {
    const f = myFolder(c.get("user").id, Number(c.req.param("id")));
    await sync.loadOlder(f.id);
    return c.json({ ok: true });
  })

  .post("/folders", async (c) => {
    const user = c.get("user");
    const b = z.object({ accountId: z.number().int(), name: z.string().trim().min(1).max(80), parentId: z.number().int().nullable().default(null) }).parse(await c.req.json());
    myAccount(user.id, b.accountId);
    const name = b.name.replace(/[/\\*%]/g, "");
    if (!name) throw new HTTPException(400, { message: "invalid" });
    const id = await sync.createFolder(user.id, b.accountId, name, b.parentId);
    return c.json({ ok: true, id }, 201);
  })
  .patch("/folders/:id", async (c) => {
    const user = c.get("user");
    const f = myFolder(user.id, Number(c.req.param("id")));
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(await c.req.json());
    await sync.renameFolder(user.id, f.id, name.replace(/[/\\*%]/g, ""));
    return c.json({ ok: true });
  })
  .delete("/folders/:id", async (c) => {
    const user = c.get("user");
    const f = myFolder(user.id, Number(c.req.param("id")));
    await sync.deleteFolder(user.id, f.id);
    return c.json({ ok: true });
  })
  .post("/folders/:id/empty", async (c) => {
    const user = c.get("user");
    const f = myFolder(user.id, Number(c.req.param("id")));
    await sync.emptyFolder(user.id, f.id);
    return c.json({ ok: true });
  })

  // ---- Reading -------------------------------------------------------------------
  .get("/messages/:id", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const b = await sync.body(m.id);
    const atts = JSON.parse(b.attachments || "[]") as sync.Part[];
    const contact = one<{ vip: number; blocked: number; images: number; name: string }>("SELECT vip, blocked, images, name FROM contacts WHERE user_id = ? AND address = ?", user.id, m.from_addr);
    const prefs = JSON.parse(user.prefs || "{}") as { mailImages?: "always" | "ask" };
    const images = c.req.query("images") === "1" || !!contact?.images || prefs.mailImages !== "ask";
    const prepared = b.html ? prepareHtml(b.html, { id: m.id, inline: atts.filter((a) => a.inline && a.cid), images }) : null;
    const trusted = trustOf(user.id, m.from_addr);
    // Trusted: no warning box and no red outline around links.
    if (prepared && trusted) prepared.styles = prepared.styles.replace(/\s*a\[data-photon-warn\]\{[^}]*\}/g, "");
    const headers = JSON.parse(b.headers || "{}") as Record<string, string>;
    let unsubscribe: string | null = null;
    try {
      const li = m.list_info ? (JSON.parse(m.list_info) as { u?: string }) : null;
      unsubscribe = li?.u ? "available" : null;
    } catch {
      /* none */
    }
    return c.json({
      message: publicMessage({ ...m, vip: contact?.vip ?? 0 }),
      text: b.text || (b.html ? htmlToText(b.html) : ""),
      html: prepared?.html ?? null,
      styles: prepared?.styles ?? "",
      blockedImages: prepared?.blocked ?? 0,
      trackers: prepared?.trackers ?? 0,
      attachments: atts.filter((a) => !a.inline || !prepared || !b.html.includes(`cid:${a.cid}`)),
      unsubscribe,
      contact: { vip: !!contact?.vip, blocked: !!contact?.blocked, images: !!contact?.images },
      mailer: headers["x-mailer"] || null,
      warnings: trusted ? [] : phishingHints(user.id, m, prepared?.misleading ?? []),
      trusted,
      senderDomain: baseDomain(m.from_addr.split("@")[1] || ""),
      invite: await inviteInfo(user.id, m, atts).catch((e) => (console.warn(`[photon] invite ${m.id}: ${(e as Error).message}`), null)),
    });
  })

  /** Unsubscribe from a newsletter: one-click POST, a mail to the list's address, or a page to open. */
  .post("/messages/:id/unsubscribe", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const r = await unsubscribe(user.id, m);
    if (r === null) throw new HTTPException(404, { message: "no_unsubscribe" });
    return c.json(r);
  })

  .get("/messages/:id/parts/:part", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const partId = c.req.param("part");
    const b = await sync.body(m.id);
    const meta = (JSON.parse(b.attachments || "[]") as sync.Part[]).find((a) => a.part === partId);
    const data = await sync.part(m.id, partId);
    const type = (meta?.type || "application/octet-stream").toLowerCase();
    const inline = c.req.query("inline") === "1";
    // Only harmless types are shown inline; HTML/SVG never (they could run scripts on our origin).
    const safeInline = /^(image\/(png|jpe?g|gif|webp|heic|avif)|application\/pdf|text\/plain|audio\/|video\/)/.test(type);
    const name = (meta?.name || "attachment").replace(/["\r\n]/g, "");
    return c.body(new Uint8Array(data), 200, {
      "content-type": safeInline ? type : "application/octet-stream",
      "content-disposition": `${inline && safeInline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
    });
  })

  .get("/messages/:id/source", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const src = await sync.source(m.id);
    return c.body(new Uint8Array(src), 200, {
      "content-type": "message/rfc822",
      "content-disposition": `attachment; filename="${(m.subject || "mail").replace(/[^\w .-]+/g, "_").slice(0, 80)}.eml"`,
      "x-content-type-options": "nosniff",
    });
  })

  .get("/image", async (c) => {
    const u = c.req.query("u") || "";
    try {
      const r = await fetchImage(u);
      return c.body(new Uint8Array(r.data), 200, { "content-type": r.type, "cache-control": "private, max-age=604800", "x-content-type-options": "nosniff" });
    } catch {
      return c.body(null, 404);
    }
  })

  // ---- Actions ---------------------------------------------------------------------
  // Proposals made earlier: trace their mail ids to where the mails are now (see mail/resolve.ts).
  .post("/resolve", async (c) => {
    const b = z.object({ ids: z.array(z.number().int()).max(2000), mids: z.array(z.string().max(1000)).max(2000).optional() }).parse(await c.req.json());
    return c.json(currentIds(c.get("user").id, b.ids, b.mids));
  })
  .post("/actions", async (c) => {
    const user = c.get("user");
    const b = actionSchema.parse(await c.req.json());
    const ids = ownIds(user.id, b.ids);
    if (!ids.length) throw new HTTPException(404, { message: "not_found" });
    let undo: string | null = null;
    try {
      switch (b.action) {
        case "seen":
        case "unseen":
          await sync.setFlag(user.id, ids, "seen", b.action === "seen");
          undo = remember({ userId: user.id, flags: { ids, field: "seen", on: b.action !== "seen" } });
          break;
        case "flag":
        case "unflag":
          await sync.setFlag(user.id, ids, "flagged", b.action === "flag");
          undo = remember({ userId: user.id, flags: { ids, field: "flagged", on: b.action !== "flag" } });
          break;
        case "archive":
          undo = remember({ userId: user.id, moves: await sync.move(user.id, ids, "archive") });
          break;
        case "delete":
          undo = remember({ userId: user.id, moves: await sync.remove(user.id, ids) });
          break;
        case "purge":
          await sync.remove(user.id, ids, { permanent: true });
          break;
        case "spam":
          undo = remember({ userId: user.id, moves: await sync.move(user.id, ids, "junk") });
          break;
        case "notSpam":
        case "inbox":
          undo = remember({ userId: user.id, moves: await sync.move(user.id, ids, "inbox") });
          break;
        case "move":
          if (!b.target) throw new HTTPException(400, { message: "invalid" });
          myFolder(user.id, b.target);
          undo = remember({ userId: user.id, moves: await sync.move(user.id, ids, b.target) });
          break;
        case "mute":
        case "unmute":
          for (const t of new Set(all<{ thread: string }>(`SELECT thread FROM messages WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids).map((r) => r.thread))) {
            if (b.action === "mute") run("INSERT OR IGNORE INTO muted_threads (user_id, thread) VALUES (?, ?)", user.id, t);
            else run("DELETE FROM muted_threads WHERE user_id = ? AND thread = ?", user.id, t);
          }
          break;
      }
    } catch (e) {
      mailError(e);
    }
    return c.json({ ok: true, undo });
  })

  /** Mark everything unread in a list ("box", optionally one area) as read. */
  .post("/read-all", async (c) => {
    const user = c.get("user");
    const b = z.object({ box: z.string().max(60), area: z.string().max(10).optional(), account: z.number().int().nullable().optional() }).parse(await c.req.json());
    if (b.box.startsWith("folder:")) myFolder(user.id, Number(b.box.split(":")[1]));
    const [cond, params] = boxCondition(b.box);
    const [ac0, ap0] = areaCondition(b.area);
    const [sc, sp] = accountCondition(b.account);
    const ac = ac0 + sc;
    const ap: (string | number)[] = [...ap0, ...sp];
    const ids = all<{ id: number }>(
      `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
       LEFT JOIN contacts c ON c.user_id = a.user_id AND c.address = m.from_addr
       WHERE a.user_id = ?${ac} AND m.seen = 0 AND ${cond} LIMIT 5000`,
      user.id, ...ap, ...params,
    ).map((r) => r.id);
    if (!ids.length) return c.json({ ok: true, count: 0, undo: null });
    try {
      await sync.setFlag(user.id, ids, "seen", true);
    } catch (e) {
      mailError(e);
    }
    return c.json({ ok: true, count: ids.length, undo: remember({ userId: user.id, flags: { ids, field: "seen", on: false } }) });
  })

  .post("/undo", async (c) => {
    const user = c.get("user");
    const { token } = z.object({ token: z.string().max(40) }).parse(await c.req.json());
    const e = undoStore.get(token);
    if (!e || e.userId !== user.id || e.until < now()) throw new HTTPException(410, { message: "undo_expired" });
    undoStore.delete(token);
    let n = 0;
    if (e.flags) {
      await sync.setFlag(user.id, ownIds(user.id, e.flags.ids), e.flags.field, e.flags.on);
      n = e.flags.ids.length;
    }
    if (e.moves) n += await sync.moveBack(user.id, e.moves);
    return c.json({ ok: true, count: n });
  })

  /** Search the server too (older mails that are not cached). */
  .post("/search/server", async (c) => {
    const user = c.get("user");
    const b = z.object({ q: z.string().trim().min(2).max(200), folderId: z.number().int().optional() }).parse(await c.req.json());
    const folders = b.folderId
      ? [myFolder(user.id, b.folderId)]
      : all<sync.FolderRow>("SELECT f.* FROM folders f JOIN accounts a ON a.id = f.account_id WHERE a.user_id = ? AND a.enabled = 1 AND f.role = 'inbox'", user.id);
    const ids: number[] = [];
    for (const f of folders) ids.push(...(await sync.serverSearch(f.account_id, f.id, b.q).catch(() => [] as number[])));
    const rows = ids.length
      ? all<MessageRow & { vip: number }>(
          `SELECT m.*, f.role, f.path, 0 AS vip FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.id IN (${ids.map(() => "?").join(",")}) ORDER BY m.date DESC`,
          ...ids,
        )
      : [];
    return c.json({ messages: rows.map(publicMessage) });
  })

  /** Answer an invitation: keep it in a calendar and tell the organizer; or remove a cancelled one. */
  .post("/messages/:id/invite", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const b = z
      .object({ response: z.enum(["ACCEPTED", "TENTATIVE", "DECLINED", "REMOVE"]), collectionId: z.number().int().optional(), reply: z.boolean().default(true) })
      .parse(await c.req.json());
    const atts = JSON.parse((await sync.body(m.id)).attachments || "[]") as sync.Part[];
    const text = await inviteText(m, atts);
    const inv = text ? parseInvite(text) : null;
    if (!text || !inv) throw new HTTPException(404, { message: "not_found" });
    const saved = one<{ id: number; collection_id: number }>(
      `SELECT e.id, e.collection_id FROM dav_events e JOIN dav_collections c ON c.id = e.collection_id JOIN dav_sources s ON s.id = c.source_id WHERE s.user_id = ? AND e.uid = ? LIMIT 1`,
      user.id, inv.uid,
    );
    if (b.response === "REMOVE" || b.response === "DECLINED") {
      if (saved) await dav.deleteEvent(saved.id);
    } else {
      const target = b.collectionId ?? saved?.collection_id;
      if (!target) throw new HTTPException(400, { message: "no_calendar" });
      if (!one("SELECT 1 FROM dav_collections c JOIN dav_sources s ON s.id = c.source_id WHERE c.id = ? AND s.user_id = ?", target, user.id)) throw new HTTPException(404, { message: "not_found" });
      const mine = myAddresses(user.id);
      if (saved && saved.collection_id !== target) await dav.deleteEvent(saved.id);
      await dav.putRawEvent(target, inv.uid, inviteForCalendar(text, mine.map((x) => x.email), b.response));
    }
    // Tell the organizer (not for a cancellation, not for my own invitations).
    if (b.reply && b.response !== "REMOVE" && inv.method === "REQUEST" && inv.organizer?.email) {
      const mine = myAddresses(user.id);
      const meAtt = inv.attendees.find((a) => mine.some((x) => x.email === a.email.toLowerCase()));
      const me = meAtt ? { email: meAtt.email, name: mine.find((x) => x.email === meAtt.email.toLowerCase())?.name || meAtt.name } : null;
      if (me && !mine.some((x) => x.email === inv.organizer!.email.toLowerCase())) {
        const label = { ACCEPTED: "Zugesagt", TENTATIVE: "Mit Vorbehalt", DECLINED: "Abgesagt" }[b.response];
        send.enqueue(
          user.id,
          {
            accountId: m.account_id,
            from: me.email,
            to: [{ address: inv.organizer.email, name: inv.organizer.name }],
            subject: `${label}: ${inv.summary}`,
            text: `${label}: ${inv.summary}`,
            icalEvent: { method: "REPLY", content: inviteReply(text, me, b.response) },
            kind: "new",
          },
          now(),
        );
      }
    }
    return c.json({ ok: true });
  })

  /** The mail as a PDF file. */
  .get("/messages/:id/pdf", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const pdf = await pdfOf(m);
    return c.body(new Uint8Array(pdf), 200, {
      "content-type": "application/pdf",
      // Header values are Latin-1 only: ASCII fallback plus the UTF-8 name (RFC 6266).
      "content-disposition": `attachment; filename="${fileName(m.subject).replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}.pdf"; filename*=UTF-8''${encodeURIComponent(fileName(m.subject))}.pdf`,
    });
  })

  /** Store the mail (.eml / .pdf) and/or its attachments in a Nextcloud folder. */
  .post("/messages/:id/cloud", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const b = z
      .object({
        sourceId: z.number().int(), folder: z.string().max(1000).default(""), eml: z.boolean().default(false), pdf: z.boolean().default(true), attachments: z.boolean().default(true),
        /** Only these attachments (one from its right-click menu). */
        parts: z.array(z.string().max(100)).max(50).optional(),
      })
      .parse(await c.req.json());
    const saved: string[] = [];
    const stem = `${new Date(m.date).toISOString().slice(0, 10)} ${fileName(m.subject)}`;
    if (b.pdf) saved.push(await files.put(user.id, b.sourceId, b.folder, `${stem}.pdf`, await pdfOf(m), "application/pdf"));
    if (b.eml) saved.push(await files.put(user.id, b.sourceId, b.folder, `${stem}.eml`, await sync.source(m.id), "message/rfc822"));
    if (b.attachments) {
      const atts = (JSON.parse((await sync.body(m.id)).attachments || "[]") as sync.Part[]).filter((a) => (b.parts ? b.parts.includes(a.part) : !a.inline));
      for (const a of atts) saved.push(await files.put(user.id, b.sourceId, b.folder, a.name, await sync.part(m.id, a.part), a.type));
    }
    return c.json({ ok: true, saved });
  })

  /** Mail as PDF and/or its attachments (or one of them) into Paperless-ngx. Answers with the Paperless task ids. */
  .post("/messages/:id/paperless", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const b = z
      .object({
        pdf: z.boolean().default(false),
        parts: z.array(z.string().max(100)).max(50).default([]),
        title: z.string().trim().max(128).default(""),
        created: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
        tags: z.array(z.number().int()).max(50).default([]),
        correspondent: z.number().int().nullable().default(null),
        documentType: z.number().int().nullable().default(null),
        via: z.enum(["manual", "assistant"]).default("manual"),
      })
      .parse(await c.req.json());
    const atts = (JSON.parse((await sync.body(m.id)).attachments || "[]") as sync.Part[]).filter((a) => b.parts.includes(a.part));
    const count = atts.length + (b.pdf ? 1 : 0);
    if (!count) throw new HTTPException(400, { message: "invalid" });
    // One title for one document; with several the file names stay (Paperless makes titles from them).
    const opts = { created: b.created ?? undefined, tags: b.tags, correspondent: b.correspondent, documentType: b.documentType, title: count === 1 ? b.title : undefined };
    const out: { name: string; task: string }[] = [];
    if (b.pdf) out.push(await archive.send(user.id, m.id, archive.MAIL_PDF, opts, b.via));
    for (const a of atts) out.push(await archive.send(user.id, m.id, a.part, opts, b.via));
    return c.json({ tasks: out });
  })

  /** Claude proposes title, tags, correspondent and type from the mail (only from existing Paperless lists). */
  .post("/messages/:id/paperless/suggest", async (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    const { file } = z.object({ file: z.string().max(300).default("") }).parse(await c.req.json().catch(() => ({})));
    return c.json(await paperlessSuggest(user.id, m.id, file || `${m.subject}.pdf`, await paperless.lists(user.id)));
  })

  /** Trusted senders (settings list). */
  .get("/trusted", (c) =>
    c.json(all<{ value: string; created_at: number }>("SELECT value, created_at FROM trusted_senders WHERE user_id = ? ORDER BY value", c.get("user").id).map((r) => ({ value: r.value, createdAt: r.created_at }))),
  )
  /** Trust one address ("a@b.de") or a whole domain ("@b.de" or "b.de"). */
  .post("/trusted", async (c) => {
    const { value } = z.object({ value: z.string().trim().toLowerCase().min(3).max(320) }).parse(await c.req.json());
    const v = value.includes("@") && !value.startsWith("@") ? value : `@${baseDomain(value.replace(/^@/, ""))}`;
    if (!/^[^@\s]*@[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) throw new HTTPException(400, { message: "invalid" });
    run("INSERT OR IGNORE INTO trusted_senders (user_id, value, created_at) VALUES (?, ?, ?)", c.get("user").id, v, Date.now());
    return c.json({ value: v });
  })
  .delete("/trusted", (c) => {
    run("DELETE FROM trusted_senders WHERE user_id = ? AND value = ?", c.get("user").id, (c.req.query("value") || "").toLowerCase());
    return c.json({ ok: true });
  })

  /** Sender card: who is this, how often do they write, are they a contact. */
  .get("/sender", (c) => {
    const user = c.get("user");
    const address = (c.req.query("address") || "").trim().toLowerCase();
    if (!address) throw new HTTPException(400, { message: "invalid" });
    const stats = one<{ n: number; unread: number; first: number | null; last: number | null }>(
      `SELECT count(*) AS n, sum(CASE WHEN m.seen = 0 THEN 1 ELSE 0 END) AS unread, min(m.date) AS first, max(m.date) AS last
       FROM messages m JOIN accounts a ON a.id = m.account_id JOIN folders f ON f.id = m.folder_id WHERE a.user_id = ? AND m.from_addr = ? AND f.role NOT IN ('trash', 'junk')`,
      user.id, address,
    )!;
    const sent = one<{ n: number }>(
      `SELECT count(*) AS n FROM messages m JOIN accounts a ON a.id = m.account_id JOIN folders f ON f.id = m.folder_id WHERE a.user_id = ? AND f.role = 'sent' AND lower(m.to_json) LIKE ?`,
      user.id, `%"${address.replace(/["%_]/g, "")}"%`,
    )!;
    const recent = all<{ id: number; subject: string; date: number }>(
      `SELECT m.id, m.subject, m.date FROM messages m JOIN accounts a ON a.id = m.account_id JOIN folders f ON f.id = m.folder_id
       WHERE a.user_id = ? AND m.from_addr = ? AND f.role NOT IN ('trash', 'junk') ORDER BY m.date DESC LIMIT 5`,
      user.id, address,
    );
    const ct = one<{ vip: number; blocked: number; name: string }>("SELECT vip, blocked, name FROM contacts WHERE user_id = ? AND address = ?", user.id, address);
    return c.json({ address, name: ct?.name ?? "", vip: !!ct?.vip, blocked: !!ct?.blocked, received: stats.n, unread: stats.unread ?? 0, first: stats.first, last: stats.last, sent: sent.n, recent });
  })

  /** Picture for a sender: contact photo, else the company's BIMI logo or site icon (not for freemail domains). */
  .get("/avatar", async (c) => {
    const user = c.get("user");
    const address = (c.req.query("address") || "").trim().toLowerCase();
    const headers = { "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
    const contact = one<{ data: string }>(
      `SELECT k.data FROM dav_contacts k JOIN dav_collections col ON col.id = k.collection_id JOIN dav_sources s ON s.id = col.source_id
       WHERE s.user_id = ? AND col.enabled = 1 AND k.has_photo = 1 AND lower(k.emails) LIKE ? LIMIT 1`,
      user.id, `%"${address.replace(/["%_]/g, "")}"%`,
    );
    const photo = contact ? vcardPhoto(contact.data) : null;
    if (photo && /^image\/(jpeg|png|gif|webp)$/i.test(photo.mime)) return c.body(new Uint8Array(photo.data), 200, { ...headers, "content-type": photo.mime });
    const domain = address.split("@")[1] || "";
    if (!domain || FREEMAIL.has(domain) || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return c.body(null, 404, headers);
    const pic = (await domainPicture(baseDomain(domain)).catch(() => null)) ?? null;
    if (!pic) return c.body(null, 404, { ...headers, "cache-control": "private, max-age=21600" });
    return c.body(new Uint8Array(pic.data), 200, { ...headers, "content-type": pic.type });
  })

  // ---- Newsletters --------------------------------------------------------------------
  /** Everyone who sends newsletters, with counts – for tidying up. */
  .get("/newsletters", (c) => {
    const user = c.get("user");
    const rows = all<{ from_addr: string; from_name: string; n: number; unread: number; last: number; last_id: number; list: number }>(
      `SELECT m.from_addr AS from_addr, max(m.from_name) AS from_name, count(*) AS n, sum(CASE WHEN m.seen = 0 THEN 1 ELSE 0 END) AS unread,
              max(m.date) AS last, max(m.id) AS last_id, max(CASE WHEN m.list_info != '' THEN 1 ELSE 0 END) AS list
       FROM messages m JOIN accounts a ON a.id = m.account_id JOIN folders f ON f.id = m.folder_id
       WHERE a.user_id = ? AND f.role NOT IN ('trash', 'junk', 'sent', 'drafts') AND (m.category = 'newsletter' OR m.list_info != '')
       GROUP BY m.from_addr ORDER BY last DESC LIMIT 500`,
      user.id,
    );
    return c.json(rows.map((r) => ({ address: r.from_addr, name: r.from_name, count: r.n, unread: r.unread, last: r.last, lastId: r.last_id, unsubscribe: !!r.list })));
  })

  /** One action for every mail of the chosen newsletter senders. */
  .post("/newsletters/action", async (c) => {
    const user = c.get("user");
    const b = z.object({ senders: z.array(z.string().max(320)).min(1).max(200), action: z.enum(["read", "archive", "delete", "unsubscribe"]) }).parse(await c.req.json());
    const addrs = b.senders.map((x) => x.toLowerCase());
    const ph = addrs.map(() => "?").join(",");
    if (b.action === "unsubscribe") {
      const results: { address: string; ok: boolean; url?: string }[] = [];
      for (const a of addrs) {
        const m = one<MessageRow>(
          `SELECT m.*, f.role, f.path FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts x ON x.id = m.account_id
           WHERE x.user_id = ? AND m.from_addr = ? AND m.list_info != '' ORDER BY m.date DESC LIMIT 1`,
          user.id, a,
        );
        const r = m ? await unsubscribe(user.id, m).catch(() => null) : null;
        results.push({ address: a, ok: !!r?.ok, url: r?.url });
      }
      return c.json({ ok: true, results });
    }
    const ids = all<{ id: number }>(
      `SELECT m.id FROM messages m JOIN accounts a ON a.id = m.account_id JOIN folders f ON f.id = m.folder_id
       WHERE a.user_id = ? AND m.from_addr IN (${ph}) AND f.role NOT IN ('trash', 'junk', 'sent', 'drafts'${b.action === "archive" ? ", 'archive'" : ""})${b.action === "read" ? " AND m.seen = 0" : ""} LIMIT 5000`,
      user.id, ...addrs,
    ).map((r) => r.id);
    if (!ids.length) return c.json({ ok: true, count: 0 });
    try {
      if (b.action === "read") await sync.setFlag(user.id, ids, "seen", true);
      else if (b.action === "archive") await sync.move(user.id, ids, "archive");
      else await sync.remove(user.id, ids);
    } catch (e) {
      mailError(e);
    }
    return c.json({ ok: true, count: ids.length });
  })

  // ---- Rules --------------------------------------------------------------------------
  .get("/rules", (c) => {
    const rows = all<rules.RuleRow>("SELECT * FROM mail_rules WHERE user_id = ? ORDER BY position, id", c.get("user").id);
    return c.json(rows.map(publicRule));
  })
  .post("/rules", async (c) => {
    const user = c.get("user");
    const b = ruleSchema.parse(await c.req.json());
    if (b.accountId) myAccount(user.id, b.accountId);
    if (b.actions.move) myFolder(user.id, b.actions.move);
    const pos = (one<{ p: number | null }>("SELECT max(position) AS p FROM mail_rules WHERE user_id = ?", user.id)?.p ?? -1) + 1;
    const r = run(
      "INSERT INTO mail_rules (user_id, account_id, name, enabled, match, conditions, actions, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      user.id, b.accountId ?? null, b.name, b.enabled ? 1 : 0, b.match, JSON.stringify(b.conditions), JSON.stringify(b.actions), pos, now(),
    );
    return c.json(publicRule(one<rules.RuleRow>("SELECT * FROM mail_rules WHERE id = ?", Number(r.lastInsertRowid))!), 201);
  })
  .put("/rules/order", async (c) => {
    const { ids } = z.object({ ids: z.array(z.number().int()).max(500) }).parse(await c.req.json());
    const user = c.get("user");
    tx(() => ids.forEach((id, i) => run("UPDATE mail_rules SET position = ? WHERE id = ? AND user_id = ?", i, id, user.id)));
    return c.json({ ok: true });
  })
  .put("/rules/:id", async (c) => {
    const user = c.get("user");
    const id = Number(c.req.param("id"));
    if (!one("SELECT 1 FROM mail_rules WHERE id = ? AND user_id = ?", id, user.id)) throw new HTTPException(404, { message: "not_found" });
    const b = ruleSchema.parse(await c.req.json());
    if (b.accountId) myAccount(user.id, b.accountId);
    if (b.actions.move) myFolder(user.id, b.actions.move);
    run(
      "UPDATE mail_rules SET account_id = ?, name = ?, enabled = ?, match = ?, conditions = ?, actions = ? WHERE id = ?",
      b.accountId ?? null, b.name, b.enabled ? 1 : 0, b.match, JSON.stringify(b.conditions), JSON.stringify(b.actions), id,
    );
    return c.json(publicRule(one<rules.RuleRow>("SELECT * FROM mail_rules WHERE id = ?", id)!));
  })
  .patch("/rules/:id", async (c) => {
    const user = c.get("user");
    const { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json());
    run("UPDATE mail_rules SET enabled = ? WHERE id = ? AND user_id = ?", enabled ? 1 : 0, Number(c.req.param("id")), user.id);
    return c.json({ ok: true });
  })
  .delete("/rules/:id", (c) => {
    run("DELETE FROM mail_rules WHERE id = ? AND user_id = ?", Number(c.req.param("id")), c.get("user").id);
    return c.json({ ok: true });
  })
  /** Run a rule on the mails in the inbox now. */
  .post("/rules/:id/run", async (c) => {
    const n = await rules.runOnInbox(c.get("user").id, Number(c.req.param("id")));
    return c.json({ ok: true, count: n });
  })

  // ---- Contacts ----------------------------------------------------------------------
  .get("/contacts", (c) => {
    const user = c.get("user");
    const q = (c.req.query("q") || "").trim().toLowerCase();
    if (!q) return c.json(all("SELECT address, name, vip, blocked, images FROM contacts WHERE user_id = ? AND (vip = 1 OR blocked = 1) ORDER BY name", user.id));
    const seen = all<{ address: string; name: string; vip: number }>(
      `SELECT address, name, vip FROM contacts WHERE user_id = ? AND blocked = 0 AND (address LIKE ? OR lower(name) LIKE ? OR lower(name) LIKE ?)
       ORDER BY vip DESC, from_me * 3 + to_me DESC, last_at DESC LIMIT 8`,
      user.id, q + "%", q + "%", "% " + q + "%",
    );
    // Address book entries (CardDAV) come first when they match; then people from mails.
    const book = searchAddresses(user.id, q, 6);
    const out = [...book, ...seen.filter((s) => !book.some((b) => b.address === s.address))];
    return c.json(out.slice(0, 8));
  })
  .patch("/contacts", async (c) => {
    const user = c.get("user");
    const b = z
      .object({ address: z.string().trim().toLowerCase().max(320), name: z.string().max(200).optional(), vip: z.boolean().optional(), blocked: z.boolean().optional(), images: z.boolean().optional() })
      .parse(await c.req.json());
    run("INSERT OR IGNORE INTO contacts (user_id, address, name) VALUES (?, ?, ?)", user.id, b.address, b.name || "");
    for (const f of ["vip", "blocked", "images"] as const) if (b[f] !== undefined) run(`UPDATE contacts SET ${f} = ? WHERE user_id = ? AND address = ?`, b[f] ? 1 : 0, user.id, b.address);
    if (b.blocked) {
      const ids = all<{ id: number }>(
        "SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.from_addr = ? AND f.role = 'inbox'",
        user.id, b.address,
      ).map((x) => x.id);
      if (ids.length) void sync.move(user.id, ids, "junk").catch(() => undefined);
    }
    return c.json({ ok: true });
  })

  // ---- Writing -------------------------------------------------------------------------
  .post("/upload", async (c) => {
    const body = c.req.raw.body;
    if (!body) throw new HTTPException(400, { message: "invalid" });
    try {
      return c.json(await send.upload(c.get("user").id, body, c.req.query("name") || "attachment", c.req.query("type") || "application/octet-stream"));
    } catch (e) {
      mailError(e);
    }
  })

  .post("/send", async (c) => {
    const user = c.get("user");
    const b = z
      .object({ mail: outgoingSchema, sendAt: z.number().int().optional(), undoSeconds: z.number().int().min(0).max(60).default(10) })
      .parse(await c.req.json());
    myAccount(user.id, b.mail.accountId);
    const d: send.Outgoing = { ...b.mail };
    if (b.mail.replyToId) {
      const o = myMessage(user.id, b.mail.replyToId);
      d.replyToMsgid = o.msgid;
      d.refs = o.refs;
    }
    const at = b.sendAt && b.sendAt > now() ? b.sendAt : now() + b.undoSeconds * 1000;
    try {
      return c.json({ id: send.enqueue(user.id, d, at), sendAt: at });
    } catch (e) {
      mailError(e);
    }
  })
  .post("/outbox/:id/undo", (c) => {
    try {
      return c.json({ mail: send.undo(c.get("user").id, Number(c.req.param("id"))) });
    } catch (e) {
      mailError(e);
    }
  })
  .get("/outbox", (c) => c.json(send.outbox(c.get("user").id)))
  .post("/outbox/:id/retry", (c) => {
    send.retry(c.get("user").id, Number(c.req.param("id")));
    return c.json({ ok: true });
  })
  .delete("/outbox/:id", (c) => {
    send.discard(c.get("user").id, Number(c.req.param("id")));
    return c.json({ ok: true });
  })

  /** Drafts are kept in Photon and also filed in the mailbox's Drafts folder (so other apps see them). */
  .put("/drafts/:id", async (c) => {
    const user = c.get("user");
    const id = c.req.param("id");
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) throw new HTTPException(400, { message: "invalid" });
    const b = z.object({ mail: outgoingSchema.partial({ to: true }), server: z.boolean().default(false) }).parse(await c.req.json());
    const old = one<{ user_id: string; account_id: number | null; server_uid: number }>("SELECT user_id, account_id, server_uid FROM drafts WHERE id = ?", id);
    if (old && old.user_id !== user.id) throw new HTTPException(404, { message: "not_found" });
    myAccount(user.id, b.mail.accountId);
    let uid = old?.server_uid ?? 0;
    if (b.server) {
      try {
        const { raw } = await send.draftRaw(user.id, { ...b.mail, to: b.mail.to ?? [] } as send.Outgoing);
        const newUid = await sync.append(b.mail.accountId, "drafts", raw, ["\\Draft", "\\Seen"]);
        if (old?.server_uid && old.account_id) await sync.deleteByUid(old.account_id, "drafts", old.server_uid).catch(() => undefined);
        uid = newUid ?? 0;
      } catch {
        /* the local copy is enough */
      }
    }
    run(
      `INSERT INTO drafts (id, user_id, account_id, data, updated_at, server_uid) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET account_id = excluded.account_id, data = excluded.data, updated_at = excluded.updated_at, server_uid = excluded.server_uid`,
      id, user.id, b.mail.accountId, JSON.stringify(b.mail), now(), uid,
    );
    return c.json({ ok: true });
  })
  .get("/drafts/:id", (c) => {
    const d = one<{ data: string; updated_at: number }>("SELECT data, updated_at FROM drafts WHERE id = ? AND user_id = ?", c.req.param("id"), c.get("user").id);
    if (!d) throw new HTTPException(404, { message: "not_found" });
    return c.json({ mail: JSON.parse(d.data), updatedAt: d.updated_at });
  })
  .delete("/drafts/:id", async (c) => {
    const user = c.get("user");
    const d = one<{ account_id: number | null; server_uid: number }>("SELECT account_id, server_uid FROM drafts WHERE id = ? AND user_id = ?", c.req.param("id"), user.id);
    if (d) {
      run("DELETE FROM drafts WHERE id = ?", c.req.param("id"));
      if (d.server_uid && d.account_id) await sync.deleteByUid(d.account_id, "drafts", d.server_uid).catch(() => undefined);
    }
    return c.json({ ok: true });
  })

  // ---- Snooze ("remind me later") --------------------------------------------------------
  .post("/snooze", async (c) => {
    const user = c.get("user");
    const b = z.object({ id: z.number().int(), until: z.number().int() }).parse(await c.req.json());
    const m = myMessage(user.id, b.id);
    if (b.until <= now()) throw new HTTPException(400, { message: "invalid" });
    run(
      `INSERT INTO reminders (account_id, msgid, kind, due_at, thread, subject, done) VALUES (?, ?, 'snooze', ?, ?, ?, 0)
       ON CONFLICT(account_id, msgid, kind) DO UPDATE SET due_at = excluded.due_at, done = 0`,
      m.account_id, m.msgid, b.until, m.thread, m.subject,
    );
    sync.emit({ type: "messages", userId: user.id, accountId: m.account_id });
    return c.json({ ok: true });
  })
  .delete("/snooze/:id", (c) => {
    const user = c.get("user");
    const m = myMessage(user.id, Number(c.req.param("id")));
    run("DELETE FROM reminders WHERE account_id = ? AND msgid = ? AND kind = 'snooze'", m.account_id, m.msgid);
    sync.emit({ type: "messages", userId: user.id, accountId: m.account_id });
    return c.json({ ok: true });
  })

  // ---- Templates --------------------------------------------------------------------------
  .get("/templates", (c) => c.json(all("SELECT id, name, subject, body FROM templates WHERE user_id = ? ORDER BY position, id", c.get("user").id)))
  .post("/templates", async (c) => {
    const user = c.get("user");
    const b = z.object({ id: z.number().int().optional(), name: z.string().trim().min(1).max(80), subject: z.string().max(300).default(""), body: z.string().max(100_000) }).parse(await c.req.json());
    if (b.id) run("UPDATE templates SET name = ?, subject = ?, body = ? WHERE id = ? AND user_id = ?", b.name, b.subject, b.body, b.id, user.id);
    else run("INSERT INTO templates (user_id, name, subject, body, position) VALUES (?, ?, ?, ?, ?)", user.id, b.name, b.subject, b.body, now());
    return c.json(all("SELECT id, name, subject, body FROM templates WHERE user_id = ? ORDER BY position, id", user.id));
  })
  .delete("/templates/:id", (c) => {
    run("DELETE FROM templates WHERE id = ? AND user_id = ?", Number(c.req.param("id")), c.get("user").id);
    return c.json({ ok: true });
  })

  // ---- Push notifications -------------------------------------------------------------------
  .get("/push/key", (c) => c.json({ key: push.publicKey() }))
  .post("/push/subscribe", async (c) => {
    const b = z
      .object({ subscription: z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }), device: z.string().max(120) })
      .parse(await c.req.json());
    try {
      push.subscribe(c.get("user").id, b.subscription, b.device);
    } catch {
      throw new HTTPException(400, { message: "invalid_subscription" });
    }
    return c.json({ ok: true });
  })
  .post("/push/unsubscribe", async (c) => {
    const { endpoint } = z.object({ endpoint: z.string().max(1000) }).parse(await c.req.json());
    push.unsubscribe(c.get("user").id, endpoint);
    return c.json({ ok: true });
  })
  .post("/push/test", async (c) => {
    await push.notify(c.get("user").id, { title: "Photon", body: "✓", url: "/" }, { always: true });
    return c.json({ ok: true });
  })
  .post("/push/visible", async (c) => {
    const b = z.object({ device: z.string().max(120), visible: z.boolean() }).parse(await c.req.json());
    push.setVisible(c.get("user").id, b.device, b.visible);
    return c.json({ ok: true });
  })

  // ---- Live updates for open apps (server-sent events) ----------------------------------
  .get("/events", (c) => {
    const user = c.get("user");
    // Reverse proxies (nginx, Nginx Proxy Manager) must pass events through at once.
    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache, no-transform");
    return streamSSE(c, async (stream) => {
      watchers++;
      const queue: sync.MailEvent[] = [];
      let wake: (() => void) | null = null;
      const on = (e: sync.MailEvent) => {
        if (e.userId !== user.id) return;
        queue.push(e);
        wake?.();
      };
      sync.events.on("mail", on);
      stream.onAbort(() => {
        sync.events.off("mail", on);
        wake?.();
      });
      try {
        await stream.writeSSE({ event: "hello", data: "{}" });
        while (!stream.aborted) {
          if (!queue.length) {
            await new Promise<void>((r) => {
              wake = r;
              setTimeout(r, 25000);
            });
            wake = null;
          }
          if (stream.aborted) break;
          if (!queue.length) {
            await stream.writeSSE({ event: "ping", data: "{}" });
            continue;
          }
          const e = queue.shift()!;
          const { userId: _u, ...rest } = e;
          await stream.writeSSE({ event: e.type, data: JSON.stringify(rest) });
        }
      } finally {
        watchers--;
        sync.events.off("mail", on);
      }
    });
  });
