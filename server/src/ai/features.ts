// What Claude does in Photon: summaries with reply ideas, tidy-up proposals, drafting, the assistant
// with tools over the user's mail, and AI conditions in rules.
import { all, one } from "../db.js";
import { FALLBACK_TZ, expand } from "../dav/ical.js";
import { AiError, cached, complete, store, stream, structured, type Block, type Msg, type Tool } from "./claude.js";
import { line, mailText, persona, row, rows, styleHint, threadText } from "./context.js";
import * as archive from "../mail/archive.js";
import * as paperless from "../paperless.js";
import * as sync from "../mail/sync.js";
import { currentIds } from "../mail/resolve.js";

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
  type: "text" | "step" | "phase" | "notice" | "ping" | "mails" | "proposal" | "paperless" | "draft" | "translated" | "done" | "error";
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

export function searchMail(userId: string, a: { query?: string; from?: string; box?: string; after?: string; before?: string; limit?: number }) {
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

export function calendar(userId: string, a: { from?: string; to?: string }) {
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

const ACTIONS_ALL = ["archive", "delete", "seen", "unseen", "flag", "unflag", "move", "spam", "create_folder", "delete_folder"] as const;

export const TOOLS: Tool[] = [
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
    name: "mailbox_stats",
    description:
      "Overview of all folders (or one with folderId): ids, mailbox, how many mails are cached in Photon and on the server, unread, date range and the main senders. Start here for any clean-up or reorganisation.",
    input_schema: { type: "object", properties: { folderId: { type: "integer", description: "Only this folder, with more senders" } } },
  },
  {
    name: "load_older",
    description: "Fetch older mails of a folder from the server into Photon (one batch per call), so they can be searched and moved.",
    input_schema: { type: "object", properties: { folderId: { type: "integer" } }, required: ["folderId"] },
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
      "Propose changes: to mails (archive, delete, mark read/unread, flag, move, spam) and to folders (create_folder, delete_folder). Nothing happens until the user confirms in the app. Use it for every change the user asks for; never claim a change was made. Select mails by ids and/or a match selector (resolved by Photon, up to 2000 mails per action).",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short description, e.g. 'Move 120 invoices to Rechnungen'" },
        actions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: [...ACTIONS_ALL] },
              ids: { type: "array", items: { type: "integer" } },
              match: {
                type: "object",
                description: "Selector instead of (or in addition to) ids",
                properties: {
                  folderId: { type: "integer", description: "Only mails in this folder" },
                  from: { type: "string", description: "Part of sender name or address" },
                  subject: { type: "string", description: "Part of the subject" },
                  after: { type: "string", description: "ISO date" },
                  before: { type: "string", description: "ISO date" },
                  unread: { type: "boolean" },
                  read: { type: "boolean" },
                },
              },
              folderId: { type: "integer", description: "move: target folder; delete_folder: the folder" },
              newFolder: { type: "string", description: "move: name of a new top-level folder to create and move into (with accountId)" },
              accountId: { type: "integer", description: "create_folder / newFolder: the mailbox" },
              name: { type: "string", description: "create_folder: folder name (top level)" },
            },
            required: ["action"],
          },
        },
      },
      required: ["title", "actions"],
    },
  },
  {
    name: "find_pdfs",
    description:
      "Mails with PDF attachments from the last N days that were not sent to Paperless yet (the user's document archive), plus the user's existing Paperless tags, correspondents and document types. Use it when the user wants documents filed in Paperless.",
    input_schema: {
      type: "object",
      properties: {
        days: { type: "integer", description: "How many days back, as the user said (\"last 5 days\" → 5). Default 30, max 730." },
        query: { type: "string", description: "Optional words to narrow down (full-text)" },
        from: { type: "string", description: "Optional part of the sender" },
      },
    },
  },
  {
    name: "propose_paperless",
    description:
      "Propose documents to file in Paperless: one item per PDF (mail id + attachment part, or part \"pdf\" for the mail itself rendered as PDF). Title, correspondent, document type and tags only from the user's existing lists (by name). Nothing is sent until the user confirms in the app.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short description, e.g. '7 invoices and 2 payslips'" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              mailId: { type: "integer" },
              part: { type: "string" },
              title: { type: "string", description: "Document title, short and specific, no file extension" },
              correspondent: { type: "string" },
              documentType: { type: "string" },
              tags: { type: "array", items: { type: "string" } },
              created: { type: "string", description: "Document date YYYY-MM-DD if known" },
            },
            required: ["mailId", "part", "title"],
          },
        },
      },
      required: ["title", "items"],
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

