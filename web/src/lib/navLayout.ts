import { useMemo } from "react";
import { BookUser, CalendarDays, Inbox, ListTodo, Sparkles, Sun } from "lucide-react";
import type { MessageKey } from "./i18n";
import { useOverview, type Account } from "./mail";
import { usePref } from "./prefs";

/**
 * The app sidebar (and the phone's tab bar) as the user arranged it: pages, mailboxes and "All mailboxes"
 * in one list, each movable and hideable. Stored as a preference, so every device shows the same order.
 * The phone's tab bar takes the first four visible entries; the rest sit under "Mehr".
 */

export interface PageDef {
  key: string;
  to: string;
  label: MessageKey;
  icon: typeof Inbox;
  end?: boolean;
}

export const PAGES: PageDef[] = [
  { key: "today", to: "/today", label: "nav.today", icon: Sun },
  { key: "mail", to: "/", label: "nav.mail", icon: Inbox, end: true },
  { key: "calendar", to: "/calendar", label: "nav.calendar", icon: CalendarDays },
  { key: "tasks", to: "/tasks", label: "nav.tasks", icon: ListTodo },
  { key: "contacts", to: "/contacts", label: "nav.contacts", icon: BookUser },
  { key: "claude", to: "/claude", label: "nav.claude", icon: Sparkles },
];

export type NavEntry =
  | { key: string; kind: "page"; page: PageDef; hidden: boolean }
  | { key: string; kind: "account"; account: Account; hidden: boolean }
  | { key: "all"; kind: "all"; hidden: boolean };

interface Stored {
  order?: string[];
  hidden?: string[];
}

export const TAB_COUNT = 4;

/** Order before the user changes anything: the mailboxes right under "Mail". */
function defaultOrder(accounts: Account[]) {
  const acc = accounts.map((a) => `acct:${a.id}`);
  return ["today", "mail", ...acc, ...(accounts.length > 1 ? ["all"] : []), "calendar", "tasks", "contacts", "claude"];
}

/** The stored order, with entries that no longer exist dropped and new ones (a new mailbox) put where they'd be by default. */
export function mergeOrder(stored: string[] | undefined, defaults: string[]) {
  const known = new Set(defaults);
  const out = (stored ?? []).filter((k, i, a) => known.has(k) && a.indexOf(k) === i);
  defaults.forEach((k, i) => {
    if (out.includes(k)) return;
    const next = defaults.slice(i + 1).find((n) => out.includes(n));
    if (next) out.splice(out.indexOf(next), 0, k);
    else out.push(k);
  });
  return out;
}

export function useNavLayout() {
  const overview = useOverview();
  const [stored, setStored, ready] = usePref<Stored>("nav.layout", {});
  const accounts = useMemo(() => (overview.data?.accounts ?? []).filter((a) => a.enabled), [overview.data]);
  const entries = useMemo<NavEntry[]>(() => {
    const hidden = new Set(stored.hidden ?? []);
    const order = mergeOrder(stored.order, defaultOrder(accounts));
    return order.flatMap((key): NavEntry[] => {
      const h = hidden.has(key);
      if (key === "all") return [{ key: "all", kind: "all", hidden: h }];
      if (key.startsWith("acct:")) {
        const a = accounts.find((x) => `acct:${x.id}` === key);
        return a ? [{ key, kind: "account", account: a, hidden: h }] : [];
      }
      const p = PAGES.find((x) => x.key === key);
      return p ? [{ key, kind: "page", page: p, hidden: h }] : [];
    });
  }, [stored, accounts]);
  const visible = useMemo(() => entries.filter((e) => !e.hidden), [entries]);
  const save = (order: string[], hidden: string[]) => setStored({ order, hidden });
  const keys = entries.map((e) => e.key);
  const hiddenKeys = entries.filter((e) => e.hidden).map((e) => e.key);
  return {
    ready: ready && !!overview.data,
    entries,
    visible,
    /** The phone's tabs: the first four visible entries ("All mailboxes" stays in the list). */
    tabs: visible.filter((e) => e.kind !== "all").slice(0, TAB_COUNT),
    customised: !!stored.order || !!stored.hidden?.length,
    /** Moves an entry up (-1) or down (+1) among the visible ones (hidden ones keep their place). */
    move(key: string, dir: -1 | 1) {
      const vis = entries.filter((e) => !e.hidden || e.key === key).map((e) => e.key);
      const i = vis.indexOf(key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= vis.length) return;
      const order = [...keys];
      const a = order.indexOf(vis[i]);
      const b = order.indexOf(vis[j]);
      [order[a], order[b]] = [order[b], order[a]];
      save(order, hiddenKeys);
    },
    /** Puts an entry before another one (drag and drop), or at the end. */
    moveBefore(key: string, before: string | null) {
      const order = keys.filter((k) => k !== key);
      const at = before ? order.indexOf(before) : -1;
      order.splice(at < 0 ? order.length : at, 0, key);
      save(order, hiddenKeys);
    },
    toFirst(key: string) {
      save([key, ...keys.filter((k) => k !== key)], hiddenKeys);
    },
    toLast(key: string) {
      save([...keys.filter((k) => k !== key), key], hiddenKeys);
    },
    setHidden(key: string, hide: boolean) {
      save(keys, hide ? [...new Set([...hiddenKeys, key])] : hiddenKeys.filter((k) => k !== key));
    },
    reset() {
      setStored(null);
    },
  };
}

/** Mailboxes in the user's order (phone chips, mailbox column). */
export function useOrderedAccounts(accounts: Account[]) {
  const { entries } = useNavLayout();
  return useMemo(() => {
    const pos = new Map(entries.map((e, i) => [e.key, i]));
    return [...accounts].sort((a, b) => (pos.get(`acct:${a.id}`) ?? 999) - (pos.get(`acct:${b.id}`) ?? 999));
  }, [accounts, entries]);
}
