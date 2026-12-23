import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "photon-test-"));
process.env.PHOTON_SECRET = "test-secret-test-secret-test-secret-1";

test("several folders with the same role count as one, the right one is the main folder", async () => {
  const { all, db, one, run } = await import("../src/db.js");
  const sync = await import("../src/mail/sync.js");
  db.exec("PRAGMA foreign_keys = OFF");
  const account = (provider: string) =>
    Number(run("INSERT INTO accounts (user_id, email, provider, imap_host, imap_port, smtp_host, smtp_port, username, secret_enc, created_at) VALUES ('u', ?, ?, 'h', 1, 'h', 1, 'x', 'x', 0)", `${provider}@example.org`, provider).lastInsertRowid);
  const folder = (acc: number, p: string, role: string, total: number) =>
    Number(run("INSERT INTO folders (account_id, path, name, role, total) VALUES (?, ?, ?, ?, ?)", acc, p, p, role, total).lastInsertRowid);
  const main = (acc: number, role: string) => sync.roleFolder(acc, role)?.path;

  const icloud = account("icloud");
  const old = folder(icloud, "Gesendete Elemente", "sent", 0);
  folder(icloud, "Sent", "sent", 900);
  folder(icloud, "Sent Messages", "sent", 5);
  const own = folder(icloud, "Work", "", 3);
  const own2 = folder(icloud, "Home", "", 3);
  sync.pickMainFolders(icloud, new Set());
  assert.equal(main(icloud, "sent"), "Sent Messages");
  // What the server says wins.
  sync.pickMainFolders(icloud, new Set(["Sent"]));
  assert.equal(main(icloud, "sent"), "Sent");

  // Unknown provider: the fullest folder, and the choice stays when another one overtakes it.
  const other = account("imap");
  const a = folder(other, "Sent", "sent", 1);
  folder(other, "Sent Items", "sent", 50);
  sync.pickMainFolders(other, new Set());
  assert.equal(main(other, "sent"), "Sent Items");
  run("UPDATE folders SET total = 100 WHERE id = ?", a);
  sync.pickMainFolders(other, new Set());
  assert.equal(main(other, "sent"), "Sent Items");

  // Any of them stands for all of its mailbox; ordinary folders stay alone.
  assert.deepEqual(sync.folderGroup(old).map((f) => f.path).sort(), ["Gesendete Elemente", "Sent", "Sent Messages"]);
  assert.deepEqual(sync.folderGroup(own).map((f) => f.id), [own]);
  assert.deepEqual(sync.folderGroup(own2).map((f) => f.id), [own2]);
  assert.equal(all("SELECT 1 FROM folders WHERE account_id = ? AND main = 1", icloud).length, 1);
  assert.ok(one("SELECT 1 FROM folders WHERE id = ? AND main = 0", old));
});