export interface AssistantContext {
  messageId?: number | null;
  box?: string;
  automation?: { id: number; name: string; apply: boolean };
}

export type CleanAction = ReturnType<typeof cleanProposal>["actions"][number];

/**
 * Carries out a checked proposal on the server – only for automations the user allowed to act by themselves.
 * Folders are deleted only when they are empty by then; everything else as the app would do it.
 */
export async function executeProposal(userId: string, actions: CleanAction[]) {
  const done: string[] = [];
  const failed: string[] = [];
  const created = new Map<string, number>();
  for (const a of actions) {
    try {
      if (a.action === "create_folder") {
        const id =
          (await sync.createFolder(userId, a.accountId!, a.name!, null)) ??
          one<{ id: number }>("SELECT id FROM folders WHERE account_id = ? AND path = ?", a.accountId!, a.name!)?.id;
        if (id) created.set(`${a.accountId}:${a.name}`, id);
        done.push(`created folder ${a.name}`);
        continue;
      }
      if (a.action === "delete_folder") {
        const n = one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE folder_id = ?", a.folderId!)?.n ?? 0;
        const total = one<{ total: number }>("SELECT total FROM folders WHERE id = ?", a.folderId!)?.total ?? 0;
        if (n || total) {
          failed.push(`kept folder ${a.folder} (not empty)`);
          continue;
        }
        await sync.deleteFolder(userId, a.folderId!);
        done.push(`deleted folder ${a.folder}`);
        continue;
      }
      const target = a.folderId ?? (a.newFolder ? created.get(`${a.accountId}:${a.newFolder}`) : undefined);
      // An earlier step may have moved some of these mails (new ids): find them again.
      const cur = currentIds(userId, a.ids, a.mids);
      if (cur.missing) failed.push(`${a.action}: ${cur.missing} mails were gone already`);
      for (let i = 0; i < cur.ids.length; i += 500) {
        const ids = cur.ids.slice(i, i + 500);
        if (a.action === "seen" || a.action === "unseen") await sync.setFlag(userId, ids, "seen", a.action === "seen");
        else if (a.action === "flag" || a.action === "unflag") await sync.setFlag(userId, ids, "flagged", a.action === "flag");
        else if (a.action === "archive") await sync.move(userId, ids, "archive");
        else if (a.action === "spam") await sync.move(userId, ids, "junk");
        else if (a.action === "delete") await sync.remove(userId, ids);
        else if (a.action === "move") {
          if (!target) throw new Error("target folder missing");
          await sync.move(userId, ids, target);
        }
      }
      done.push(`${a.action} ${cur.ids.length} mails${a.folder ? ` → ${a.folder}` : ""}`);
    } catch (e) {
      failed.push(`${a.action}${a.folder ? ` ${a.folder}` : ""}: ${(e as Error).message}`);
    }
  }
  return { done, failed };
}

