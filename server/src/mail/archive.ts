// Mail → Paperless: which PDFs a mail carries, sending one (an attachment or the mail itself as PDF), and remembering
// what already went (so the assistant and rules never send a document twice). Used by the send dialog, the Claude
// assistant ("file the PDFs of the last 30 days") and the rule action "send PDF attachments to Paperless".
import { all, now, one, run } from "../db.js";
import * as sync from "./sync.js";
import { mailPdf } from "./pdf.js";
import { htmlToText } from "./text.js";
import * as paperless from "../paperless.js";

/** The mail itself (rendered as PDF) uses this instead of a part number. */
export const MAIL_PDF = "pdf";

interface Row {
  id: number;
  account_id: number;
  subject: string;
  from_name: string;
  from_addr: string;
  to_json: string;
  cc_json: string;
  date: number;
  preview: string;
  structure: string;
}

function mine(userId: string, id: number) {
  return one<Row>(
    `SELECT m.id, m.account_id, m.subject, m.from_name, m.from_addr, m.to_json, m.cc_json, m.date, m.preview, m.structure
     FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ? AND a.user_id = ?`,
    id, userId,
  );
}

export const isPdf = (a: { name: string; type: string }) => /pdf/i.test(a.type) || /\.pdf$/i.test(a.name);

/** PDF attachments from the stored structure (no IMAP round trip). */
export function pdfParts(structure: string) {
  try {
    return sync.parts(JSON.parse(structure || "{}")).attachments.filter(isPdf);
  } catch {
    return [];
  }
}

export async function mailAsPdf(m: Pick<Row, "id" | "subject" | "from_name" | "from_addr" | "to_json" | "cc_json" | "date">) {
  const b = await sync.body(m.id);
  const people = (j: string) => (JSON.parse(j || "[]") as { name: string; address: string }[]).map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(", ");
  const atts = (JSON.parse(b.attachments || "[]") as sync.Part[]).filter((a) => !a.inline).map((a) => a.name);
  return mailPdf({
    subject: m.subject, from: m.from_name ? `${m.from_name} <${m.from_addr}>` : m.from_addr, to: people(m.to_json), cc: people(m.cc_json), date: m.date,
    text: b.text || (b.html ? htmlToText(b.html) : ""), attachments: atts,
  });
}

export const fileName = (s: string) => (s || "Mail").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "Mail";

/** Already handed to Paperless: "id:part" keys. */
export function sentKeys(userId: string, ids: number[]) {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    if (!chunk.length) continue;
    for (const r of all<{ message_id: number; part: string }>(
      `SELECT message_id, part FROM paperless_sent WHERE user_id = ? AND message_id IN (${chunk.map(() => "?").join(",")})`,
      userId, ...chunk,
    ))
      out.add(`${r.message_id}:${r.part}`);
  }
  return out;
}

export function markDone(userId: string, task: string, documentId: number | null) {
  run("UPDATE paperless_sent SET document_id = ? WHERE user_id = ? AND task = ?", documentId, userId, task);
}

/** Forgets a send that Paperless refused (e.g. a duplicate it already had), so it isn't counted as filed by us. */
export function markFailed(userId: string, task: string) {
  run("DELETE FROM paperless_sent WHERE user_id = ? AND task = ? AND document_id IS NULL", userId, task);
}

