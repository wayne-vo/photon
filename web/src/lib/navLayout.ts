import { useMemo } from "react";
import { BookUser, CalendarDays, Inbox, ListTodo, Sparkles, Sun } from "lucide-react";
import type { MessageKey } from "./i18n";
import { useOverview, type Account } from "./mail";
import { usePref } from "./prefs";

/**
 * The app sidebar (and the phone's tab bar) as the user arranged it: pages, mailboxes and "All mailboxes"
 * in one list, each movable and hideable. Stored as a preference, so every device shows the same order.
 * The sidebar shows the pages; the mailboxes hang under "Mail" (a group that folds). The phone's tab bar takes the
 * first four visible pages – its "Mail" tab shows the picked mailbox – the rest sit under "Mehr".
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
  const isBox = (k: string) => k === "all" || k.startsWith("acct:");
  /** Entries move among their own kind: pages among pages, mailboxes among the mailboxes under "Mail". */
  const siblings = (key: string, withHidden = false) =>
    entries.filter((e) => isBox(e.key) === isBox(key) && (withHidden || !e.hidden || e.key === key)).map((e) => e.key);
  /** Writes a new order for one kind back into the whole list (the other kind keeps its places). */
  const place = (key: string, sib: string[]) => {
    const order = [...keys];
    const slots = order.map((k, i) => (isBox(k) === isBox(key) ? i : -1)).filter((i) => i >= 0);
    const all = [...sib, ...siblings(key, true).filter((k) => !sib.includes(k))];
    slots.forEach((slot, i) => (order[slot] = all[i]));
    save(order, hiddenKeys);
  };
  const pages = visible.filter((e) => e.kind === "page");
  return {
    ready: ready && !!overview.data,
    entries,
    visible,
    /** Top-level entries of the sidebar (pages; the mailboxes hang under "Mail"). */
    pages,
    /** Mailboxes (and "All mailboxes") shown under "Mail". */
    boxes: visible.filter((e) => e.kind !== "page"),
    /** The phone's tabs: the first four visible pages ("Mail" shows the picked mailbox there). */
    tabs: pages.slice(0, TAB_COUNT),
    customised: !!stored.order || !!stored.hidden?.length,
    siblings,
    /** Moves an entry up (-1) or down (+1) among its visible siblings. */
    move(key: string, dir: -1 | 1) {
      const sib = siblings(key);
      const i = sib.indexOf(key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= sib.length) return;
      [sib[i], sib[j]] = [sib[j], sib[i]];
      place(key, sib);
    },
    /** Puts an entry before a sibling (drag and drop), or at the end. */
    moveBefore(key: string, before: string | null) {
      const sib = siblings(key).filter((k) => k !== key);
      const at = before ? sib.indexOf(before) : -1;
      sib.splice(at < 0 ? sib.length : at, 0, key);
      place(key, sib);
    },
    toFirst(key: string) {
      place(key, [key, ...siblings(key).filter((k) => k !== key)]);
    },
    toLast(key: string) {
      place(key, [...siblings(key).filter((k) => k !== key), key]);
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
