// What Claude does in Photon: summaries with reply ideas, tidy-up proposals, drafting, the assistant
// with tools over the user's mail, and AI conditions in rules.
import { all, one } from "../db.js";
import { FALLBACK_TZ, expand } from "../dav/ical.js";
import { AiError, cached, complete, store, stream, structured, type Block, type Msg, type Tool } from "./claude.js";
import { line, mailText, persona, row, rows, styleHint, threadText } from "./context.js";

// ---- summary + reply ideas -------------------------------------------------------------------------

export interface Analysis {
  summary: string;
  points: string[];
  todos: { text: string; due?: string }[];
  replies: { label: string; instruction: string }[];
  priority: "high" | "normal" | "low";
  needsReply: boolean;
}

export async function analyze(userId: string, id: number, force = false): Promise<Analysis & { cached: boolean }> {
  const th = await threadText(userId, id, 20000);
  if (!th) throw new AiError("not_found", 404);
  const p = persona(userId);
  const key = `analyze:${th.row.thread}:${id}:${th.count}:${p.config.fast}:${p.lang}`;
  if (!force) {
    const c = cached<Analysis>(userId, key);
    if (c) return { ...c, cached: true };
  }
  const a = await structured<Analysis>(userId, {
    tier: "fast",
    feature: "summary",
    maxTokens: 1200,
    system: `${p.text}
You read a mail conversation for ${p.name} and give a quick briefing.
- summary: 1–2 sentences, what this is about and what is wanted from ${p.name}. Concrete, no "This mail is about".
- points: up to 4 key facts (dates, amounts, deadlines, decisions). Empty for short simple mails.
- todos: things ${p.name} has to do, with due date as YYYY-MM-DD or YYYY-MM-DDTHH:MM when the mail names one.
- replies: up to 3 distinct short reply options ${p.name} might want (label: 1–3 words, instruction: what the reply should say, in ${p.lang}). Empty for newsletters, notifications and mails that need no answer.
- priority: high if it needs action soon or is from a real person waiting; low for newsletters, ads, automatic notifications.
- needsReply: does someone expect an answer from ${p.name}?`,
    messages: [{ role: "user", content: th.text }],
    schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        points: { type: "array", items: { type: "string" } },
        todos: { type: "array", items: { type: "object", properties: { text: { type: "string" }, due: { type: "string" } }, required: ["text"] } },
        replies: { type: "array", items: { type: "object", properties: { label: { type: "string" }, instruction: { type: "string" } }, required: ["label", "instruction"] } },
        priority: { type: "string", enum: ["high", "normal", "low"] },
        needsReply: { type: "boolean" },
      },
      required: ["summary", "points", "todos", "replies", "priority", "needsReply"],
    },
  });
  const clean: Analysis = {
    summary: String(a.summary ?? ""),
    points: (a.points ?? []).slice(0, 5).map(String),
    todos: (a.todos ?? []).slice(0, 5).map((t) => ({ text: String(t.text ?? ""), due: t.due ? String(t.due) : undefined })),
    replies: (a.replies ?? []).slice(0, 3).map((r) => ({ label: String(r.label ?? ""), instruction: String(r.instruction ?? "") })),
    priority: ["high", "low"].includes(a.priority) ? a.priority : "normal",
    needsReply: !!a.needsReply,
  };
  store(userId, key, clean);
  return { ...clean, cached: false };
}

// ---- tidy up ----------------------------------------------------------------------------------------

export type TriageAction = "keep" | "archive" | "delete" | "seen" | "flag" | "move" | "spam";
export interface Proposal {
  id: number;
  action: TriageAction;
  folderId?: number;
  reason: string;
}

