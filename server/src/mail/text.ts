// Text helpers: decode raw body parts, HTML → plain text, one-line previews, subject core, category guess.
import iconv from "iconv-lite";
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

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö",
  Uuml: "Ü", szlig: "ß", euro: "€", ndash: "–", mdash: "—", hellip: "…", zwnj: "", shy: "",
};
export function entities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1);
      try {
        return String.fromCodePoint(n);
      } catch {
        return "";
      }
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(h: string) {
  return entities(
    String(h || "")
      .replace(/<(style|script|head|title)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|tr|h\d|li|blockquote)>/gi, "\n")
      .replace(/<li[^>]*>/gi, "• ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0\u200b-\u200d\u034f]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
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
