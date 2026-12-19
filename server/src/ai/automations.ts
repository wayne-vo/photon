// Claude automations: a free instruction that runs on a schedule (daily, on weekdays, monthly, every few hours).
// Each run is an ordinary chat (marked with the automation), so its progress and result show in the chat list.
import { z } from "zod";
import { all, now, one, run } from "../db.js";
import { userPrefs, type UserRow } from "../auth.js";
import { FALLBACK_TZ } from "../dav/ical.js";
import * as push from "../mail/push.js";
import { AiError, ready } from "./claude.js";
import * as chats from "./chats.js";

export const scheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily"), time: z.string().regex(/^\d{2}:\d{2}$/) }),
  /** days: 0 = Monday … 6 = Sunday */
  z.object({ kind: z.literal("weekly"), time: z.string().regex(/^\d{2}:\d{2}$/), days: z.array(z.number().int().min(0).max(6)).min(1).max(7) }),
  z.object({ kind: z.literal("monthly"), time: z.string().regex(/^\d{2}:\d{2}$/), day: z.number().int().min(1).max(28) }),
  z.object({ kind: z.literal("hourly"), every: z.number().int().min(1).max(24) }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

interface Row {
  id: number;
  user_id: string;
  name: string;
  prompt: string;
  schedule: string;
  auto_apply: number;
  notify: number;
  enabled: number;
  next_run: number | null;
  last_run: number | null;
  last_state: string;
  last_chat: string | null;
  created_at: number;
}

function tzOf(userId: string) {
  const u = one<UserRow>("SELECT * FROM users WHERE id = ?", userId);
  const tz = u ? userPrefs(u).tz : undefined;
  try {
    if (typeof tz === "string" && tz) {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return tz;
    }
  } catch {
    /* unknown zone */
  }
  return FALLBACK_TZ;
}

/** The wall clock of a moment in a time zone. */
function parts(ts: number, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" })
      .formatToParts(new Date(ts))
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, wd: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) };
}

/** A wall-clock time in a time zone as a moment (summer time included). */
function zoned(y: number, m: number, d: number, h: number, min: number, tz: string) {
  let ts = Date.UTC(y, m - 1, d, h, min);
  for (let i = 0; i < 2; i++) {
    const p = parts(ts, tz);
    ts += Date.UTC(y, m - 1, d, h, min) - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
  }
  return ts;
}

/** When the schedule fires next after `after`. */
export function nextRun(s: Schedule, after: number, tz: string) {
  if (s.kind === "hourly") return Math.floor(after / 60000) * 60000 + s.every * 3600_000;
  const [hh, mm] = s.time.split(":").map(Number);
  const start = parts(after, tz);
  for (let i = 0; i < 400; i++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const wd = (day.getUTCDay() + 6) % 7;
    if (s.kind === "weekly" && !s.days.includes(wd)) continue;
    if (s.kind === "monthly" && d !== s.day) continue;
    const ts = zoned(y, m, d, hh, mm, tz);
    if (ts > after) return ts;
  }
  return after + 864e5;
}

const view = (r: Row) => ({
  id: r.id,
  name: r.name,
  prompt: r.prompt,
  schedule: JSON.parse(r.schedule) as Schedule,
  autoApply: !!r.auto_apply,
  notify: !!r.notify,
  enabled: !!r.enabled,
  nextRun: r.enabled ? r.next_run : null,
  lastRun: r.last_run,
  lastState: chats.isRunning(r.last_chat) ? "running" : r.last_state,
  lastChat: r.last_chat,
});

export function list(userId: string) {
  return all<Row>("SELECT * FROM ai_automations WHERE user_id = ? ORDER BY created_at", userId).map(view);
}

function own(userId: string, id: number) {
  const r = one<Row>("SELECT * FROM ai_automations WHERE id = ? AND user_id = ?", id, userId);
  if (!r) throw new AiError("not_found", 404);
  return r;
}

export const inputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(8000),
  schedule: scheduleSchema,
  autoApply: z.boolean().default(false),
  notify: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type Input = z.infer<typeof inputSchema>;
