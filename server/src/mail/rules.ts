// Mail rules: conditions on new inbox mails (sender, recipient, subject, text, newsletter) and actions
// (move, archive, mark read, flag, delete). They run on the server, so they work while no app is open.
import { all, one, run } from "../db.js";
import * as sync from "./sync.js";
import { settings as aiSettings } from "../ai/claude.js";
import { matchCondition, paperlessSuggest } from "../ai/features.js";
import * as archive from "./archive.js";
import * as paperless from "../paperless.js";

export type Field = "from" | "to" | "subject" | "text" | "any";
export type Op = "contains" | "is" | "endsWith" | "startsWith" | "notContains";
export interface Condition {
  /** "ai": Claude decides whether the plain-language condition in value fits the mail. */
  field: Field | "list" | "ai";
  op: Op;
  value: string;
}
export interface Actions {
  move?: number | null;
  archive?: boolean;
  read?: boolean;
  flag?: boolean;
  delete?: boolean;
  /** PDF attachments go to Paperless-ngx (with the user's defaults; Claude fills in title/tags/… when it is set up). */
  paperless?: boolean;
  /** Keep quiet: no push for matching mails even if they stay in the inbox. */
  silent?: boolean;
  /** Further rules are skipped for a mail this one matched. */
  stop?: boolean;
}
export interface RuleRow {
  id: number;
  user_id: string;
  account_id: number | null;
  name: string;
  enabled: number;
  match: "all" | "any";
  conditions: string;
  actions: string;
  position: number;
  hits: number;
  created_at: number;
}

interface Facts {
  id: number;
  from: string;
  to: string;
  subject: string;
  text: string;
  list: boolean;
}

/** Verdicts of Claude for "ai" conditions, keyed by condition text, decided before the rules run. */
type AiVerdicts = Map<string, Set<number>>;

function test(c: Condition, f: Facts, ai?: AiVerdicts) {
  if (c.field === "list") return f.list;
  if (c.field === "ai") return !!ai?.get(c.value.trim())?.has(f.id);
  const v = c.value.trim().toLowerCase();
  if (!v) return false;
  const hay = (c.field === "any" ? [f.from, f.to, f.subject, f.text] : [f[c.field]]).map((x) => x.toLowerCase());
  const one = (h: string) => {
    switch (c.op) {
      case "is":
        // Address fields hold "name <addr>" pieces; "is" matches one address or name exactly.
        return h.split(/[,\n]/).some((p) => p.trim() === v || p.includes(`<${v}>`));
      case "endsWith":
        return h.split(/[,\n]/).some((p) => p.replace(/>$/, "").trim().endsWith(v));
      case "startsWith":
        return h.startsWith(v);
      case "notContains":
        return !h.includes(v);
      default:
        return h.includes(v);
    }
  };
  return c.op === "notContains" ? hay.every(one) : hay.some(one);
}

export function matches(rule: Pick<RuleRow, "match" | "conditions">, f: Facts, ai?: AiVerdicts) {
  const conds = JSON.parse(rule.conditions) as Condition[];
  if (!conds.length) return false;
  return rule.match === "any" ? conds.some((c) => test(c, f, ai)) : conds.every((c) => test(c, f, ai));
}

const hasAi = (r: Pick<RuleRow, "conditions">) => (JSON.parse(r.conditions) as Condition[]).some((c) => c.field === "ai" && c.value.trim());

/**
 * Asks Claude once per distinct "ai" condition. Without a key (or with Claude switched off) nothing matches.
 * Only mails the cheaper conditions of an "all" rule let through are sent.
 */
async function aiVerdicts(userId: string, rules: RuleRow[], all: Facts[]): Promise<AiVerdicts> {
  const out: AiVerdicts = new Map();
  const s = aiSettings(userId);
  if (!s.key || !s.config.enabled) return out;
  for (const r of rules) {
    if (!hasAi(r)) continue;
    const conds = JSON.parse(r.conditions) as Condition[];
    const plain = conds.filter((c) => c.field !== "ai");
    const candidates = r.match === "all" && plain.length ? all.filter((f) => plain.every((c) => test(c, f))) : all;
    for (const c of conds.filter((x) => x.field === "ai" && x.value.trim())) {
      const key = c.value.trim();
      const todo = candidates.filter((f) => !out.get(key)?.has(f.id)).map((f) => f.id);
      for (let i = 0; i < todo.length; i += 40) {
        try {
          const hit = await matchCondition(userId, key, todo.slice(i, i + 40));
          const set = out.get(key) ?? new Set<number>();
          hit.forEach((id) => set.add(id));
          out.set(key, set);
        } catch (e) {
          console.warn(`[photon] ai rule ${r.id}: ${(e as Error).message}`);
          break;
        }
      }
    }
  }
  return out;
}

function facts(ids: number[]): Facts[] {
  if (!ids.length) return [];
  return all<{ id: number; from_name: string; from_addr: string; to_json: string; cc_json: string; subject: string; preview: string; list_info: string }>(
    `SELECT id, from_name, from_addr, to_json, cc_json, subject, preview, list_info FROM messages WHERE id IN (${ids.map(() => "?").join(",")})`,
    ...ids,
  ).map((m) => {
    const people = [...(JSON.parse(m.to_json || "[]") as { name: string; address: string }[]), ...(JSON.parse(m.cc_json || "[]") as { name: string; address: string }[])];
    return {
      id: m.id,
      from: `${m.from_name} <${m.from_addr}>`,
      to: people.map((p) => `${p.name} <${p.address}>`).join(", "),
      subject: m.subject,
      text: m.preview,
      list: !!m.list_info,
    };
  });
}

