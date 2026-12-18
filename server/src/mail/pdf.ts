// A mail as a simple, readable PDF (header block, text, list of attachments). The exact look is what the browser's
// print dialog gives; this one is for storing mails (e.g. in Nextcloud) without a browser.
import PDFDocument from "pdfkit";

// The built-in PDF fonts know Latin-1 plus a few typographic marks; everything else becomes "?".
const EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const clean = (s: string) =>
  s
    .replace(/\r/g, "")
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "")
    .replace(/[^\n\t\u0020-\u00ff]/gu, (ch) => (EXTRA.includes(ch) ? ch : ch === "\u2009" || ch === "\u202f" || ch === "\u00a0" ? " " : "?"));

export function mailPdf(m: {
  subject: string;
  from: string;
  to: string;
  cc: string;
  date: number;
  text: string;
  attachments: string[];
  locale?: string;
}) {
  return new Promise<Buffer>((ok, no) => {
    const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: clean(m.subject || "Mail"), Creator: "Photon" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => ok(Buffer.concat(chunks)));
    doc.on("error", no);
    doc.font("Helvetica-Bold").fontSize(16).fillColor("#111827").text(clean(m.subject || "(ohne Betreff)"));
    doc.moveDown(0.6);
    const row = (k: string, v: string) => {
      if (!v) return;
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#6b7280").text(`${k}  `, { continued: true });
      doc.font("Helvetica").fillColor("#111827").text(clean(v));
    };
    const de = (m.locale ?? "de").startsWith("de");
    row(de ? "Von" : "From", m.from);
    row(de ? "An" : "To", m.to);
    row("Cc", m.cc);
    row(de ? "Datum" : "Date", new Date(m.date).toLocaleString(de ? "de-DE" : "en-GB", { dateStyle: "full", timeStyle: "short", timeZone: process.env.PHOTON_TZ || "Europe/Berlin" }));
    if (m.attachments.length) row(de ? "Anhänge" : "Attachments", m.attachments.join(", "));
    doc.moveDown(0.5);
    doc.moveTo(doc.x, doc.y).lineTo(doc.page.width - 56, doc.y).strokeColor("#e5e7eb").stroke();
    doc.moveDown(0.8);
    doc.font("Helvetica").fontSize(10.5).fillColor("#111827").text(clean(m.text || ""), { lineGap: 2 });
    doc.end();
  });
}
