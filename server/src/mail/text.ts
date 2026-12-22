// Text helpers: decode raw body parts, HTML → plain text, one-line previews, subject core, category guess.
import iconv from "iconv-lite";
import { Parser } from "htmlparser2";
import libqp from "libqp";

export function decodePart(buf: Buffer, encoding?: string, charset?: string, alreadyDecoded = false): string {
  let b = buf;
  const enc = String(encoding || "").toLowerCase();
  if (!alreadyDecoded) {
    if (enc === "base64") {
      const s = b.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, "");
      b = Buffer.from(s.slice(0, s.length - (s.length % 4)), "base64");
    } else if (enc === "quoted-printable") {
      b = libqp.decode(b.toString("latin1").replace(/=[0-9A-F]?$/i, ""));
    }
  }
  const cs = String(charset || "utf-8").toLowerCase();
  try {
    return iconv.encodingExists(cs) ? iconv.decode(b, cs) : b.toString("utf8");
  } catch {
    return b.toString("utf8");
  }
}

const SKIP = new Set(["style", "script", "head", "title"]);
const LINE_END = new Set(["p", "div", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote"]);

export function htmlToText(h: string) {
  let out = "";
  let skip = 0;
  let depth = 0;
  let stopped = false;
  const parser = new Parser(
    {
      onopentag(name) {
        // Absurdly deep nesting only happens in crafted mails and gets slower with every level: stop there.
        if (++depth > 1500) {
          stopped = true;
          return parser.pause();
        }
        // Content after a <head> that was never closed.
        if (name === "body") skip = 0;
        if (SKIP.has(name)) skip++;
        else if (!skip) out += name === "br" ? "\n" : name === "li" ? "• " : " ";
      },
      ontext(t) {
        if (!skip && !stopped) out += t;
      },
      onclosetag(name) {
        depth--;
        if (SKIP.has(name)) skip = Math.max(0, skip - 1);
        else if (!skip) out += LINE_END.has(name) ? "\n" : name === "br" ? "" : " ";
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  const source = String(h || "");
  for (let i = 0; i < source.length && !stopped; i += 65536) parser.write(source.slice(i, i + 65536));
  if (!stopped) parser.end();
  return out
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0\u00ad\u200b-\u200d\u034f]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** One line without quotes and signature, for the message list. */
export function previewFrom(text: string) {
  const lines: string[] = [];
  for (const raw of String(text || "").split("\n")) {
    const t = raw.trim();
    if (/^>/.test(t)) continue;
    if (/^(am|on) .{5,120}(schrieb|wrote).{0,40}:$/i.test(t)) break;
    if (t === "--" || t === "-- ") break;
    if (/^-{4,}\s*(original|ursprüngliche)/i.test(t)) break;
    if (t) lines.push(t);
    if (lines.join(" ").length > 300) break;
  }
  return lines.join(" ").replace(/\s+/g, " ").slice(0, 280);
}

export const subjectCore = (s: string) =>
  String(s || "")
    .replace(/^\s*((re|aw|wg|fw|fwd|antw|sv|vs)(\[\d+\])?\s*:\s*)+/i, "")
    .trim()
    .toLowerCase();

export type Category = "" | "invoice" | "newsletter" | "notification";

export function guessCategory(o: { subject: string; preview: string; from: string; list: boolean; attachments: string[] }): Category {
  const t = `${o.subject} ${o.preview}`;
  if (
    /\b(rechnung|invoice|beleg|quittung|zahlungsbest|receipt|abrechnung|kontoauszug|ihre bestellung|order confirmation|gutschrift|mahnung)/i.test(t) ||
    o.attachments.some((a) => /rechnung|invoice|beleg|receipt/i.test(a))
  )
    return "invoice";
  if (o.list) return "newsletter";
  if (/^(no-?reply|noreply|do-?not-?reply|notification|notifications|benachrichtigung|info|news|alerts?|service|support|mailer-daemon|postmaster)@/i.test(o.from))
    return "notification";
  return "";
}
