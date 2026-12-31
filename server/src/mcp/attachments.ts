// Attachments over MCP: pictures as pictures (made small enough for a tool answer), PDFs and text files as text, and for
// every file a download link that works without signing in for a short time (the app on the other side has no cookie).
import { Worker } from "node:worker_threads";
import { decrypt, encrypt } from "../crypto.js";
import { now, one } from "../db.js";
import { isPdf } from "../mail/archive.js";
import * as sync from "../mail/sync.js";
import { htmlToText } from "../mail/text.js";

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

const LINK_TTL = 15 * 60_000;
/** Larger files are only offered as a link. */
const MAX_OPEN = 40 * 1024 * 1024;
const MAX_TEXT = 60_000;
const MAX_PIXELS = 120_000_000;
/** Longest edge Claude looks at anyway; AI apps refuse tool answers of about 1 MB, base64 adds a third. */
const EDGE = 1568;
const MAX_IMAGE = 600 * 1024;

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const owned = (userId: string, id: number) =>
  one<{ id: number; structure: string }>("SELECT m.id, m.structure FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ? AND a.user_id = ?", id, userId);

/** All files of a mail, pictures inside the text included. Null: not the user's mail. */
export async function filesOf(userId: string, id: number): Promise<sync.Part[] | null> {
  const m = owned(userId, id);
  if (!m) return null;
  try {
    return JSON.parse((await sync.body(m.id)).attachments || "[]");
  } catch {
    const p = sync.parts(JSON.parse(m.structure || "{}"));
    return [...p.attachments, ...p.inline.map((a) => ({ ...a, inline: true }))];
  }
}

export const listText = (files: sync.Part[]) =>
  files.map((f) => `part ${f.part} | ${f.name.replace(/\s+/g, " ")} | ${f.type} | about ${size(f.size)}${f.inline ? " | picture inside the text" : ""}`).join("\n");

// ---- download links --------------------------------------------------------------------------------

/** Encrypted, so nothing about the mail shows in the address; ends with the connection it was made for. */
export const linkToken = (grantId: number, messageId: number, part: string) => encrypt({ use: "mcp-file", grantId, messageId, part, until: now() + LINK_TTL });

export async function fromToken(token: string) {
  let t: { use?: string; grantId: number; messageId: number; part: string; until: number };
  try {
    t = decrypt(token);
  } catch {
    return null;
  }
  if (t.use !== "mcp-file" || t.until < now()) return null;
  const g = one<{ user_id: string }>("SELECT g.user_id FROM mcp_grants g JOIN users u ON u.id = g.user_id WHERE g.id = ? AND u.disabled = 0", t.grantId);
  const file = g && (await filesOf(g.user_id, t.messageId))?.find((f) => f.part === t.part);
  return file ? { file, data: await sync.part(t.messageId, t.part) } : null;
}

// ---- opening files ---------------------------------------------------------------------------------