/** For changes: every field optional and without defaults (a missing field keeps its value). */
export const patchSchema = z.object({
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(8000),
  schedule: scheduleSchema,
  autoApply: z.boolean(),
  notify: z.boolean(),
  enabled: z.boolean(),
}).partial();

export function create(userId: string, b: Input) {
  const next = nextRun(b.schedule, Date.now(), tzOf(userId));
  const r = run(
    "INSERT INTO ai_automations (user_id, name, prompt, schedule, auto_apply, notify, enabled, next_run, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    userId, b.name, b.prompt, JSON.stringify(b.schedule), b.autoApply ? 1 : 0, b.notify ? 1 : 0, b.enabled ? 1 : 0, next, now(),
  );
  return view(own(userId, Number(r.lastInsertRowid)));
}

export function update(userId: string, id: number, b: Partial<Input>) {
  const cur = own(userId, id);
  const schedule = b.schedule ?? (JSON.parse(cur.schedule) as Schedule);
  const enabled = b.enabled ?? !!cur.enabled;
  // A new schedule (or switching on again) counts from now; otherwise the planned time stays.
  const next = b.schedule || (b.enabled && !cur.enabled) || !cur.next_run ? nextRun(schedule, Date.now(), tzOf(userId)) : cur.next_run;
  run(
    "UPDATE ai_automations SET name = ?, prompt = ?, schedule = ?, auto_apply = ?, notify = ?, enabled = ?, next_run = ? WHERE id = ?",
    b.name ?? cur.name, b.prompt ?? cur.prompt, JSON.stringify(schedule), (b.autoApply ?? !!cur.auto_apply) ? 1 : 0, (b.notify ?? !!cur.notify) ? 1 : 0, enabled ? 1 : 0, next, id,
  );
  return view(own(userId, id));
}

export function remove(userId: string, id: number) {
  own(userId, id);
  run("DELETE FROM ai_automations WHERE id = ?", id);
}

/** Starts one run now (from the schedule or "Run now"). Returns the chat id. */
export function start(userId: string, id: number) {
  const a = own(userId, id);
  if (chats.isRunning(a.last_chat)) throw new AiError("ai_busy", 409);
  ready(userId);
  const tz = tzOf(userId);
  const when = new Date().toLocaleString("de-DE", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const chatId = chats.create(userId, null, { title: `${a.name} · ${when}`, automationId: a.id });
  run("UPDATE ai_automations SET last_run = ?, last_state = 'running', last_chat = ? WHERE id = ?", now(), chatId, a.id);
  chats.send(userId, chatId, a.prompt, {
    automation: { id: a.id, name: a.name, apply: !!a.auto_apply },
    onDone: (state, text) => {
      run("UPDATE ai_automations SET last_state = ? WHERE id = ? AND last_chat = ?", state, a.id, chatId);
      if (!a.notify) return;
      const body = state === "idle" ? text.replace(/\s+/g, " ").trim().slice(0, 180) || "Fertig." : state === "error" ? "Claude kam nicht weiter – öffne den Chat für Details." : "Abgebrochen.";
      void push.notify(userId, { title: `Claude: ${a.name}`, body, url: `/claude/${chatId}`, tag: `auto-${a.id}` }, { always: true }).catch(() => undefined);
    },
  });
  return chatId;
}

/** Every minute: start what is due. A run that cannot start (no key, still busy) is noted and planned again. */
async function tick() {
  for (const a of all<Row>("SELECT * FROM ai_automations WHERE enabled = 1 AND next_run IS NOT NULL AND next_run <= ?", Date.now())) {
    // Plan the next run first, so a slow or failing start never fires twice.
    run("UPDATE ai_automations SET next_run = ? WHERE id = ?", nextRun(JSON.parse(a.schedule) as Schedule, Date.now(), tzOf(a.user_id)), a.id);
    try {
      start(a.user_id, a.id);
    } catch (e) {
      const code = e instanceof AiError ? e.code : "ai_failed";
      if (code !== "ai_busy") run("UPDATE ai_automations SET last_run = ?, last_state = ? WHERE id = ?", now(), `error:${code}`, a.id);
    }
  }
}

export function setup() {
  setInterval(() => void tick().catch((e) => console.warn("[photon] automations:", (e as Error).message)), 60_000).unref();
}
