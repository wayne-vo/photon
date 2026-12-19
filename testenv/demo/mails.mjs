// Demo data for Photon screenshots – everything invented.
import PDFDocument from "../../node_modules/pdfkit/js/pdfkit.js";

function pdf(lines) {
  return new Promise((res) => {
    const d = new PDFDocument({ size: "A4", margin: 56 });
    const chunks = [];
    d.on("data", (c) => chunks.push(c));
    d.on("end", () => res(Buffer.concat(chunks)));
    d.fontSize(22).text(lines[0]);
    d.moveDown();
    d.fontSize(12);
    for (const l of lines.slice(1)) d.text(l).moveDown(0.4);
    d.end();
  });
}

const H = 3600e3;
const now = Date.now();
const at = (hoursAgo) => new Date(now - hoursAgo * H).toUTCString();
let n = 0;
function raw({ from, to, subject, date, text, html, pdfs = [], headers = "" }) {
  const id = `<demo${++n}@photon.example>`;
  const base = `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nDate: ${date}\r\nMessage-ID: ${id}\r\nMIME-Version: 1.0\r\n${headers}`;
  const body = html
    ? `Content-Type: multipart/alternative; boundary="alt"\r\n\r\n--alt\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${text}\r\n--alt\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${html}\r\n--alt--\r\n`
    : `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${text}\r\n`;
  if (!pdfs.length) return base + body;
  let s = base + `Content-Type: multipart/mixed; boundary="mix"\r\n\r\n--mix\r\n${body}`;
  for (const p of pdfs) {
    const b64 = p.data.toString("base64").replace(/.{76}/g, "$&\r\n");
    s += `--mix\r\nContent-Type: application/pdf; name="${p.name}"\r\nContent-Disposition: attachment; filename="${p.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64}\r\n`;
  }
  return s + "--mix--\r\n";
}