/** Sends one document of a mail: an attachment (part number) or the mail itself (MAIL_PDF). */
export async function send(userId: string, messageId: number, part: string, o: paperless.UploadOptions, via: "manual" | "assistant" | "rule") {
  const m = mine(userId, messageId);
  if (!m) throw new paperless.PaperlessError("not_found", 404);
  let file: { data: Buffer | Uint8Array; name: string; type: string };
  if (part === MAIL_PDF) file = { data: await mailAsPdf(m), name: `${fileName(m.subject)}.pdf`, type: "application/pdf" };
  else {
    const atts = JSON.parse((await sync.body(m.id)).attachments || "[]") as sync.Part[];
    const a = atts.find((x) => x.part === part) ?? sync.parts(JSON.parse(m.structure || "{}")).attachments.find((x) => x.part === part);
    if (!a) throw new paperless.PaperlessError("not_found", 404, "attachment");
    file = { data: await sync.part(m.id, a.part), name: a.name, type: a.type };
  }
  const r = await paperless.upload(userId, file, { ...o, title: o.title || (part === MAIL_PDF ? m.subject : undefined) });
  run(
    `INSERT INTO paperless_sent (user_id, message_id, part, task, via, sent_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, message_id, part) DO UPDATE SET task = excluded.task, via = excluded.via, sent_at = excluded.sent_at, document_id = NULL`,
    userId, m.id, part, r.task, via, now(),
  );
  return { name: file.name, task: r.task };
}

export interface Candidate {
  id: number;
  date: number;
  fromName: string;
  from: string;
  subject: string;
  preview: string;
  pdfs: { part: string; name: string; size: number }[];
}

/**
 * Mails of the last `days` days with PDF attachments that were not sent to Paperless yet
 * (trash, junk, drafts and sent mail left out). Newest first.
 */
export function candidates(userId: string, o: { days: number; query?: string; from?: string; limit?: number }) {
  const days = Math.min(Math.max(Math.round(o.days) || 30, 1), 730);
  const params: (string | number)[] = [userId, Date.now() - days * 864e5];
  let extra = "";
  if (o.from?.trim()) {
    extra += " AND (m.from_addr LIKE ? OR m.from_name LIKE ?)";
    params.push(`%${o.from.trim()}%`, `%${o.from.trim()}%`);
  }
  if (o.query?.trim()) {
    const terms = o.query.split(/\s+/).map((w) => w.replace(/["*^():]/g, "")).filter(Boolean).map((w) => `"${w}"*`).join(" OR ");
    if (terms) {
      extra += " AND m.id IN (SELECT rowid FROM message_search WHERE message_search MATCH ?)";
      params.push(terms);
    }
  }
  const rows = all<Row>(
    `SELECT m.id, m.account_id, m.subject, m.from_name, m.from_addr, m.to_json, m.cc_json, m.date, m.preview, m.structure
     FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
     WHERE a.user_id = ? AND m.date >= ? AND m.has_attachments = 1 AND f.role NOT IN ('trash','junk','drafts','sent','all','flagged','important')${extra}
     ORDER BY m.date DESC LIMIT 2000`,
    ...params,
  );
  const done = sentKeys(userId, rows.map((r) => r.id));
  const seen = new Set<string>();
  const out: Candidate[] = [];
  let skipped = 0;
  for (const r of rows) {
    // The same mail can sit in two folders (Gmail-like labels): one entry per Message-ID would need the header; subject+date+sender is enough.
    const key = `${r.from_addr}|${r.subject}|${r.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const pdfs = pdfParts(r.structure).filter((p) => !done.has(`${r.id}:${p.part}`));
    const already = pdfParts(r.structure).length - pdfs.length;
    skipped += already;
    if (!pdfs.length) continue;
    out.push({ id: r.id, date: r.date, fromName: r.from_name, from: r.from_addr, subject: r.subject, preview: r.preview.slice(0, 200), pdfs: pdfs.map((p) => ({ part: p.part, name: p.name, size: p.size })) });
    if (out.length >= (o.limit ?? 120)) break;
  }
  return { days, mails: out, alreadySent: skipped };
}

/** PDF attachments of these mails not sent yet (for the rule action). */
export function unsentPdfs(userId: string, ids: number[]) {
  const done = sentKeys(userId, ids);
  const out: { id: number; part: string; name: string }[] = [];
  for (const id of ids) {
    const m = mine(userId, id);
    if (!m) continue;
    for (const p of pdfParts(m.structure)) if (!done.has(`${id}:${p.part}`)) out.push({ id, part: p.part, name: p.name });
  }
  return out;
}

export function mailDate(userId: string, id: number) {
  const m = mine(userId, id);
  if (!m) return undefined;
  const d = new Date(m.date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
