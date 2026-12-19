// Mails get a new row (and id) when they move to another folder. Proposals made before (Claude, automations) keep the
// old ids, so they also carry each mail's Message-ID; here old ids are traced to where the mails are now.
import { all } from "../db.js";

/**
 * The current ids for these mails: ids that still exist stay; gone ones are found again by Message-ID (not in trash
 * or junk, so "delete" never hits a copy that is already in the trash). Returns the ids and how many could not be found.
 */
export function currentIds(userId: string, ids: number[], mids: string[] = []) {
  if (!ids.length) return { ids: [] as number[], missing: 0 };
  const exist = new Set(
    all<{ id: number }>(
      `SELECT m.id FROM messages m JOIN accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.id IN (${ids.map(() => "?").join(",")})`,
      userId, ...ids,
    ).map((r) => r.id),
  );
  const out = new Set<number>();
  let missing = 0;
  ids.forEach((id, i) => {
    if (exist.has(id)) return void out.add(id);
    const mid = mids[i];
    const found = mid
      ? all<{ id: number }>(
          `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
           WHERE a.user_id = ? AND m.msgid = ? AND f.role NOT IN ('trash','junk','all','flagged','important') ORDER BY m.date DESC LIMIT 1`,
          userId, mid,
        )[0]
      : undefined;
    if (found) out.add(found.id);
    else missing++;
  });
  return { ids: [...out], missing };
}