function inWorker<T>(kind: "pdf" | "heic", data: Buffer, max: number): Promise<T> {
  // Tests run the .ts source, the server the built .js.
  const file = new URL(`./fileWorker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url);
  return new Promise((resolve, reject) => {
    const w = new Worker(file, { workerData: { kind, data: new Uint8Array(data), max }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const timer = setTimeout(() => done(() => reject(new Error("took too long"))), 25_000);
    const done = (f: () => void) => {
      clearTimeout(timer);
      f();
      void w.terminate();
    };
    w.once("message", (m) => done(() => resolve(m as T)));
    w.once("error", (e) => done(() => reject(e)));
    w.once("exit", () => done(() => reject(new Error("stopped"))));
  });
}

const HEIC = /^(heic|heix|hevc|hevx|mif1|msf1)$/;
const SHARP_READS = new Set(["jpeg", "png", "webp", "gif", "tiff", "heif"]);
const AS_IS = new Set(["jpeg", "png", "webp", "gif"]);

export async function picture(data: Buffer): Promise<{ data: Buffer; type: string; note: string }> {
  // Loaded on first use: Photon must also start on machines sharp has no build for.
  const sharp = (await import("sharp")).default;
  let open = () => sharp(data, { limitInputPixels: MAX_PIXELS });
  let meta: { format?: string; width: number; height: number; orientation?: number };
  if (data.toString("latin1", 4, 8) === "ftyp" && HEIC.test(data.toString("latin1", 8, 12))) {
    // sharp comes without the decoder for iPhone photos. This one turns them upright itself.
    const p = await inWorker<{ width: number; height: number; data: Uint8ClampedArray }>("heic", data, MAX_PIXELS);
    open = () => sharp(p.data, { raw: { width: p.width, height: p.height, channels: 4 } });
    meta = { width: p.width, height: p.height };
  } else {
    meta = await open().metadata();
    if (!SHARP_READS.has(meta.format ?? "")) throw new Error("unsupported picture");
  }
  const turned = (meta.orientation ?? 1) >= 5;
  const [w, h] = turned ? [meta.height, meta.width] : [meta.width, meta.height];
  if (AS_IS.has(meta.format ?? "") && (meta.orientation ?? 1) === 1 && Math.max(w, h) <= EDGE && data.length <= MAX_IMAGE)
    return { data, type: `image/${meta.format}`, note: `${w} × ${h} px` };
  for (const [edge, quality] of [[EDGE, 85], [EDGE, 70], [1200, 65], [900, 55]]) {
    const out = await open()
      .rotate()
      .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality })
      .timeout({ seconds: 25 })
      .toBuffer({ resolveWithObject: true });
    if (out.data.length <= MAX_IMAGE || edge === 900)
      return { data: out.data, type: "image/jpeg", note: `original ${w} × ${h} px, shown as JPEG with ${out.info.width} × ${out.info.height} px` };
  }
  throw new Error("unsupported picture");
}

const TEXT_TYPE = /^text\/|[/+](json|xml|yaml|x-yaml|javascript|sql|calendar)$/i;
const TEXT_NAME = /\.(txt|md|csv|tsv|json|xml|ya?ml|ics|vcf|log|html?|svg|ini|conf|sql|gpx|kml|srt)$/i;
const IMAGE_NAME = /\.(jpe?g|png|gif|webp|heic|heif|avif|tiff?)$/i;

function plainText(data: Buffer) {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
  if (data.subarray(0, 4000).includes(0)) return null; // not text after all
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}

const quoted = (name: string, text: string, from: number) => {
  const cut = text.slice(from, from + MAX_TEXT);
  const next = from + MAX_TEXT < text.length ? `\n[… cut: ${text.length} characters in all, go on with offset ${from + MAX_TEXT}]` : "";
  return `<attachment name="${name.replace(/["<>\r\n]/g, "")}">\n${cut}\n</attachment>${next}`;
};

/** What the other side gets to see of a file: the picture, its text, or only a hint to use the link. */
export async function show(file: sync.Part, data: Buffer, offset = 0): Promise<Content[]> {
  const text = (t: string): Content => ({ type: "text", text: t });
  const type = file.type.toLowerCase();
  const from = Math.max(0, Math.floor(offset) || 0);
  try {
    if (isPdf(file)) {
      const r = await inWorker<{ pages: string[]; total: number }>("pdf", data, from + 4 * MAX_TEXT);
      if (!r.pages.some((p) => p)) return [text(`PDF with ${r.total} pages without any text (probably scanned). Use the download link to look at it.`)];
      const more = r.pages.length < r.total ? `, text of the first ${r.pages.length} read` : "";
      return [text(`PDF, ${r.total} pages${more}:\n${quoted(file.name, r.pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join("\n\n"), from)}`)];
    }
    if ((type.startsWith("image/") && !type.includes("svg")) || IMAGE_NAME.test(file.name)) {
      const p = await picture(data);
      return [text(p.note), { type: "image", data: p.data.toString("base64"), mimeType: p.type }];
    }
    if (TEXT_TYPE.test(type) || TEXT_NAME.test(file.name)) {
      const raw = plainText(data);
      if (raw !== null) return [text(quoted(file.name, type === "text/html" || /\.html?$/i.test(file.name) ? htmlToText(raw) : raw, from))];
    }
  } catch (e) {
    return [text(`The file could not be opened here (${(e as Error).message}). Use the download link.`)];
  }
  return [text("This kind of file can't be shown here. Use the download link.")];
}

export async function open(userId: string, id: number, part: string, offset?: number) {
  const files = await filesOf(userId, id);
  if (!files) return { error: "Mail not found." };
  if (!files.length) return { error: "This mail has no attachments." };
  const file = files.find((f) => f.part === part) ?? (!part && files.length === 1 ? files[0] : undefined);
  if (!file) return { error: `${part ? "No such part" : "Which one? Pass part"}. Files of this mail:\n${listText(files)}` };
  if (file.size > MAX_OPEN) return { file, bytes: file.size, content: [{ type: "text", text: "Too large to open here. Use the download link." }] as Content[] };
  const data = await sync.part(id, file.part);
  return { file, bytes: data.length, content: await show(file, data, offset) };
}
