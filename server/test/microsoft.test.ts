import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "photon-test-"));
process.env.PHOTON_SECRET = "test-secret-test-secret-test-secret-1";

test("sending switched off by Microsoft is not reported as a wrong password", async () => {
  const { errorCode } = await import("../src/mail/sync.js");
  const e = Object.assign(new Error("Invalid login: 535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox."), { code: "EAUTH" });
  assert.equal(errorCode(e), "smtp_disabled");
  assert.equal(errorCode(new Error("Invalid login: 535 Authentication failed")), "mail_auth");
});
