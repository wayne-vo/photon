import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

// A stand-in for the Anthropic API: answers in upper case; `reply` can change that.
type Item = { i: number; t: string };
let calls: Item[][] = [];
let reply: (items: Item[]) => { status?: number; items?: unknown } = (items) => ({ items: items.map((x) => ({ i: x.i, t: x.t.toUpperCase() })) });
const server = http.createServer((req, res) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => {
    const items = JSON.parse(JSON.parse(s).messages[0].content) as Item[];
    calls.push(items);
    const r = reply(items);
    res.writeHead(r.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(r.status ? { error: { type: "invalid_request_error", message: "no" } } : { content: [{ type: "tool_use", id: "t", name: "answer", input: { items: r.items } }], stop_reason: "tool_use", usage: {} }));
  });
});
let mod: typeof import("../src/ai/translate.js");
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "photon-test-"));
  process.env.PHOTON_SECRET = "test-secret-test-secret-test-secret-1";
  process.env.PHOTON_ANTHROPIC_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.PHOTON_ANTHROPIC_KEY = "sk-ant-test";
  const { db } = await import("../src/db.js");
  db.exec("PRAGMA foreign_keys = OFF");
  mod = await import("../src/ai/translate.js");
});
after(() => server.close());

const run = async (texts: string[]) => {
  calls = [];
  const got: string[] = [];
  let last = 0;
  await mod.translate("u", texts, "de", (items, progress) => {
    for (const x of items) got[x.i] = x.t;
    last = progress;
  });
  return { got, last };
};

test("batches keep order and every piece, long pieces stand alone", () => {
  const texts = ["a".repeat(2000), "b".repeat(1500), "c".repeat(9000), "d", "e"];
  const b = mod.batches(texts);
  assert.deepEqual(b.map((x) => x.map((p) => p.i)), [[0], [1], [2], [3, 4]]);
  assert.deepEqual(b.flat().map((p) => p.text), texts);
  assert.equal(mod.batches(Array(130).fill("x")).length, 3);
  assert.deepEqual(mod.batches([]), []);
});

test("every piece comes back in its place, a second time from the cache", async () => {
  const texts = Array.from({ length: 200 }, (_, i) => `piece ${i}`);
  const a = await run(texts);
  assert.deepEqual(a.got, texts.map((t) => t.toUpperCase()));
  assert.equal(a.last, 1);
  assert.equal(calls.length, 4);
  assert.deepEqual((await run(texts)).got, a.got);
  assert.equal(calls.length, 0);
});

test("left out pieces are asked for once more, strange answers are ignored", async () => {
  const normal = reply;
  reply = (items) => ({ items: items.length > 1 ? [{ i: items[0].i, t: "EINS" }, { i: 99, t: "?" }, null, { i: items[1].i }] : [{ i: items[0].i, t: "ZWEI" }] });
  assert.deepEqual((await run(["one", "two"])).got, ["EINS", "ZWEI"]);
  assert.equal(calls.length, 2);
  reply = () => ({ items: "broken" });
  assert.deepEqual((await run(["three"])).got, []);
  reply = normal;
  assert.deepEqual((await run(["three"])).got, ["THREE"], "an incomplete answer is not cached");
});

test("an API error reaches the caller", async () => {
  reply = () => ({ status: 401 });
  await assert.rejects(run(["four"]), { code: "ai_bad_key" });
});