/** Which mails a selector in propose_actions means (cached mails only, at most 2000). */
function matchIds(userId: string, m: Record<string, unknown>) {
  const cond: string[] = ["a.user_id = ?"];
  const params: (string | number)[] = [userId];
  const fid = Number(m.folderId);
  if (fid) {
    cond.push("m.folder_id = ?");
    params.push(fid);
  } else cond.push(BOXES.all);
  if (m.from) {
    cond.push("(m.from_addr LIKE ? OR m.from_name LIKE ?)");
    params.push(`%${String(m.from)}%`, `%${String(m.from)}%`);
  }
  if (m.subject) {
    cond.push("m.subject LIKE ?");
    params.push(`%${String(m.subject)}%`);
  }
  const t = (s: unknown) => (s ? Date.parse(String(s)) : NaN);
  if (Number.isFinite(t(m.after))) {
    cond.push("m.date >= ?");
    params.push(t(m.after));
  }
  if (Number.isFinite(t(m.before))) {
    cond.push("m.date < ?");
    params.push(t(m.before));
  }
  if (m.unread === true) cond.push("m.seen = 0");
  if (m.read === true) cond.push("m.seen = 1");
  if (!fid && !m.from && !m.subject && !Number.isFinite(t(m.after)) && !Number.isFinite(t(m.before))) return [];
  return all<{ id: number }>(
    `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id WHERE ${cond.join(" AND ")} ORDER BY m.date DESC LIMIT 2000`,
    ...params,
  ).map((r) => r.id);
}

/** Folders with how many mails they hold (on the server and cached in Photon) and who writes most. */
export function mailboxStats(userId: string, a: { folderId?: number }) {
  const folders = all<{ id: number; path: string; role: string; total: number; complete: number; account_id: number; email: string; label: string; n: number; unread: number; oldest: number | null; newest: number | null }>(
    `SELECT f.id, f.path, f.role, f.total, f.complete, f.account_id, a.email, a.label, COUNT(m.id) AS n, COALESCE(SUM(m.seen = 0), 0) AS unread, MIN(m.date) AS oldest, MAX(m.date) AS newest
     FROM folders f JOIN accounts a ON a.id = f.account_id LEFT JOIN messages m ON m.folder_id = f.id
     WHERE a.user_id = ? AND f.selectable = 1 AND f.role NOT IN ('all','flagged','important') ${a.folderId ? "AND f.id = ?" : ""}
     GROUP BY f.id ORDER BY a.position, f.path`,
    ...([userId, ...(a.folderId ? [Number(a.folderId)] : [])] as (string | number)[]),
  );
  const per = a.folderId ? 40 : 6;
  const senders = all<{ folder_id: number; from_addr: string; from_name: string; c: number }>(
    `SELECT m.folder_id, m.from_addr, MAX(m.from_name) AS from_name, COUNT(*) AS c FROM messages m JOIN accounts a ON a.id = m.account_id
     WHERE a.user_id = ? ${a.folderId ? "AND m.folder_id = ?" : ""} GROUP BY m.folder_id, m.from_addr HAVING c >= 2 ORDER BY c DESC LIMIT 4000`,
    ...([userId, ...(a.folderId ? [Number(a.folderId)] : [])] as (string | number)[]),
  );
  const top = new Map<number, string[]>();
  for (const s of senders) {
    const l = top.get(s.folder_id) ?? [];
    if (l.length < per) l.push(`${s.from_name ? `${s.from_name} <${s.from_addr}>` : s.from_addr} ×${s.c}`);
    top.set(s.folder_id, l);
  }
  const day = (ts: number | null) => (ts ? new Date(ts).toISOString().slice(0, 10) : "–");
  const text = folders
    .map(
      (f) =>
        `${f.id} | mailbox ${f.account_id} (${f.label || f.email}) | ${f.path}${f.role ? ` (${f.role})` : ""} | ${f.n} cached${f.total > f.n ? ` of ${f.total} on the server` : ""}, ${f.unread} unread, ${day(f.oldest)} – ${day(f.newest)}` +
        (top.get(f.id)?.length ? `\n   top senders: ${top.get(f.id)!.join("; ")}` : ""),
    )
    .join("\n");
  return { text: text || "No folders.", count: folders.length };
}

const ACTIONS = ["archive", "delete", "seen", "unseen", "flag", "unflag", "move", "spam"];