/** Runs the rules over the given mails of one mailbox. Returns ids that a rule handled quietly. */
export async function apply(userId: string, accountId: number, ids: number[], only?: number) {
  const rules = all<RuleRow>(
    `SELECT * FROM mail_rules WHERE user_id = ? AND enabled = 1 AND (account_id IS NULL OR account_id = ?)${only ? " AND id = ?" : ""} ORDER BY position, id`,
    userId, accountId, ...(only ? [only] : []),
  );
  const quiet = new Set<number>();
  if (!rules.length) return { quiet, count: 0 };
  const plan = new Map<number, { ids: number[]; a: Actions }>();
  const list = facts(ids);
  const ai = rules.some(hasAi) ? await aiVerdicts(userId, rules, list) : undefined;
  for (const f of list) {
    for (const r of rules) {
      if (!matches(r, f, ai)) continue;
      const a = JSON.parse(r.actions) as Actions;
      const p = plan.get(r.id) ?? { ids: [], a };
      p.ids.push(f.id);
      plan.set(r.id, p);
      if (a.read || a.archive || a.delete || a.move || a.silent) quiet.add(f.id);
      if (a.stop || a.archive || a.delete || a.move) break;
    }
  }
  let count = 0;
  for (const [ruleId, { ids: hit, a }] of plan) {
    count += hit.length;
    run("UPDATE mail_rules SET hits = hits + ? WHERE id = ?", hit.length, ruleId);
    // Before moving or deleting: the attachments are fetched from where the mail is now.
    if (a.paperless) await toPaperless(userId, hit, ruleId);
    try {
      if (a.read) await sync.setFlag(userId, hit, "seen", true);
      if (a.flag) await sync.setFlag(userId, hit, "flagged", true);
      if (a.delete) await sync.remove(userId, hit);
      else if (a.move && one("SELECT 1 FROM folders f JOIN accounts x ON x.id = f.account_id WHERE f.id = ? AND x.user_id = ?", a.move, userId)) await sync.move(userId, hit, a.move);
      else if (a.archive) await sync.move(userId, hit, "archive");
    } catch (e) {
      console.warn(`[photon] rule ${ruleId}: ${(e as Error).message}`);
    }
  }
  return { quiet, count };
}

/** Rule action: every PDF attachment of these mails that wasn't sent yet goes to Paperless. */
async function toPaperless(userId: string, ids: number[], ruleId: number) {
  const s = paperless.settings(userId);
  if (!s.configured) return;
  const ai = aiSettings(userId);
  const useAi = !!ai.key && ai.config.enabled;
  for (const d of archive.unsentPdfs(userId, ids).slice(0, 50)) {
    try {
      let o: paperless.UploadOptions = {
        tags: s.config.tags,
        correspondent: s.config.correspondent,
        documentType: s.config.documentType,
        created: s.config.mailDate ? archive.mailDate(userId, d.id) : undefined,
      };
      if (useAi) {
        try {
          const g = await paperlessSuggest(userId, d.id, d.name, await paperless.lists(userId));
          o = {
            title: g.title || undefined,
            tags: [...new Set([...(o.tags ?? []), ...g.tags])],
            correspondent: g.correspondent ?? o.correspondent,
            documentType: g.documentType ?? o.documentType,
            created: g.created ?? o.created,
          };
        } catch (e) {
          console.warn(`[photon] rule ${ruleId} paperless suggestion: ${(e as Error).message}`);
        }
      }
      await archive.send(userId, d.id, d.part, o, "rule");
    } catch (e) {
      console.warn(`[photon] rule ${ruleId} paperless: ${(e as Error).message}`);
    }
  }
}

/** Applies a rule to what's in the inbox now ("run on existing mails"). */
export async function runOnInbox(userId: string, ruleId: number) {
  const rule = one<RuleRow>("SELECT * FROM mail_rules WHERE id = ? AND user_id = ?", ruleId, userId);
  if (!rule) return 0;
  let total = 0;
  const accounts = all<{ id: number }>(`SELECT id FROM accounts WHERE user_id = ?${rule.account_id ? " AND id = ?" : ""}`, userId, ...(rule.account_id ? [rule.account_id] : []));
  for (const a of accounts) {
    // With Claude in the rule only the newest 200 (each mail costs tokens).
    const limit = hasAi(rule) ? 200 : 3000;
    const ids = all<{ id: number }>(`SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.account_id = ? AND f.role = 'inbox' ORDER BY m.date DESC LIMIT ${limit}`, a.id).map((r) => r.id);
    total += (await apply(userId, a.id, ids, ruleId)).count;
  }
  return total;
}

export function setup() {
  sync.setNewMailFilter((userId, accountId, mails) => {
    const hasRules = one("SELECT 1 FROM mail_rules WHERE user_id = ? AND enabled = 1 LIMIT 1", userId);
    if (!hasRules) return mails;
    // Decide synchronously which mails stay quiet; the IMAP work runs afterwards.
    const ids = mails.map((m) => m.id);
    const rules = all<RuleRow>("SELECT * FROM mail_rules WHERE user_id = ? AND enabled = 1 AND (account_id IS NULL OR account_id = ?) ORDER BY position, id", userId, accountId);
    const quiet = new Set<number>();
    for (const f of facts(ids))
      for (const r of rules) {
        if (!matches(r, f)) continue;
        const a = JSON.parse(r.actions) as Actions;
        if (a.read || a.archive || a.delete || a.move || a.silent) quiet.add(f.id);
        if (a.stop || a.archive || a.delete || a.move) break;
      }
    setTimeout(() => void apply(userId, accountId, ids).catch(() => undefined), 0);
    return mails.filter((m) => !quiet.has(m.id));
  });
}