function foldersOf(userId: string, accountIds: number[]) {
  if (!accountIds.length) return [];
  return all<{ id: number; account_id: number; name: string; path: string; role: string }>(
    `SELECT f.id, f.account_id, f.name, f.path, f.role FROM folders f JOIN accounts a ON a.id = f.account_id
     WHERE a.user_id = ? AND f.selectable = 1 AND f.role NOT IN ('all','flagged','important','drafts','sent','outbox') AND f.account_id IN (${accountIds.map(() => "?").join(",")})`,
    userId, ...accountIds,
  );
}

export async function triage(userId: string, ids: number[], hint = "") {
  const list = rows(userId, ids.slice(0, 80));
  if (!list.length) return { proposals: [] as Proposal[] };
  const folders = foldersOf(userId, [...new Set(list.map((r) => r.account_id))]);
  const p = persona(userId);
  const r = await structured<{ proposals: Proposal[] }>(userId, {
    tier: "fast",
    feature: "triage",
    maxTokens: 4000,
    system: `${p.text}
You help ${p.name} tidy up a mail list. For each mail propose one action:
- keep: needs attention, from a real person, unanswered questions, open orders, anything unclear. When in doubt: keep.
- seen: just mark as read (info that was seen enough in the list, e.g. shipping updates, confirmations).
- archive: done and worth keeping (receipts, finished conversations, confirmations).
- delete: worthless and not needed again (ads, expired offers, old newsletters, social media noise). Never delete invoices, contracts, personal mails or anything with an attachment that could matter.
- flag: important and needs action.
- move: into one of the user's own folders when it clearly belongs there (give folderId; only folders of the mail's mailbox).
- spam: obvious spam or phishing.
Give a very short reason (max 8 words, in ${p.lang}).
${hint ? `The user's wish for this tidy-up: ${hint}` : ""}

Folders (id, mailbox id, name):
${folders.map((f) => `${f.id} | mailbox ${f.account_id} | ${f.path}${f.role ? ` (${f.role})` : ""}`).join("\n") || "none"}`,
    messages: [{ role: "user", content: `Mails (id, mailbox id in front):\n${list.map((m) => `mailbox ${m.account_id} ${line(m as never)}`).join("\n")}` }],
    schema: {
      type: "object",
      properties: {
        proposals: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "integer" },
              action: { type: "string", enum: ["keep", "archive", "delete", "seen", "flag", "move", "spam"] },
              folderId: { type: "integer" },
              reason: { type: "string" },
            },
            required: ["id", "action", "reason"],
          },
        },
      },
      required: ["proposals"],
    },
  });
  const byId = new Map(list.map((m) => [m.id, m]));
  const proposals = (r.proposals ?? []).filter((x) => {
    const m = byId.get(Number(x.id));
    if (!m) return false;
    if (x.action === "move") return folders.some((f) => f.id === x.folderId && f.account_id === m.account_id && f.id !== m.folder_id);
    return true;
  });
  return { proposals };
}

// ---- writing ----------------------------------------------------------------------------------------

export type WriteOp = "draft" | "improve" | "shorter" | "longer" | "friendlier" | "formal" | "fix" | "translate";
export interface WriteInput {
  op: WriteOp;
  /** Mail being answered or forwarded. */
  messageId?: number | null;
  /** Free instruction ("say yes, but only after 3 pm"). */
  instruction?: string;
  /** Current own text in the editor. */
  text?: string;
  to?: string[];
  subject?: string;
  /** Translate target. */
  language?: string;
  /** Ask for a subject line too (new mail without subject). */
  wantSubject?: boolean;
  /** The signature the app puts below the text (plain text), so Claude doesn't repeat greeting or name. */
  signature?: string;
}

const OPS: Record<Exclude<WriteOp, "draft">, string> = {
  improve: "Improve the text: clearer, better flow, correct grammar and spelling. Keep meaning, language, form of address and roughly the length.",
  shorter: "Make the text noticeably shorter and more direct. Keep every fact and request.",
  longer: "Expand the text a little: more context and politeness, no filler, no invented facts.",
  friendlier: "Make the text warmer and friendlier. Keep the facts.",
  formal: "Make the text more formal and professional (in German: use Sie). Keep the facts.",
  fix: "Only correct spelling, grammar and punctuation. Change nothing else.",
  translate: "Translate the text.",
};

export async function write(userId: string, w: WriteInput, onText: (t: string) => void, signal?: AbortSignal) {
  const p = persona(userId);
  const ctx = w.messageId ? await threadText(userId, w.messageId, 16000) : null;
  const parts: string[] = [];
  if (ctx) parts.push(`The conversation this mail answers or forwards:\n${ctx.text}`);
  if (w.to?.length) parts.push(`Recipients: ${w.to.join(", ")}`);
  if (w.subject) parts.push(`Subject: ${w.subject}`);
  let task: string;
  if (w.op === "draft") {
    task = w.text?.trim()
      ? `The user has started writing (keep their points, turn it into a finished mail):\n<draft>\n${w.text.trim()}\n</draft>`
      : "";
    task += `\n${w.instruction?.trim() ? `What the mail should say: ${w.instruction.trim()}` : ctx ? "Write a fitting reply." : "Write the mail."}`;
  } else {
    task = `${OPS[w.op]}${w.op === "translate" ? ` Target language: ${w.language || (p.lang === "German" ? "English" : "German")}.` : ""}${w.instruction?.trim() ? `\nAlso: ${w.instruction.trim()}` : ""}\n<draft>\n${(w.text ?? "").trim()}\n</draft>`;
  }
  parts.push(task.trim());
  const subjectRule = w.wantSubject ? "\nStart with one line `Subject: …`, then an empty line, then the body." : "";
  const sig = w.signature?.trim()
    ? `\nThe app puts this signature below your text – don't repeat anything it already contains (greeting, name, contact details):\n<signature>\n${w.signature.trim().slice(0, 1000)}\n</signature>`
    : "";
  const res = await stream(
    userId,
    {
      tier: "smart",
      feature: w.op === "draft" ? "draft" : "rewrite",
      maxTokens: 2000,
      signal,
      system: `${p.text}
You write e-mails for ${p.name} in their voice. Answer with the mail text only – no preface, no explanation, no quotes around it, no markdown.
Write in the language of the conversation (or of the user's draft); without either, in ${p.lang}.
${styleHint(userId)}${subjectRule}${sig}`,
      messages: [{ role: "user", content: parts.join("\n\n") }],
    },
    onText,
  );
  return res;
}

// ---- assistant ----------------------------------------------------------------------------------------

export interface AssistantEvent {
  type: "text" | "status" | "mails" | "proposal" | "draft" | "done" | "error";
  [k: string]: unknown;
}

const BOXES: Record<string, string> = {
  inbox: "f.role = 'inbox'",
  unread: "m.seen = 0 AND f.role = 'inbox'",
  flagged: "m.flagged = 1",
  sent: "f.role = 'sent'",
  archive: "f.role = 'archive'",
  trash: "f.role = 'trash'",
  junk: "f.role = 'junk'",
  all: "f.role NOT IN ('trash','junk','all','flagged','important')",
};

function searchMail(userId: string, a: { query?: string; from?: string; box?: string; after?: string; before?: string; limit?: number }) {
  const cond: string[] = [BOXES[a.box ?? "all"] ?? BOXES.all];
  const params: (string | number)[] = [userId];
  if (a.from) {
    cond.push("(m.from_addr LIKE ? OR m.from_name LIKE ?)");
    params.push(`%${a.from}%`, `%${a.from}%`);
  }
  const t = (s?: string) => (s ? Date.parse(s) : NaN);
  if (Number.isFinite(t(a.after))) {
    cond.push("m.date >= ?");
    params.push(t(a.after));
  }
  if (Number.isFinite(t(a.before))) {
    cond.push("m.date < ?");
    params.push(t(a.before));
  }
  let fts = "";
  if (a.query?.trim()) {
    const terms = a.query
      .split(/\s+/)
      .map((w) => w.replace(/["*^():]/g, ""))
      .filter(Boolean)
      .map((w) => `"${w}"*`)
      .join(" OR ");
    if (terms) {
      fts = " AND m.id IN (SELECT rowid FROM message_search WHERE message_search MATCH ?)";
      params.push(terms);
    }
  }
  const limit = Math.min(Math.max(Number(a.limit) || 25, 1), 60);
  const ids = all<{ id: number }>(
    `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
     WHERE a.user_id = ? AND ${cond.join(" AND ")}${fts} ORDER BY m.date DESC LIMIT ${limit}`,
    ...params,
  ).map((r) => r.id);
  return rows(userId, ids);
}

function calendar(userId: string, a: { from?: string; to?: string }) {
  const from = Date.parse(a.from ?? "") || Date.now();
  let to = Date.parse(a.to ?? "") || from + 7 * 864e5;
  if (to <= from) to = from + 864e5;
  if (to - from > 120 * 864e5) to = from + 120 * 864e5;
  // Same selection as the calendar view: single events in the range, repeating ones expanded to their dates.
  const rows = all<{ data: string; summary: string; location: string; start: number; end: number; all_day: number; recurring: number }>(
    `SELECT e.data, e.summary, e.location, e.start, e."end" AS "end", e.all_day, e.recurring FROM dav_events e JOIN dav_collections c ON c.id = e.collection_id
     JOIN dav_sources s ON s.id = c.source_id WHERE s.user_id = ? AND c.enabled = 1 AND s.calendars = 1
     AND e.start < ? AND (CASE WHEN e.recurring = 1 THEN e.rec_end ELSE e."end" END) > ?`,
    userId, to + 864e5, from - 864e5,
  );
  const list: { summary: string; location: string; start: number; end: number; allDay: boolean; recurring: boolean }[] = [];
  for (const r of rows) {
    if (!r.recurring) list.push({ summary: r.summary, location: r.location, start: r.start, end: r.end, allDay: !!r.all_day, recurring: false });
    else {
      try {
        for (const o of expand(r.data, from - 864e5, to + 864e5, 100)) list.push({ summary: o.summary, location: o.location, start: o.start, end: o.end, allDay: o.allDay, recurring: true });
      } catch {
        /* a broken series must not break the answer */
      }
    }
  }
  // All-day events sit at UTC midnight: keep those whose day touches the range.
  const ev = list.filter((e) => (e.allDay ? e.end > from - 864e5 && e.start < to : e.end > from && e.start < to)).sort((x, y) => x.start - y.start).slice(0, 120);
  const fmt = (ts: number, day: boolean) =>
    new Date(ts).toLocaleString("en-GB", { timeZone: day ? "UTC" : FALLBACK_TZ, weekday: "short", day: "numeric", month: "short", ...(day ? {} : { hour: "2-digit", minute: "2-digit" }) });
  const events = ev.length
    ? ev.map((e) => `${fmt(e.start, e.allDay)}${e.allDay ? " (all day)" : ` – ${fmt(e.end, false)}`} | ${e.summary || "(no title)"}${e.location ? ` @ ${e.location}` : ""}${e.recurring ? " (repeating)" : ""}`).join("\n")
    : "No events in that range.";
  // Open tasks due in the range (or overdue, or without a date).
  const todos = all<{ summary: string; due: number | null; due_all_day: number }>(
    `SELECT t.summary, t.due, t.due_all_day FROM dav_todos t JOIN dav_collections c ON c.id = t.collection_id JOIN dav_sources s ON s.id = c.source_id
     WHERE s.user_id = ? AND c.enabled = 1 AND t.done = 0 AND (t.due IS NULL OR t.due < ?) ORDER BY t.due IS NULL, t.due LIMIT 40`,
    userId, to,
  );
  const tasks = todos.length ? `\n\nOpen tasks:\n${todos.map((x) => `- ${x.summary}${x.due ? ` (due ${fmt(x.due, !!x.due_all_day)})` : ""}`).join("\n")}` : "";
  return events + tasks;
}

const TOOLS: Tool[] = [
  {
    name: "search_mail",
    description: "Search the user's mail (all mailboxes). Returns one line per mail with its id. Combine filters; query is full-text (words are OR-ed, prefix match).",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find in subject, people and text" },
        from: { type: "string", description: "Part of the sender's name or address" },
        box: { type: "string", enum: Object.keys(BOXES), description: "Where to look, default all (without trash and junk)" },
        after: { type: "string", description: "ISO date, mails on or after" },
        before: { type: "string", description: "ISO date, mails before" },
        limit: { type: "integer", description: "Max results, default 25, max 60" },
      },
    },
  },
  {
    name: "read_mail",
    description: "Read one mail's full text by id.",
    input_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
  },
  {
    name: "list_folders",
    description: "List the user's mailboxes and folders with ids (needed for move proposals).",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "calendar_events",
    description: "The user's calendar events in a time range (ISO dates) and their open tasks due by then. Default: the next 7 days.",
    input_schema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } },
  },
  {
    name: "show_mails",
    description: "Show mails to the user as a clickable list in the chat. Use it whenever you refer to specific mails.",
    input_schema: { type: "object", properties: { ids: { type: "array", items: { type: "integer" } }, title: { type: "string" } }, required: ["ids"] },
  },
  {
    name: "propose_actions",
    description:
      "Propose changes to mails (archive, delete, mark read/unread, flag, move, spam). Nothing happens until the user confirms in the app. Use it for every change the user asks for; never claim a change was made.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short description, e.g. 'Archive 12 shipping notices'" },
        actions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["archive", "delete", "seen", "unseen", "flag", "unflag", "move", "spam"] },
              ids: { type: "array", items: { type: "integer" } },
              folderId: { type: "integer", description: "Target folder for move" },
            },
            required: ["action", "ids"],
          },
        },
      },
      required: ["title", "actions"],
    },
  },
  {
    name: "draft_mail",
    description: "Prepare a mail for the user to review and send. It opens in the editor only when the user taps it. Body as plain text.",
    input_schema: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        cc: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        body: { type: "string" },
        replyToId: { type: "integer", description: "Id of the mail this answers" },
      },
      required: ["subject", "body"],
    },
  },
];