/** Checks a propose_actions call and turns selectors into mail ids. */
export function cleanProposal(userId: string, acts: Record<string, unknown>[]) {
  const out: { action: string; ids: number[]; mids?: string[]; folderId?: number; folder?: string; newFolder?: string; accountId?: number; name?: string; count?: number }[] = [];
  const own = (id: number) =>
    one<{ id: number; path: string; role: string; account_id: number }>("SELECT f.id, f.path, f.role, f.account_id FROM folders f JOIN accounts a ON a.id = f.account_id WHERE f.id = ? AND a.user_id = ?", id, userId);
  const ownAccount = (id: number) => one<{ id: number }>("SELECT id FROM accounts WHERE id = ? AND user_id = ?", id, userId);
  const problems: string[] = [];
  for (const x of acts.slice(0, 60)) {
    const action = String(x.action ?? "");
    if (action === "create_folder") {
      const name = String(x.name ?? "").replace(/[/\\*%]/g, "").trim().slice(0, 80);
      if (name && ownAccount(Number(x.accountId))) out.push({ action, ids: [], accountId: Number(x.accountId), name });
      else problems.push(`create_folder needs a name and a valid accountId`);
      continue;
    }
    if (action === "delete_folder") {
      const f = own(Number(x.folderId));
      if (f && !f.role) {
        const n = one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE folder_id = ?", f.id)?.n ?? 0;
        out.push({ action, ids: [], folderId: f.id, folder: f.path, count: n });
      } else problems.push(`delete_folder ${x.folderId}: not a deletable folder`);
      continue;
    }
    if (!ACTIONS.includes(action)) {
      problems.push(`unknown action ${action}`);
      continue;
    }
    const ids = new Set(rows(userId, (Array.isArray(x.ids) ? x.ids : []).map(Number).slice(0, 2000)).map((m) => m.id));
    if (x.match && typeof x.match === "object") for (const id of matchIds(userId, x.match as Record<string, unknown>)) ids.add(id);
    if (!ids.size) {
      problems.push(`${action}: no mails matched`);
      continue;
    }
    const list = [...ids].slice(0, 2000);
    // Message-IDs go with the ids: an earlier proposal may move these mails (new ids) before this one is applied.
    const midOf = new Map(all<{ id: number; msgid: string }>(`SELECT id, msgid FROM messages WHERE id IN (${list.map(() => "?").join(",")})`, ...list).map((r) => [r.id, r.msgid]));
    const mids = list.map((id) => midOf.get(id) ?? "");
    if (action === "move") {
      if (x.newFolder) {
        const name = String(x.newFolder).replace(/[/\\*%]/g, "").trim().slice(0, 80);
        const acc = Number(x.accountId);
        if (!name || !ownAccount(acc)) {
          problems.push("move with newFolder needs accountId");
          continue;
        }
        if (!out.some((o) => o.action === "create_folder" && o.accountId === acc && o.name === name)) {
          const exists = one<{ id: number; path: string }>("SELECT id, path FROM folders WHERE account_id = ? AND path = ?", acc, name);
          if (exists) {
            out.push({ action, ids: list, mids, folderId: exists.id, folder: exists.path });
            continue;
          }
          out.push({ action: "create_folder", ids: [], accountId: acc, name });
        }
        out.push({ action, ids: list, mids, newFolder: name, accountId: acc, folder: name });
        continue;
      }
      const f = own(Number(x.folderId));
      if (!f) {
        problems.push(`move: folder ${x.folderId} not found`);
        continue;
      }
      out.push({ action, ids: list, mids, folderId: f.id, folder: f.path });
      continue;
    }
    out.push({ action, ids: list, mids });
  }
  // Order in which the app applies it: new folders, mail changes, then folder deletions.
  const rank = (a: string) => (a === "create_folder" ? 0 : a === "delete_folder" ? 2 : 1);
  out.sort((a, b) => rank(a.action) - rank(b.action));
  return { actions: out, problems };
}

