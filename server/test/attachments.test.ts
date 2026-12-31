import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "photon-test-"));
process.env.PHOTON_SECRET = "test-secret-test-secret-test-secret-1";

// 64 × 48 px, all red.
const HEIC = "AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAX1tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABoQABAAAAAAAAAB0AAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA/WlwcnAAAADdaXBjbwAAAHZodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQAqQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbq5Ka5uAhoMCAAAAMDIAAAAwAhYgABAAZEAcFzwIkAAAATY29scm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAoY2xhcAAAAEAAAAABAAAAMAAAAAEAAAAAAAAAAv////AAAAACAAAAEHBpeGkAAAAAAwgICAAAABhpcG1hAAAAAAAAAAEAAQWBAgMFhAAAACVtZGF0AAAAGSgBrxOA9SeBP//gpUf/utZ4fg8Lfnny1PA=";

test("attachments over MCP: pictures, PDF text, text files and download links", async () => {
  const { default: sharp } = await import("sharp");
  const { db, run } = await import("../src/db.js");
  const sync = await import("../src/mail/sync.js");
  const auth = await import("../src/mcp/auth.js");
  const { mcpRoot } = await import("../src/mcp/server.js");
  const { mailPdf } = await import("../src/mail/pdf.js");
  db.exec("PRAGMA foreign_keys = OFF");

  // Noise does not compress: the worst case for the size limit. Orientation 6 = lying on its side.
  const noise = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 60 } } })
    .jpeg({ quality: 95 }).withMetadata({ orientation: 6 }).toBuffer();
  const small = await sharp({ create: { width: 20, height: 10, channels: 4, background: "#0f08" } }).png().toBuffer();
  const pdf = await mailPdf({ subject: "Rechnung 4471", from: "a@example.org", to: "b@example.org", cc: "", date: 0, text: "Betrag 108,90", attachments: [] });
  const files: [string, string, Buffer][] = [
    ["foto.jpg", "image/jpeg", noise],
    ["logo.png", "image/png", small],
    ["IMG_1.HEIC", "application/octet-stream", Buffer.from(HEIC, "base64")],
    ["rechnung.pdf", "application/pdf", pdf],
    ["liste.csv", "text/csv", Buffer.from("Größe;1", "latin1")],
    ["kaputt.pdf", "application/pdf", Buffer.from("no pdf")],
    ["paket.zip", "application/zip", Buffer.from([80, 75, 3, 4, 0])],
    ["böse.png", "image/png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>')],
  ];
  const parts = files.map(([name, type, d], i) => ({ part: String(i + 2), name, type, size: d.length, cid: "" }));
  const mail = (user: string) => {
    run("INSERT INTO users (id, username, display_name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, 'x', 'user', 0, 0)", user, user, user);
    const acc = Number(run("INSERT INTO accounts (user_id, email, provider, imap_host, imap_port, smtp_host, smtp_port, username, secret_enc, created_at) VALUES (?, ?, 'test', 'h', 1, 'h', 1, 'x', 'x', 0)", user, `${user}@example.org`).lastInsertRowid);
    const folder = Number(run("INSERT INTO folders (account_id, path, name, role) VALUES (?, 'INBOX', 'INBOX', 'inbox')", acc).lastInsertRowid);
    const id = Number(run("INSERT INTO messages (account_id, folder_id, uid, subject, date) VALUES (?, ?, 1, 'Post', 0)", acc, folder).lastInsertRowid);
    run("INSERT INTO bodies (message_id, text, attachments, fetched_at) VALUES (?, 'Hallo', ?, 0)", id, JSON.stringify(parts));
    return id;
  };
  sync.foreign.test = { part: async (_a: number, _m: number, p: string) => files[Number(p) - 2][2] } as never;
  const mine = mail("anna");
  const other = mail("ben");

  const { key, id: grant } = auth.createKey("anna", "Test", ["read"]);
  const call = async (name: string, args: object) => {
    const r = await mcpRoot.request("http://photon.test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return ((await r.json()) as { result: { isError: boolean; content: { type: string; text: string; data: string; mimeType: string }[] } }).result;
  };
  const get = (i: number) => call("get_attachment", { id: mine, part: String(i + 2) });

  assert.match((await call("read_mail", { id: mine })).content[0].text, /part 2 \| foto\.jpg \| image\/jpeg/);

  const photo = await get(0);
  const shown = photo.content.find((c) => c.type === "image")!;
  const meta = await sharp(Buffer.from(shown.data, "base64")).metadata();
  assert.ok(meta.height! > meta.width!, "turned upright");
  assert.ok(shown.data.length < 1_000_000, `small enough: ${shown.data.length}`);

  const logo = (await get(1)).content[2];
  assert.deepEqual([logo.mimeType, logo.data], ["image/png", small.toString("base64")]);

  const heic = (await get(2)).content[2];
  assert.equal(heic.mimeType, "image/jpeg");
  const red = await sharp(Buffer.from(heic.data, "base64")).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([red.info.width, red.info.height], [64, 48]);
  assert.ok(red.data[0] > 150 && red.data[1] < 80);

  assert.match((await get(3)).content[1].text, /page 1[^]*108,90/);
  assert.match((await get(4)).content[1].text, /Größe;1/);
  for (const i of [5, 6, 7]) {
    const r = await get(i);
    assert.equal(r.content.length, 2);
    assert.match(r.content[1].text, /download link/);
  }

  // Never other people's mail.
  assert.equal((await call("get_attachment", { id: other, part: "2" })).isError, true);
  assert.match((await call("get_attachment", { id: mine })).content[0].text, /Which one/);

  const link = /http:\S+/.exec(photo.content[0].text)![0];
  const file = await mcpRoot.request(link);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition")!, /^attachment; filename\*=UTF-8''foto\.jpg$/);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(noise));
  assert.equal((await mcpRoot.request(link.slice(0, -3) + "abc")).status, 404);
  // Disconnecting the app ends its links too.
  auth.deleteGrant("anna", grant);
  assert.equal((await mcpRoot.request(link)).status, 404);
});
