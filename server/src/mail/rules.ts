// Mail rules: conditions on new inbox mails (sender, recipient, subject, text, newsletter) and actions
// (move, archive, mark read, flag, delete). They run on the server, so they work while no app is open.
import { all, one, run } from "../db.js";
import * as sync from "./sync.js";

export type Field = "from" | "to" | "subject" | "text" | "any";
export type Op = "contains" | "is" | "endsWith" | "startsWith" | "notContains";
export interface Condition {
  field: Field | "list";
  op: Op;
  value: string;
}
export interface Actions {
  move?: number | null;
  archive?: boolean;
  read?: boolean;
  flag?: boolean;
  delete?: boolean;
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

function test(c: Condition, f: Facts) {
  if (c.field === "list") return f.list;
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

export function matches(rule: Pick<RuleRow, "match" | "conditions">, f: Facts) {
  const conds = JSON.parse(rule.conditions) as Condition[];
  if (!conds.length) return false;
  return rule.match === "any" ? conds.some((c) => test(c, f)) : conds.every((c) => test(c, f));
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
  for (const f of facts(ids)) {
    for (const r of rules) {
      if (!matches(r, f)) continue;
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

/** Applies a rule to what's in the inbox now ("run on existing mails"). */
export async function runOnInbox(userId: string, ruleId: number) {
  const rule = one<RuleRow>("SELECT * FROM mail_rules WHERE id = ? AND user_id = ?", ruleId, userId);
  if (!rule) return 0;
  let total = 0;
  const accounts = all<{ id: number }>(`SELECT id FROM accounts WHERE user_id = ?${rule.account_id ? " AND id = ?" : ""}`, userId, ...(rule.account_id ? [rule.account_id] : []));
  for (const a of accounts) {
    const ids = all<{ id: number }>("SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.account_id = ? AND f.role = 'inbox' ORDER BY m.date DESC LIMIT 3000", a.id).map((r) => r.id);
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