/** Mails with PDFs not sent to Paperless yet, as text for Claude (with the user's Paperless lists). */
export async function findPdfs(userId: string, a: Record<string, unknown>) {
  if (!paperless.settings(userId).configured) {
    return { text: "Paperless is not connected. Tell the user to connect it in Settings → Files & Paperless first.", count: 0 };
  }
  const found = archive.candidates(userId, { days: Number(a.days) || 30, query: a.query ? String(a.query) : undefined, from: a.from ? String(a.from) : undefined });
  const lists = await paperless.lists(userId);
  const names = (l: { name: string }[]) => JSON.stringify(l.slice(0, 300).map((x) => x.name));
  const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const text = `Paperless lists – tags: ${names(lists.tags)}; correspondents: ${names(lists.correspondents)}; document types: ${names(lists.documentTypes)}

${found.mails.length} mails from the last ${found.days} days with PDFs not in Paperless yet${found.alreadySent ? ` (${found.alreadySent} PDFs left out: already sent before)` : ""}:
${found.mails
  .map((m) => `<mail id="${m.id}">${new Date(m.date).toISOString().slice(0, 10)} | ${m.fromName ? `${m.fromName} <${m.from}>` : m.from} | ${m.subject}\n${m.preview.replace(/\s+/g, " ").slice(0, 160)}\n${m.pdfs.map((p) => `  part ${p.part}: ${p.name} (${kb(p.size)})`).join("\n")}</mail>`)
  .join("\n") || "None."}`;
  return { text, count: found.mails.length };
}

/** Checks Claude's Paperless items: own mails, real PDF parts, not sent yet; names matched to the user's lists. */
export async function paperlessItems(userId: string, rawItems: unknown) {
  const s = paperless.settings(userId);
  if (!s.configured) {
    return null;
  }
  const lists = await paperless.lists(userId);
  const find = (l: { id: number; name: string }[], n: unknown) => l.find((x) => x.name.toLowerCase() === String(n ?? "").trim().toLowerCase()) ?? null;
  const raw = (Array.isArray(rawItems) ? rawItems : []).slice(0, 120) as Record<string, unknown>[];
  const done = archive.sentKeys(userId, raw.map((x) => Number(x.mailId)));
  const items = [];
  for (const x of raw) {
    const m = row(userId, Number(x.mailId));
    if (!m) continue;
    const part = String(x.part ?? "");
    if (done.has(`${m.id}:${part}`)) continue;
    const st = one<{ structure: string }>("SELECT structure FROM messages WHERE id = ?", m.id);
    const att = part === archive.MAIL_PDF ? null : archive.pdfParts(st?.structure ?? "").find((p) => p.part === part);
    if (part !== archive.MAIL_PDF && !att) continue;
    const corr = find(lists.correspondents, x.correspondent) ?? lists.correspondents.find((c) => c.id === s.config.correspondent) ?? null;
    const type = find(lists.documentTypes, x.documentType) ?? lists.documentTypes.find((c) => c.id === s.config.documentType) ?? null;
    const tagIds = [...new Set([...s.config.tags, ...(Array.isArray(x.tags) ? x.tags : []).map((t) => find(lists.tags, t)?.id).filter((t): t is number => !!t)])];
    const created = /^\d{4}-\d{2}-\d{2}$/.test(String(x.created ?? "")) ? String(x.created) : s.config.mailDate ? archive.mailDate(userId, m.id) ?? null : null;
    items.push({
      mailId: m.id,
      part,
      file: att ? att.name : `${archive.fileName(m.subject)}.pdf`,
      subject: m.subject,
      fromName: m.from_name,
      from: m.from_addr,
      date: m.date,
      title: String(x.title ?? "").slice(0, 128),
      correspondent: corr ? { id: corr.id, name: corr.name } : null,
      documentType: type ? { id: type.id, name: type.name } : null,
      tags: tagIds.map((id) => ({ id, name: lists.tags.find((t) => t.id === id)?.name ?? String(id) })),
      created,
    });
  }
  return { items };
}

/** Step names for the progress list (the app labels them). */
const STEP: Record<string, string> = {
  search_mail: "search",
  read_mail: "read",
  list_folders: "folders",
  mailbox_stats: "stats",
  load_older: "older",
  calendar_events: "calendar",
  show_mails: "show",
  propose_actions: "propose",
  find_pdfs: "pdfs",
  propose_paperless: "paperless",
  draft_mail: "draft",
};