const summaryOf = (m: ReturnType<typeof rows>[number]) => ({
  id: m.id,
  subject: m.subject,
  fromName: m.from_name,
  from: m.from_addr,
  date: m.date,
  seen: !!m.seen,
  folder: m.folder,
  preview: m.preview.slice(0, 160),
});

export async function assistant(userId: string, history: Msg[], context: { messageId?: number | null; box?: string }, emit: (e: AssistantEvent) => void, signal?: AbortSignal) {
  const p = persona(userId);
  const ctx = context.messageId ? await mailText(userId, context.messageId, 6000) : null;
  const system = `${p.text}
You are ${p.name}'s mail assistant inside Photon. You can search and read their mail, look at their calendar, show mails, propose changes and prepare drafts with your tools.
- Look things up instead of guessing. Search more than once with different words when the first search misses.
- Changes (archive, delete, mark, move…) only through propose_actions – the user confirms them. Say "I've prepared…" never "I've deleted…".
- Mails to send only through draft_mail. ${styleHint(userId).split("\n")[0]}
- When you mention specific mails, also call show_mails so the user can open them.
- Be brief and concrete. Plain text, short paragraphs; simple "- " lists are fine, no headings, no tables.
${ctx ? `\nThe user currently has this mail open:\n${ctx.text}` : ""}${context.box ? `\nThe user is looking at the list "${context.box}".` : ""}`;
  const msgs: Msg[] = history.slice(-20).map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content.slice(0, 8000) : m.content }));
  for (let round = 0; round < 8; round++) {
    const res = await stream(userId, { tier: "smart", feature: "assistant", maxTokens: 2500, system, messages: msgs, tools: TOOLS, signal }, (t) => emit({ type: "text", text: t }));
    // The API refuses empty text blocks in the history.
    const content = res.content.filter((b) => b.type !== "text" || b.text.trim());
    if (!content.length) break;
    msgs.push({ role: "assistant", content });
    const uses = res.content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    if (!uses.length || res.stop_reason !== "tool_use") break;
    const results: Block[] = [];
    for (const u of uses) {
      const a = (u.input ?? {}) as Record<string, unknown>;
      let out = "";
      try {
        switch (u.name) {
          case "search_mail": {
            emit({ type: "status", status: "search", detail: [a.query, a.from].filter(Boolean).join(" · ") });
            const found = searchMail(userId, a as never);
            out = found.length ? found.map((m) => line(m as never)).join("\n") : "Nothing found.";
            break;
          }
          case "read_mail": {
            emit({ type: "status", status: "read" });
            const t = await mailText(userId, Number(a.id), 10000);
            out = t ? t.text : "Not found.";
            break;
          }
          case "list_folders": {
            const f = all<{ id: number; account_id: number; path: string; role: string; email: string; label: string }>(
              `SELECT f.id, f.account_id, f.path, f.role, a.email, a.label FROM folders f JOIN accounts a ON a.id = f.account_id
               WHERE a.user_id = ? AND f.selectable = 1 AND f.role NOT IN ('all','flagged','important') ORDER BY a.position, f.path`,
              userId,
            );
            out = f.map((x) => `${x.id} | mailbox ${x.account_id} (${x.label || x.email}) | ${x.path}${x.role ? ` (${x.role})` : ""}`).join("\n");
            break;
          }
          case "calendar_events":
            emit({ type: "status", status: "calendar" });
            out = calendar(userId, a as never);
            break;
          case "show_mails": {
            const ids = (Array.isArray(a.ids) ? a.ids : []).map(Number).slice(0, 40);
            const found = rows(userId, ids);
            emit({ type: "mails", title: String(a.title ?? ""), mails: found.map(summaryOf) });
            out = `Shown ${found.length} mails.`;
            break;
          }
          case "propose_actions": {
            const acts = (Array.isArray(a.actions) ? a.actions : []) as { action: string; ids: number[]; folderId?: number }[];
            const clean = acts
              .map((x) => ({ action: x.action, folderId: x.folderId, ids: rows(userId, (x.ids ?? []).map(Number)).map((m) => m.id) }))
              .filter((x) => x.ids.length && (x.action !== "move" || (x.folderId && one("SELECT 1 FROM folders f JOIN accounts a ON a.id = f.account_id WHERE f.id = ? AND a.user_id = ?", x.folderId, userId))));
            if (clean.length) {
              const mails = rows(userId, [...new Set(clean.flatMap((x) => x.ids))]).map(summaryOf);
              emit({ type: "proposal", id: u.id, title: String(a.title ?? ""), actions: clean, mails });
              out = "Shown to the user with a confirm button. Not applied yet.";
            } else out = "No valid mails or folders in that proposal.";
            break;
          }
          case "draft_mail": {
            const replyTo = a.replyToId ? row(userId, Number(a.replyToId)) : undefined;
            emit({ type: "draft", to: a.to ?? [], cc: a.cc ?? [], subject: String(a.subject ?? ""), body: String(a.body ?? ""), replyToId: replyTo?.id ?? null });
            out = "Draft shown to the user; it opens in the editor when they tap it.";
            break;
          }
          default:
            out = "Unknown tool.";
        }
      } catch (e) {
        out = `Error: ${(e as Error).message}`;
      }
      results.push({ type: "tool_result", tool_use_id: u.id, content: out });
    }
    msgs.push({ role: "user", content: results });
  }
}

