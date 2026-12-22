import assert from "node:assert/strict";
import { test } from "node:test";
import { pickMail, readAnswer, shape } from "../src/mail/owa.js";

const conversation = {
  ConversationId: { Id: "AQQk1" }, ConversationTopic: "Hello", UniqueSenders: ["Alex"], LastDeliveryTime: "2026-12-22T10:00:00Z", UnreadCount: 1, HasAttachments: true, Preview: " Hi ", ItemIds: [{ Id: "AQMk1" }],
};
const mail = (id: string, date: string, body = "<p>Hi</p>") => ({
  ItemId: { Id: id }, ConversationId: { Id: "AQQk1" }, Subject: "Hello", DateTimeReceived: date, IsRead: true,
  From: { Mailbox: { Name: "Alex", EmailAddress: "Alex@Example.com" } }, ToRecipients: [{ Name: "Me", EmailAddress: "me@outlook.com" }], UniqueBody: { BodyType: "HTML", Value: body },
});

test("finds conversations wherever they sit in an answer", () => {
  const r = readAnswer({ a: [{ b: { Body: { Conversations: [conversation] } } }] });
  assert.equal(r.listSeen, true);
  assert.deepEqual(r.list, [{ conversation: "AQQk1", item: "AQMk1", subject: "Hello", fromName: "Alex", fromAddr: "", date: Date.parse("2026-12-22T10:00:00Z"), seen: false, preview: "Hi", attachments: true }]);
});

test("an empty inbox is a list, an unrelated answer is not", () => {
  assert.equal(readAnswer({ Body: { Conversations: [] } }).listSeen, true);
  assert.equal(readAnswer({ Body: { Settings: [{ Subject: "x" }] } }).listSeen, false);
});

test("picks the mail a list entry stands for", () => {
  const { mails, list } = readAnswer({ Items: [mail("A", "2026-12-20T10:00:00Z"), mail("B", "2026-12-22T09:59:00Z")] });
  assert.equal(list.length, 0);
  assert.equal(mails[0].fromAddr, "alex@example.com");
  assert.equal(pickMail(mails, { conversation: "AQQk1", item: "", date: Date.parse("2026-12-22T10:00:00Z") })?.item, "B");
  assert.equal(pickMail(mails, { conversation: "AQQk1", item: "A", date: 0 })?.item, "A");
  assert.equal(pickMail(mails, { conversation: "other", item: "Z", date: 0 }), null);
});

test("the diagnosis holds no contents", () => {
  const s = JSON.stringify(shape({ Conversations: [conversation], "me@outlook.com": { Id9: "secret" } }));
  assert.ok(!/Alex|Hello|AQQk|outlook\.com|secret|2026/.test(s), s);
});