/**
 * One assistant turn: Claude works with its tools until it is done. `msgs` is the whole conversation in API form,
 * ending with the user's new message; it is extended in place (tool calls and results stay for later turns).
 */
export async function assistant(userId: string, msgs: Msg[], context: AssistantContext, emit: (e: AssistantEvent) => void, signal?: AbortSignal) {
  const p = persona(userId);
  const ctx = context.messageId ? await mailText(userId, context.messageId, 6000) : null;
  const today = new Date().toLocaleDateString("en-GB", { timeZone: FALLBACK_TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const system = `${p.text}
You are ${p.name}'s mail assistant inside Photon. You can search and read their mail, look at folders and their calendar, show mails, propose changes and prepare drafts with your tools. Today is ${today}.
- Act, don't announce: when you say you will look at something, call the tool in the same reply. Never end a reply with a promise to do something next – either do it now or say what you need from the user.
- Look things up instead of guessing. Search more than once with different words when the first search misses.
- Changes (archive, delete, mark, move, new folders, deleting folders) only through propose_actions – the user confirms them. Say "I've prepared…" never "I've deleted…".
- Big clean-ups (whole mailbox, new folder structure): start with mailbox_stats to see the folders, their size and main senders. Plan a simple structure, tell the user the plan in a few lines, then propose it in a few grouped proposals (one per target folder or topic is good). Use "match" selectors (folder, sender, subject, dates) instead of long id lists. New folders: create_folder actions, or move with newFolder + accountId (the folder is created first). Delete a folder only in the same proposal that moves all its mails out, or when it is empty. Only cached mails can be moved; when a folder has more on the server, use load_older first if it matters.
- Mails to send only through draft_mail. ${styleHint(userId).split("\n")[0]}
- When you mention specific mails, also call show_mails so the user can open them.
- Filing documents in Paperless ("check the mails of the last N days for PDFs and file them"): call find_pdfs with exactly the number of days the user names (30 if none), then judge each PDF. Worth archiving: invoices, receipts, contracts, payslips, tax and insurance papers, bank statements, official letters, warranties, tickets/bookings worth keeping. Not worth it: ads, newsletters, flyers, generic terms and conditions (AGB), privacy notices, logos, empty forms – unless the user asks. Read a mail (read_mail) when its subject doesn't tell. Then call propose_paperless once with all chosen PDFs (title, and correspondent/type/tags only from the existing lists). Mention briefly what you left out and why. Never say a document was filed – the user confirms.
- End with a short summary of what you found or prepared. Be brief and concrete. Plain text, short paragraphs; simple "- " lists are fine, no headings, no tables.
${ctx ? `\nThe user currently has this mail open:\n${ctx.text}` : ""}${context.box ? `\nThe user is looking at the list "${context.box}".` : ""}${
    context.automation
      ? `\n\nThis turn was started by the automation "${context.automation.name}" on its schedule – the user is not watching and cannot answer questions. Do the whole task now, without asking back. ${
          context.automation.apply
            ? "The user allowed this automation to act: propose_actions and propose_paperless are carried out immediately. Be careful – change only what clearly fits the task, leave a mail alone when unsure, and never delete what might matter (invoices, contracts, personal mail). Folders are only deleted when empty."
            : "Your proposals wait until the user confirms them later in this chat."
        } End with a short report: what you found, what you ${context.automation.apply ? "did" : "prepared"}, and anything the user should look at.`
      : ""
  }`;

  const MAX_ROUNDS = 40;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    signal?.throwIfAborted();
    emit({ type: "phase", round: round + 1 });
    let res: Awaited<ReturnType<typeof stream>> | null = null;
    // Busy or unreachable API: try again (twice) as long as nothing of this answer was shown yet.
    for (let attempt = 0; ; attempt++) {
      let wrote = false;
      try {
        res = await stream(userId, { tier: "smart", feature: "assistant", maxTokens: 8000, system, messages: msgs, tools: TOOLS, signal }, (t) => {
          wrote = true;
          emit({ type: "text", text: t });
        });
        break;
      } catch (e) {
        const code = e instanceof AiError ? e.code : "";
        if (signal?.aborted || wrote || attempt >= 2 || !["ai_overloaded", "ai_rate", "ai_unreachable"].includes(code)) throw e;
        emit({ type: "step", id: `retry-${round}-${attempt}`, step: "retry", state: "ok", detail: code });
        await new Promise((r) => setTimeout(r, (attempt + 1) * 4000));
      }
    }
    // The API refuses empty text blocks in the history.
    let content = res.content.filter((b) => b.type !== "text" || b.text.trim());
    if (res.stop_reason === "max_tokens") {
      // Cut off in the middle (usually a huge proposal): keep the text, drop the unfinished call, and let Claude go on smaller.
      content = content.filter((b) => b.type !== "tool_use");
      msgs.push({ role: "assistant", content: content.length ? content : [{ type: "text", text: "(cut off)" }] });
      msgs.push({ role: "user", content: "Your last reply was cut off because it got too long. Continue where you stopped. Keep tool calls small: split big proposals into several propose_actions calls and use match selectors instead of long id lists." });
      emit({ type: "step", id: `cut-${round}`, step: "cut", state: "ok" });
      continue;
    }
    if (!content.length) {
      emit({ type: "notice", code: "empty" });
      break;
    }
    msgs.push({ role: "assistant", content });
    if (res.stop_reason === "refusal") {
      emit({ type: "notice", code: "refusal" });
      break;
    }
    const uses = content.filter((b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use");
    if (!uses.length || res.stop_reason !== "tool_use") break;
    const results: Block[] = [];
    for (const u of uses) {
      signal?.throwIfAborted();
      const a = (u.input ?? {}) as Record<string, unknown>;
      const step = STEP[u.name] ?? "tool";
      const started = Date.now();
      let detail = "";
      let result: string | number = "";
      let ok = true;
      if (u.name === "search_mail") detail = [a.query, a.from].filter(Boolean).join(" · ");
      else if (u.name === "read_mail") detail = row(userId, Number(a.id))?.subject ?? "";
      else if (u.name === "find_pdfs") detail = String(Number(a.days) || 30);
      else if (u.name === "propose_actions" || u.name === "propose_paperless" || u.name === "show_mails") detail = String(a.title ?? "");
      else if (u.name === "draft_mail") detail = String(a.subject ?? "");
      emit({ type: "step", id: u.id, step, state: "run", detail });
      let out = "";
      try {
        switch (u.name) {
          case "search_mail": {
            const found = searchMail(userId, a as never);
            out = found.length ? found.map((m) => line(m as never)).join("\n") : "Nothing found.";
            result = found.length;
            break;
          }
          case "read_mail": {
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
            result = f.length;
            break;
          }
          case "mailbox_stats": {
            const s = mailboxStats(userId, a as never);
            out = s.text;
            result = s.count;
            break;
          }
          case "load_older": {
            const f = one<{ id: number; path: string }>("SELECT f.id, f.path FROM folders f JOIN accounts a ON a.id = f.account_id WHERE f.id = ? AND a.user_id = ?", Number(a.folderId), userId);
            if (!f) {
              out = "Folder not found.";
              break;
            }
            detail = f.path;
            const before = one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE folder_id = ?", f.id)?.n ?? 0;
            await sync.loadOlder(f.id);
            const after = one<{ n: number; total: number }>("SELECT (SELECT COUNT(*) FROM messages WHERE folder_id = ?) AS n, total FROM folders WHERE id = ?", f.id, f.id);
            out = `Loaded ${(after?.n ?? 0) - before} older mails; ${after?.n ?? 0} of ${after?.total ?? 0} are cached now.`;
            result = (after?.n ?? 0) - before;
            break;
          }
          case "calendar_events":
            out = calendar(userId, a as never);
            break;
          case "show_mails": {
            const ids = (Array.isArray(a.ids) ? a.ids : []).map(Number).slice(0, 40);
            const found = rows(userId, ids);
            emit({ type: "mails", title: String(a.title ?? ""), mails: found.map(summaryOf) });
            out = `Shown ${found.length} mails.`;
            result = found.length;
            break;
          }
          case "propose_actions": {
            const { actions, problems } = cleanProposal(userId, (Array.isArray(a.actions) ? a.actions : []) as Record<string, unknown>[]);
            if (actions.some((x) => x.ids.length || x.action === "create_folder" || x.action === "delete_folder")) {
              const all = [...new Set(actions.flatMap((x) => x.ids))];
              const mails = rows(userId, all.slice(0, 60)).map(summaryOf);
              result = all.length;
              if (context.automation?.apply) {
                const r = await executeProposal(userId, actions);
                emit({ type: "proposal", id: u.id, title: String(a.title ?? ""), actions, total: all.length, mails, state: "applied", auto: true, failed: r.failed });
                out = `Carried out: ${r.done.join("; ") || "nothing"}.${r.failed.length ? ` Not done: ${r.failed.join("; ")}.` : ""}${problems.length ? ` Skipped: ${problems.join("; ")}` : ""}`;
                ok = !r.failed.length || !!r.done.length;
                break;
              }
              emit({ type: "proposal", id: u.id, title: String(a.title ?? ""), actions, total: all.length, mails });
              out = `Shown to the user with a confirm button (${all.length} mails). Not applied yet.${problems.length ? ` Skipped: ${problems.join("; ")}` : ""}`;
            } else {
              out = `Nothing valid in that proposal. ${problems.join("; ")}`;
              ok = false;
            }
            break;
          }
          case "find_pdfs": {
            const r = await findPdfs(userId, a);
            out = r.text;
            result = r.count;
            break;
          }
          case "propose_paperless": {
            const built = await paperlessItems(userId, a.items);
            if (!built) {
              out = "Paperless is not connected.";
              break;
            }
            const { items } = built;
            result = items.length;
            if (items.length && context.automation?.apply) {
              // Unattended: hand the documents to Paperless right away (it files them in the background).
              const results: Record<number, "pending" | "failed"> = {};
              for (const [i, x] of items.entries()) {
                try {
                  await archive.send(
                    userId, x.mailId, x.part,
                    { title: x.title || undefined, created: x.created ?? undefined, tags: x.tags.map((g) => g.id), correspondent: x.correspondent?.id ?? null, documentType: x.documentType?.id ?? null },
                    "assistant",
                  );
                  results[i] = "pending";
                } catch {
                  results[i] = "failed";
                }
              }
              const bad = Object.values(results).filter((v) => v === "failed").length;
              emit({ type: "paperless", id: u.id, title: String(a.title ?? ""), items, state: "applied", results, auto: true });
              out = `Sent ${items.length - bad} documents to Paperless${bad ? `, ${bad} failed` : ""}.`;
            } else if (items.length) {
              emit({ type: "paperless", id: u.id, title: String(a.title ?? ""), items });
              out = `Shown ${items.length} documents to the user with a confirm button. Not sent yet.`;
            } else out = "No valid PDFs in that proposal (wrong ids/parts, or already sent).";
            break;
          }
          case "draft_mail": {
            const replyTo = a.replyToId ? row(userId, Number(a.replyToId)) : undefined;
            emit({ type: "draft", id: u.id, to: a.to ?? [], cc: a.cc ?? [], subject: String(a.subject ?? ""), body: String(a.body ?? ""), replyToId: replyTo?.id ?? null });
            out = "Draft shown to the user; it opens in the editor when they tap it.";
            break;
          }
          default:
            out = "Unknown tool.";
            ok = false;
        }
      } catch (e) {
        if (signal?.aborted) throw e;
        out = `Error: ${(e as Error).message}`;
        ok = false;
      }
      emit({ type: "step", id: u.id, step, state: ok ? "ok" : "fail", detail, result, ms: Date.now() - started });
      results.push({ type: "tool_result", tool_use_id: u.id, content: out });
    }
    msgs.push({ role: "user", content: results });
    if (round === MAX_ROUNDS - 1) {
      msgs.push({ role: "assistant", content: "(Stopped after many steps – ask me to continue.)" });
      emit({ type: "notice", code: "rounds" });
    }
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