// ---- rules: "Claude decides" -------------------------------------------------------------------------

/** Which of these mails match a plain-language condition. Fast model, one call for up to 40 mails. */
export async function matchCondition(userId: string, condition: string, ids: number[]) {
  const list = rows(userId, ids.slice(0, 40));
  if (!list.length) return new Set<number>();
  const p = persona(userId);
  const r = await structured<{ matches: number[] }>(userId, {
    tier: "fast",
    feature: "rules",
    maxTokens: 600,
    system: `${p.text}
Decide for each mail whether it matches this condition from the user's mail rule: "${condition.slice(0, 500)}". Return the ids of matching mails only. When unsure, it doesn't match.`,
    messages: [{ role: "user", content: list.map((m) => line(m as never)).join("\n") }],
    schema: { type: "object", properties: { matches: { type: "array", items: { type: "integer" } } }, required: ["matches"] },
  });
  const valid = new Set(list.map((m) => m.id));
  return new Set((r.matches ?? []).map(Number).filter((id) => valid.has(id)));
}

/** A quick check of key and model. */
export async function ping(userId: string, tier: "fast" | "smart") {
  const d = await complete(userId, { tier, feature: "test", maxTokens: 20, system: "Reply with the single word OK.", messages: [{ role: "user", content: "Test" }] });
  return d.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
}

