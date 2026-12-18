// Web push (also on the iPhone once Photon is on the home screen) and the background jobs that feed it:
// new mail, blocked senders, snoozed mails coming back, follow-ups without an answer.
import * as webpush from "web-push";
import { config } from "../config.js";
import { all, now, one, run } from "../db.js";
import * as sync from "./sync.js";

const ALLOWED = /^https:\/\/(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9.-]+\.push\.apple\.com)\//;

function vapid() {
  const row = one<{ value: string }>("SELECT value FROM settings WHERE key = 'vapid'");
  if (row) return JSON.parse(row.value) as { publicKey: string; privateKey: string };
  const keys = webpush.generateVAPIDKeys();
  run("INSERT INTO settings (key, value) VALUES ('vapid', ?)", JSON.stringify(keys));
  return keys;
}

export const publicKey = () => vapid().publicKey;

/** Devices whose app is open right now (they get no push; the open app shows the mail itself). */
const visible = new Map<string, number>();
export function setVisible(userId: string, device: string, on: boolean) {
  const k = `${userId}|${device}`;
  if (on) visible.set(k, now() + 45_000);
  else visible.delete(k);
}

export function subscribe(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, device: string) {
  if (!ALLOWED.test(sub.endpoint)) throw Object.assign(new Error("invalid_subscription"), { status: 400 });
  run(
    "INSERT OR REPLACE INTO push_subscriptions (endpoint, user_id, data, device, created_at) VALUES (?, ?, ?, ?, ?)",
    sub.endpoint, userId, JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys }), device.slice(0, 120), now(),
  );
}
export function unsubscribe(userId: string, endpoint: string) {
  run("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", endpoint, userId);
}

export interface PushData {
  title: string;
  body: string;
  url: string;
  tag?: string;
  badge?: number;
}

export async function notify(userId: string, data: PushData, { always = false } = {}) {
  const keys = vapid();
  const subject = config.publicUrl.startsWith("https://") ? config.publicUrl : "mailto:photon@localhost.invalid";
  for (const s of all<{ endpoint: string; data: string; device: string }>("SELECT endpoint, data, device FROM push_subscriptions WHERE user_id = ?", userId)) {
    if (!always && (visible.get(`${userId}|${s.device}`) ?? 0) > now()) continue;
    try {
      await webpush.sendNotification(JSON.parse(s.data), JSON.stringify(data), {
        vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
        TTL: 86400,
        urgency: "high",
        timeout: 10000,
      });
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) run("DELETE FROM push_subscriptions WHERE endpoint = ?", s.endpoint);
      else console.log("[photon] push", (e as Error).message);
    }
  }
}

function unreadInbox(userId: string) {
  return (
    one<{ n: number }>(
      `SELECT count(*) AS n FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
       WHERE a.user_id = ? AND f.role = 'inbox' AND m.seen = 0`,
      userId,
    )?.n ?? 0
  );
}