export async function build() {
  const me = "Alex Morgan <alex.morgan@icloud.example>";
  const work = "Alex Morgan <alex@lumen-studio.example>";
  const bill = await pdf(["Northwind Energy", "Invoice 2026-12-4471", "Customer: Alex Morgan", "Period: 1 – 31 December 2026", "Electricity 312 kWh: EUR 96.40", "Base fee: EUR 12.50", "Total due: EUR 108.90 – by 15 January 2027"]);
  const pass = await pdf(["Orbit Air – Boarding pass", "Passenger: MORGAN / ALEX", "OA 2318 Berlin (BER) → Lisbon (LIS)", "Fri 9 January 2027 · 07:15 · Seat 14A", "Booking reference QX7P2L"]);
  const stmt = await pdf(["Harbor Bank", "Account statement November 2026", "Alex Morgan · Current account", "Opening balance EUR 3,214.55", "Closing balance EUR 2,987.10"]);
  const slip = await pdf(["Lumen Studio GmbH", "Payslip December 2026", "Alex Morgan · Senior Designer", "Net pay EUR 3,980.00"]);
  const personal = [
    raw({ from: "Lena Hoffmann <lena.hoffmann@mail.example>", to: me, subject: "Hike on Saturday?", date: at(1.2), text: "Hi Alex,\n\nthe weather looks great for Saturday. Shall we do the ridge trail again? I'd pick you up at 8:30, we could have lunch at the hut and be back by 5.\n\nLet me know by Friday evening so I can book the table.\n\nLena" }),
    raw({ from: "Northwind Energy <billing@northwind-energy.example>", to: me, subject: "Your invoice for December 2026", date: at(3), text: "Dear Alex Morgan,\n\nplease find attached your invoice for December 2026.\n\nAmount due: EUR 108.90\nDue date: 15 January 2027\n\nThe amount will be collected by direct debit. Thank you for choosing green energy!\n\nYour Northwind Energy team", pdfs: [{ name: "Invoice-2026-12.pdf", data: bill }] }),
    raw({ from: "Maya Chen <maya.chen@mail.example>", to: me, subject: "Photos from the birthday 🎉", date: at(5), text: "Hey! Here's the link to all the photos from Sunday. The one with the cake is my favourite. Thanks again for organising everything – it was the best evening in ages.\n\nMaya" }),
    raw({ from: "Orbit Air <booking@orbit-air.example>", to: me, subject: "Your booking confirmation – Berlin → Lisbon", date: at(20), text: "Booking reference: QX7P2L\n\nFri 9 January 2027, 07:15 BER → 10:05 LIS\nSun 11 January 2027, 18:40 LIS → 23:20 BER\n\nYour boarding pass is attached. Online check-in opens 30 hours before departure.", pdfs: [{ name: "Boarding-Pass.pdf", data: pass }] }),
    raw({ from: "The Weekly Byte <hello@weeklybyte.example>", to: me, subject: "This week: tiny servers, big ideas", date: at(26), headers: "List-Unsubscribe: <mailto:unsubscribe@weeklybyte.example>\r\nList-Id: The Weekly Byte <weekly.weeklybyte.example>\r\n", text: "Five stories worth your coffee: self-hosting on a Raspberry Pi, why IMAP IDLE still matters, and a calmer inbox in five minutes a day." }),
    raw({ from: "City Library <service@citylibrary.example>", to: me, subject: "Reminder: 2 books due on Monday", date: at(30), text: "Dear reader,\n\n\"The Long Way Home\" and \"Gardens of Light\" are due on Monday, 21 December. You can renew them online once." }),
    raw({ from: "Harbor Bank <noreply@harborbank.example>", to: me, subject: "Your statement for November 2026", date: at(52), text: "Dear Alex Morgan,\n\nyour account statement for November 2026 is ready. You'll find it attached as a PDF.\n\nHarbor Bank", pdfs: [{ name: "Statement-2026-11.pdf", data: stmt }] }),
    raw({ from: "Sam Rivera <sam.rivera@mail.example>", to: me, subject: "Dinner next week?", date: at(75), text: "Hi Alex, we finally have the new table – come over for dinner next week? Tuesday or Thursday would work for us. Sam" }),
  ];
  const workMails = [
    raw({ from: "Jonas Becker <jonas@lumen-studio.example>", to: work, subject: "Re: Launch plan Q1 – final slides", date: at(2), text: "Hi Alex,\n\nthanks for the comments. I moved the pricing slide up and cut the roadmap to three items. Could you have a last look before 4 pm? Then I'll send it to the board.\n\nJonas" }),
    raw({ from: "Priya Nair <priya@lumen-studio.example>", to: work, subject: "Design review moved to 3 pm", date: at(4), text: "Quick heads-up: the design review is now at 3 pm in the big room. Bring the new onboarding screens if you can. Priya" }),
    raw({ from: "Lumen Studio People <people@lumen-studio.example>", to: work, subject: "Your payslip for December 2026", date: at(28), text: "Hi Alex, your payslip for December 2026 is attached.", pdfs: [{ name: "Payslip-2026-12.pdf", data: slip }] }),
    raw({ from: "Build Bot <builds@lumen-studio.example>", to: work, subject: "✅ main is green again", date: at(31), text: "All 248 checks passed on main (commit 4f2a9c1)." }),
  ];
  const throwaway = [
    raw({ from: "Gadget Corner <hello@gadgetcorner.example>", to: "Alex <quiet-otter-17@throwaway.example>", subject: "Confirm your sign-up", date: at(6), text: "Click the button to confirm your sign-up and get 10 % off your first order." }),
    raw({ from: "Gadget Corner <hello@gadgetcorner.example>", to: "Alex <quiet-otter-17@throwaway.example>", subject: "Your 10 % code is inside", date: at(48), text: "Here is your code: HELLO10" }),
  ];
  return { personal, work: workMails, throwaway };
}
