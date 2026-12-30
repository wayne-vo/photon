// Anthropic + Paperless-ngx stand-ins for the demo screenshots.
import http from "node:http";

const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const read = (req) => new Promise((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => r(s ? JSON.parse(s) : {})); });

const analyses = [
  [/Hike on Saturday/, { summary: "Lena suggests hiking the ridge trail on Saturday and wants an answer by Friday evening to book the hut.", points: ["Pick-up Saturday 8:30", "Lunch at the hut, back by 5 pm"], todos: [{ text: "Answer Lena about Saturday", due: "2026-12-25" }], replies: [{ label: "I'm in", instruction: "Say yes, 8:30 works, looking forward to it" }, { label: "Can't make it", instruction: "Decline kindly, suggest another weekend" }, { label: "Later start?", instruction: "Ask whether 9:30 would work too" }], priority: "high", needsReply: true }],
  [/invoice for December/, { summary: "Northwind Energy's December invoice: EUR 108.90, collected by direct debit on 15 January.", points: ["Amount EUR 108.90", "Direct debit on 15 January 2027", "312 kWh used"], todos: [], replies: [], priority: "normal", needsReply: false }],
  [/Launch plan/, { summary: "Jonas reworked the launch slides and wants your final look before 4 pm today.", points: ["Pricing slide moved up", "Roadmap cut to three items", "Goes to the board after your OK"], todos: [{ text: "Review launch slides", due: "2026-12-19T16:00" }], replies: [{ label: "Looks good", instruction: "Approve, send it to the board" }, { label: "One more change", instruction: "Ask for a small change on the roadmap slide" }], priority: "high", needsReply: true }],
];
const generic = { summary: "A short note – nothing to do right now.", points: [], todos: [], replies: [], priority: "low", needsReply: false };

const TITLES = {
  "Invoice-2026-12.pdf": { title: "Northwind Energy invoice December 2026", correspondent: "Northwind Energy", documentType: "Invoice", tags: ["Electricity"], created: "2026-12-15" },
  "Boarding-Pass.pdf": { title: "Orbit Air boarding pass Berlin – Lisbon", correspondent: "Orbit Air", documentType: "Ticket", tags: ["Travel"], created: "2027-01-09" },
  "Statement-2026-11.pdf": { title: "Harbor Bank statement November 2026", correspondent: "Harbor Bank", documentType: "Statement", tags: ["Bank"], created: "2026-11-30" },
  "Payslip-2026-12.pdf": { title: "Lumen Studio payslip December 2026", correspondent: "Lumen Studio", documentType: "Payslip", tags: ["Salary"], created: "2026-12-18" },
};

function sse(res, blocks) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: "m", role: "assistant", content: [], usage: { input_tokens: 900, output_tokens: 1 } } });
  blocks.forEach((b, i) => {
    if (b.type === "text") {
      ev("content_block_start", { index: i, content_block: { type: "text", text: "" } });
      for (const part of b.text.match(/.{1,24}/gs)) ev("content_block_delta", { index: i, delta: { type: "text_delta", text: part } });
    } else {
      ev("content_block_start", { index: i, content_block: { type: "tool_use", id: `tu${i}${Date.now()}`, name: b.name, input: {} } });
      ev("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    ev("content_block_stop", { index: i });
  });
  ev("message_delta", { delta: { stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" }, usage: { output_tokens: 180 } });
  ev("message_stop", {});
  res.end();
}

const lists = {
  tags: ["Bank", "Electricity", "Insurance", "Salary", "Tax", "Travel"],
  correspondents: ["Harbor Bank", "Lumen Studio", "Northwind Energy", "Orbit Air"],
  types: ["Invoice", "Payslip", "Statement", "Ticket"],
};
const page = (names) => ({ count: names.length, next: null, results: names.map((name, i) => ({ id: i + 1, name })) });

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/v1/models") return json(res, 200, { data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }, { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], has_more: false });
  if (u.pathname === "/v1/messages") {
    const b = await read(req);
    const text = JSON.stringify(b.messages);
    if (!b.stream) {
      const tool = b.tools?.[0];
      const props = Object.keys(tool?.input_schema?.properties ?? {});
      let input = {};
      if (props.includes("summary")) input = (analyses.find(([re]) => re.test(text)) ?? [, generic])[1];
      else if (props.includes("proposals")) input = { proposals: [] };
      else if (props.includes("items") && /translator/.test(JSON.stringify(b.system))) input = { items: JSON.parse(b.messages[0].content).map((x) => ({ i: x.i, t: x.t.replace(/(<[^>]*>)|(\p{L}+)/gu, (_, mark, word) => mark ?? `${word}°`) })) };
      else if (props.includes("matches")) input = { matches: [] };
      else if (props.includes("correspondent")) input = Object.values(TITLES).find((x) => text.includes(x.correspondent)) ?? TITLES["Invoice-2026-12.pdf"];
      return json(res, 200, { id: "m", type: "message", role: "assistant", content: [{ type: "tool_use", id: "t1", name: tool?.name ?? "answer", input }], stop_reason: "tool_use", usage: { input_tokens: 800, output_tokens: 120 } });
    }
    const last = b.messages.at(-1);
    const results = Array.isArray(last.content) ? last.content.filter((c) => c.type === "tool_result") : [];
    const resultText = results.map((r) => (typeof r.content === "string" ? r.content : JSON.stringify(r.content))).join("\n");
    if (!results.length) return sse(res, [{ type: "tool_use", name: "find_pdfs", input: { days: 30 } }]);
    if (resultText.includes("mails from the last")) {
      const items = [];
      for (const m of resultText.matchAll(/<mail id="(\d+)">[\s\S]*?<\/mail>/g)) {
        for (const p of m[0].matchAll(/part ([^:]+): (\S+\.pdf)/g)) {
          const t = TITLES[p[2]];
          if (t && t.documentType !== "Payslip") items.push({ mailId: Number(m[1]), part: p[1], ...t });
        }
      }
      return sse(res, [{ type: "text", text: `I found ${items.length} PDFs worth keeping. I left out the payslip – it's already in your work archive.` }, { type: "tool_use", name: "propose_paperless", input: { title: `File ${items.length} documents`, items } }]);
    }
    return sse(res, [{ type: "text", text: 'Tick off what you want and tap "File in Paperless" – nothing is sent before that.' }]);
  }
  // Paperless-ngx
  if (u.pathname === "/api/documents/") return json(res, 200, { count: 1284, next: null, results: [] });
  if (u.pathname === "/api/tags/") return json(res, 200, page(lists.tags));
  if (u.pathname === "/api/correspondents/") return json(res, 200, page(lists.correspondents));
  if (u.pathname === "/api/document_types/") return json(res, 200, page(lists.types));
  json(res, 404, { error: "not here" });
}).listen(4100, () => console.log("mock 4100"));