const prefs = (userId: string) => {
  try {
    return JSON.parse(one<{ prefs: string }>("SELECT prefs FROM users WHERE id = ?", userId)?.prefs || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
};

export function setup() {
  // New mail: blocked senders go to junk, the rest may notify.
  sync.events.on("mail", (e: sync.MailEvent) => {
    if (e.type !== "new") return;
    void (async () => {
      const a = one<{ notify: number; label: string; email: string }>("SELECT notify, label, email FROM accounts WHERE id = ?", e.accountId);
      // Fetch bodies right away, so they open instantly.
      void (async () => {
        for (const m of e.mails.slice(0, 8)) await sync.body(m.id).catch(() => undefined);
      })();
      const p = prefs(e.userId);
      for (const m of e.mails) {
        const c = one<{ vip: number; blocked: number }>("SELECT vip, blocked FROM contacts WHERE user_id = ? AND address = ?", e.userId, m.from);
        if (c?.blocked) {
          await sync.move(e.userId, [m.id], "junk").catch(() => undefined);
          continue;
        }
        if (m.seen || !a?.notify) continue;
        if (one("SELECT 1 FROM muted_threads WHERE user_id = ? AND thread = ?", e.userId, m.thread)) continue;
        if (p["push.vipOnly"] && !c?.vip) continue;
        if (m.category === "newsletter" && !p["push.newsletters"]) continue;
        if (p["push.knownOnly"] && !c && !knownAddress(e.userId, m.from)) continue;
        if (quietNow(p) && !(p["push.quietVip"] && c?.vip)) continue;
        await notify(e.userId, {
          title: `${c?.vip ? "★ " : ""}${m.fromName || m.from}`,
          body: `${m.subject || "—"}\n${m.preview}`.slice(0, 220),
          url: `/m/inbox/${m.id}`,
          tag: `m${m.id}`,
          badge: unreadInbox(e.userId),
        });
      }
    })();
  });

  // Reminders: snoozed mails come back, follow-ups without an answer get flagged.
  setInterval(() => {
    const ts = now();
    for (const r of all<{ account_id: number; msgid: string; kind: string; thread: string; subject: string; user_id: string }>(
      `SELECT r.*, a.user_id FROM reminders r JOIN accounts a ON a.id = r.account_id WHERE r.done = 0 AND r.due_at <= ?`, ts,
    )) {
      run("UPDATE reminders SET done = 1 WHERE account_id = ? AND msgid = ? AND kind = ?", r.account_id, r.msgid, r.kind);
      if (r.kind === "snooze") {
        const m = one<{ id: number }>("SELECT id FROM messages WHERE account_id = ? AND msgid = ? LIMIT 1", r.account_id, r.msgid);
        if (m) void sync.setFlag(r.user_id, [m.id], "seen", false).catch(() => undefined);
        sync.emit({ type: "messages", userId: r.user_id, accountId: r.account_id });
        void notify(r.user_id, { title: "⏰ " + (r.subject || "—"), body: "", url: m ? `/m/inbox/${m.id}` : "/", tag: `r${r.msgid}` }, { always: true });
      } else {
        // Answered meanwhile? Any mail in the conversation from someone else after the sent one.
        const sent = one<{ id: number; date: number; thread: string }>("SELECT id, date, thread FROM messages WHERE account_id = ? AND msgid = ? LIMIT 1", r.account_id, r.msgid);
        const thread = sent?.thread || r.thread;
        const answered = one(
          `SELECT 1 FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
           WHERE a.user_id = ? AND m.thread = ? AND f.role NOT IN ('sent','drafts') AND m.date > ? LIMIT 1`,
          r.user_id, thread, sent?.date ?? 0,
        );
        if (answered || !sent) continue;
        void sync.setFlag(r.user_id, [sent.id], "flagged", true).catch(() => undefined);
        void notify(r.user_id, { title: "↩︎ " + (r.subject || "—"), body: "", url: `/m/sent/${sent.id}`, tag: `f${r.msgid}` }, { always: true });
      }
    }
  }, 30_000);
}

/** Somebody in the address book or someone I have written to. */
function knownAddress(userId: string, address: string) {
  const a = address.toLowerCase();
  if (one("SELECT 1 FROM contacts WHERE user_id = ? AND address = ? AND from_me > 0", userId, a)) return true;
  return !!one(
    `SELECT 1 FROM dav_contacts k JOIN dav_collections c ON c.id = k.collection_id JOIN dav_sources s ON s.id = c.source_id WHERE s.user_id = ? AND lower(k.emails) LIKE ? LIMIT 1`,
    userId, `%"${a.replace(/["%_]/g, "")}"%`,
  );
}

/** Quiet hours ("22:00"–"07:00", in the user's time zone as the app last reported it). */
function quietNow(p: Record<string, unknown>) {
  const q = p["push.quiet"] as { on?: boolean; from?: string; to?: string } | undefined;
  if (!q?.on || !q.from || !q.to) return false;
  const tz = typeof p.tz === "string" ? p.tz : process.env.PHOTON_TZ || "Europe/Berlin";
  let hm: string;
  try {
    hm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  } catch {
    return false;
  }
  return q.from <= q.to ? hm >= q.from && hm < q.to : hm >= q.from || hm < q.to;
}