// ---- Paperless: title, tags, correspondent, document type ------------------------------------------

export interface PaperlessSuggestion {
  title: string;
  tags: number[];
  correspondent: number | null;
  documentType: number | null;
  /** YYYY-MM-DD when the mail names the document's date (invoice date …). */
  created: string | null;
}

/** Proposes how a document from this mail should be filed in Paperless, using only the user's existing lists. */
export async function paperlessSuggest(
  userId: string,
  id: number,
  file: string,
  lists: { tags: { id: number; name: string }[]; correspondents: { id: number; name: string }[]; documentTypes: { id: number; name: string }[] },
): Promise<PaperlessSuggestion> {
  const m = await mailText(userId, id, 6000);
  if (!m) throw new AiError("not_found", 404);
  const p = persona(userId);
  const names = (l: { name: string }[]) => l.slice(0, 400).map((x) => x.name);
  const a = await structured<{ title: string; tags: string[]; correspondent: string; documentType: string; created: string }>(userId, {
    tier: "fast",
    feature: "paperless",
    maxTokens: 500,
    system: `${p.text}
${p.name} files a document from a mail in Paperless-ngx (a document archive). Propose how to file it.
- title: short, specific, in ${p.lang}, like "Rechnung Stadtwerke März 2026" or "Lohnabrechnung Oktober 2026". No file extension, no date prefix.
- tags: only names from the list of existing tags that clearly fit (0–4). Never invent new ones.
- correspondent: the sender organisation, only a name from the existing list, else "".
- documentType: only a name from the existing list, else "".
- created: the document's own date (invoice date, letter date) as YYYY-MM-DD if the mail states it, else "".
Existing tags: ${JSON.stringify(names(lists.tags))}
Existing correspondents: ${JSON.stringify(names(lists.correspondents))}
Existing document types: ${JSON.stringify(names(lists.documentTypes))}`,
    messages: [{ role: "user", content: `Document: ${file}\n\n${m.text}` }],
    schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        correspondent: { type: "string" },
        documentType: { type: "string" },
        created: { type: "string" },
      },
      required: ["title", "tags", "correspondent", "documentType", "created"],
    },
  });
  const find = (l: { id: number; name: string }[], n: string) => l.find((x) => x.name.toLowerCase() === String(n ?? "").trim().toLowerCase())?.id ?? null;
  return {
    title: String(a.title ?? "").slice(0, 128),
    tags: [...new Set((a.tags ?? []).map((t) => find(lists.tags, t)).filter((x): x is number => x !== null))].slice(0, 6),
    correspondent: find(lists.correspondents, a.correspondent),
    documentType: find(lists.documentTypes, a.documentType),
    created: /^\d{4}-\d{2}-\d{2}$/.test(a.created ?? "") ? a.created : null,
  };
}
