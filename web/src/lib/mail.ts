import { dateText } from "./intl";
import { useEffect, useSyncExternalStore } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "./api";

// ---- Types shared with the server ------------------------------------------------

export type Area = "private" | "work";
export type AreaFilter = Area | "all";

export interface Identity {
  id: number;
  email: string;
  name: string;
  isDefault: boolean;
  signature: string;
}

export interface Account {
  id: number;
  email: string;
  name: string;
  label: string;
  color: string;
  /** Sidebar symbol (`AccountIcon`); empty = from the provider. */
  icon: string;
  provider: string;
  area: Area;
  enabled: boolean;
  notify: boolean;
  signature: string;
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpTls: boolean;
  username: string;
  auth: "password" | "microsoft";
  aliases: boolean;
  identities: Identity[];
  state: "connecting" | "ready" | "error" | "off";
  error: string;
  push: boolean;
}

export interface Folder {
  id: number;
  accountId: number;
  path: string;
  name: string;
  role: string;
  delimiter: string;
  unread: number;
  total: number;
  complete: boolean;
  selectable: boolean;
  /** The one in use when the mailbox has several folders with the same role. */
  main: boolean;
}

/**
 * One entry per role and mailbox: a mailbox can have several "Sent" or "Trash" folders (left behind by other apps).
 * The server lists their mails together under any of their ids; the main folder stands for them, with the sum of their counters.
 */
export function mergeRoles(folders: Folder[]): Folder[] {
  const out: Folder[] = [];
  const at = new Map<string, number>();
  for (const f of folders) {
    const key = `${f.accountId}:${f.role}`;
    const i = f.role ? at.get(key) : undefined;
    if (i === undefined) {
      if (f.role) at.set(key, out.length);
      out.push(f);
    } else {
      const o = out[i];
      out[i] = { ...(f.main ? f : o), unread: o.unread + f.unread, total: o.total + f.total };
    }
  }
  return out;
}

export interface OutboxItem {
  id: number;
  accountId: number;
  sendAt: number;
  state: "waiting" | "failed";
  error: string;
  to: { name?: string; address: string }[];
  subject: string;
}

export interface Overview {
  accounts: Account[];
  folders: Folder[];
  counts: { inbox: number; vip: number; flagged: number; drafts: number; snoozed: number; today: number };
  /** Unread mails in each mailbox's inbox (account id → count), whatever mailbox is picked. */
  unreadByAccount: Record<string, number>;
  outbox: OutboxItem[];
}

export interface Person {
  name: string;
  address: string;
}

export interface MessageSummary {
  id: number;
  accountId: number;
  folderId: number;
  role: string;
  subject: string;
  fromName: string;
  from: string;
  to: Person[];
  cc: Person[];
  replyTo: string;
  date: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  forwarded: boolean;
  draft: boolean;
  preview: string;
  attachments: boolean;
  thread: string;
  msgid: string;
  category: string;
  list: boolean;
  vip: boolean;
  count: number;
  unreadCount: number;
  flaggedAny: boolean;
  snoozedUntil: number | null;
}

export interface Attachment {
  part: string;
  name: string;
  type: string;
  size: number;
  cid: string;
  inline?: boolean;
}

export interface MessageBody {
  message: MessageSummary;
  text: string;
  html: string | null;
  styles: string;
  blockedImages: number;
  trackers: number;
  attachments: Attachment[];
  unsubscribe: string | null;
  contact: { vip: boolean; blocked: boolean; images: boolean };
  mailer: string | null;
  warnings: { kind: "name_address" | "brand" | "reply_to" | "links"; detail: string }[];
  /** The user trusts this sender (or its whole domain): no warnings. */
  trusted: "address" | "domain" | null;
  senderDomain: string;
  invite: Invite | null;
}

/** A calendar invitation in a mail (iTIP). */
export interface Invite {
  method: string;
  uid: string;
  summary: string;
  location: string;
  description: string;
  start: number;
  end: number;
  allDay: boolean;
  recurring: boolean;
  organizer: { email: string; name: string } | null;
  attendees: { email: string; name: string; status: string }[];
  myStatus: string;
  iAmOrganizer: boolean;
  savedEventId: number | null;
  savedCollectionId: number | null;
}

export type Action = "seen" | "unseen" | "flag" | "unflag" | "archive" | "delete" | "purge" | "spam" | "notSpam" | "inbox" | "move" | "mute" | "unmute";

// ---- Area switch (per device) ------------------------------------------------------

const AREA_KEY = "photon.area";
const areaListeners = new Set<() => void>();
function readArea(): AreaFilter {
  // The Privat/Arbeit switch is gone from the app (2026-12): everything shows together.
  try {
    localStorage.removeItem(AREA_KEY);
  } catch {
    /* ignore */
  }
  return "all";
}
let currentArea = readArea();
export function setArea(a: AreaFilter) {
  currentArea = a;
  try {
    localStorage.setItem(AREA_KEY, a);
  } catch {
    /* ignore */
  }
  areaListeners.forEach((l) => l());
}
export function useArea(): AreaFilter {
  return useSyncExternalStore(
    (cb) => {
      areaListeners.add(cb);
      return () => areaListeners.delete(cb);
    },
    () => currentArea,
  );
}

// ---- Picked mailbox (per device) ---------------------------------------------------
// The app sidebar lists the mailboxes; the mail area then shows only the one picked there (or all of them).
// The choice and the last list opened in each mailbox are remembered on the device.

export type MailScope = number | "all";
const SCOPE_KEY = "photon.mail.account";
// v2: the first version could store a folder of another mailbox (see MailPage), which made that mailbox unreachable.
const LAST_KEY = "photon.mail.last2";
const scopeListeners = new Set<() => void>();
function readScope(): MailScope | null {
  try {
    const v = localStorage.getItem(SCOPE_KEY);
    if (v === "all") return "all";
    const n = Number(v);
    return v && Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}
let currentScope = readScope();
export function setScope(s: MailScope) {
  if (s === currentScope) return;
  currentScope = s;
  try {
    localStorage.setItem(SCOPE_KEY, String(s));
  } catch {
    /* private mode */
  }
  scopeListeners.forEach((l) => l());
}
/** The stored choice; `null` until the app has picked one (see `useResolveScope`). */
export function useScopeRaw(): MailScope | null {
  return useSyncExternalStore(
    (cb) => {
      scopeListeners.add(cb);
      return () => scopeListeners.delete(cb);
    },
    () => currentScope,
  );
}
/** The mailbox the mail area shows: an account id, or `null` for all mailboxes. */
export function useScope(): number | null {
  const s = useScopeRaw();
  return typeof s === "number" ? s : null;
}
/** Picks a mailbox when none is stored yet, or when the stored one is gone/turned off: the first one. */
export function useResolveScope(accounts: Account[] | undefined) {
  const raw = useScopeRaw();
  useEffect(() => {
    if (!accounts) return;
    const on = accounts.filter((a) => a.enabled);
    if (raw === "all" && on.length > 1) return;
    if (typeof raw === "number" && on.some((a) => a.id === raw)) return;
    if (on.length) setScope(on[0].id);
    else if (raw !== "all") setScope("all");
  }, [accounts, raw]);
}
function readLast(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}
/** Remembers the list open in a mailbox, so coming back (or starting the app) opens it again. */
export function rememberBox(scope: MailScope | null, box: string) {
  if (scope === null || box === "search") return;
  const last = readLast();
  if (last[String(scope)] === box) return;
  last[String(scope)] = box;
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify(last));
  } catch {
    /* ignore */
  }
}
export function lastBox(scope: MailScope | null): string {
  return (scope !== null && readLast()[String(scope)]) || "inbox";
}
/** Where the mail area opens for a mailbox: its last list ("/" is the inbox). */
export function scopePath(scope: MailScope | null) {
  const b = lastBox(scope);
  return b === "inbox" ? "/" : boxPath(b);
}

// ---- Queries -----------------------------------------------------------------------

export function useOverview() {
  const area = useArea();
  const scope = useScope();
  return useQuery({
    queryKey: ["mail", "overview", area, scope],
    queryFn: () => api<Overview>(`/mail/overview?area=${area}${scope ? `&account=${scope}` : ""}`),
    placeholderData: (prev) => prev,
    staleTime: 10_000,
  });
}

export function useAccounts() {
  return useQuery({ queryKey: ["mail", "accounts"], queryFn: () => api<Account[]>("/mail/accounts") });
}

export interface ListParams {
  box: string;
  q?: string;
  category?: string;
  unread?: boolean;
  threads?: boolean;
}

export function useMessageList(p: ListParams) {
  const area = useArea();
  const scope = useScope();
  // A folder belongs to one mailbox anyway; everything else (inbox, unread, search, …) follows the pick.
  const account = p.box.startsWith("folder:") ? null : scope;
  return useInfiniteQuery({
    queryKey: ["mail", "list", area, account, p.box, p.q ?? "", p.category ?? "", !!p.unread, p.threads !== false],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const s = new URLSearchParams({ box: p.box, area });
      if (account) s.set("account", String(account));
      if (p.q) s.set("q", p.q);
      if (p.category) s.set("category", p.category);
      if (p.unread) s.set("unread", "1");
      if (p.threads === false) s.set("threads", "0");
      if (pageParam) s.set("before", String(pageParam));
      return api<{ messages: MessageSummary[]; more: boolean; complete: boolean }>(`/mail/list?${s}`);
    },
    getNextPageParam: (last) => (last.more && last.messages.length ? last.messages[last.messages.length - 1].date : undefined),
    select: (d) => (leaving.size ? { ...d, pages: d.pages.map((p) => ({ ...p, messages: p.messages.filter((m) => !leaving.has(m.id)) })) } : d),
    staleTime: 5_000,
  });
}

export function useThread(id: number | null) {
  return useQuery({
    queryKey: ["mail", "thread", id],
    queryFn: () => api<{ thread: string; muted: boolean; messages: MessageSummary[] }>(`/mail/threads/${id}`),
    enabled: !!id,
  });
}

export function useMessageBody(id: number, images = false) {
  return useQuery({
    queryKey: ["mail", "message", id, images],
    queryFn: () => api<MessageBody>(`/mail/messages/${id}${images ? "?images=1" : ""}`),
    staleTime: 5 * 60_000,
  });
}

// ---- Actions with undo ---------------------------------------------------------------

export function invalidateMail(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: ["mail"], predicate: (q) => q.queryKey[1] !== "message" });
}

/** Removes the ids from every cached list at once, so the list reacts before the server answers. */
function dropFromLists(qc: QueryClient, ids: number[]) {
  const set = new Set(ids);
  qc.setQueriesData<{ pages: { messages: MessageSummary[] }[] }>({ queryKey: ["mail", "list"] }, (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, messages: p.messages.filter((m) => !set.has(m.id)) })) } : old,
  );
}
function patchInLists(qc: QueryClient, ids: number[], patch: Partial<MessageSummary>) {
  const set = new Set(ids);
  const apply = (m: MessageSummary) => (set.has(m.id) ? { ...m, ...patch } : m);
  qc.setQueriesData<{ pages: { messages: MessageSummary[] }[] }>({ queryKey: ["mail", "list"] }, (old) =>
    old ? { ...old, pages: old.pages.map((p) => ({ ...p, messages: p.messages.map(apply) })) } : old,
  );
  qc.setQueriesData<{ messages: MessageSummary[] }>({ queryKey: ["mail", "thread"] }, (old) => (old ? { ...old, messages: old.messages.map(apply) } : old));
}

const REMOVING: Action[] = ["archive", "delete", "purge", "spam", "notSpam", "inbox", "move"];

/**
 * Mails just deleted/moved in this app: hidden from every list until their request is done and the lists were
 * fetched again. A list request that was already under way (or answered before the server got to the
 * second of several quick deletes) would otherwise show them again for a moment.
 */
const leaving = new Map<number, number>();
export const isLeaving = (id: number) => leaving.has(id);

export function useMailAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { ids: number[]; action: Action; target?: number }) => api<{ ok: true; undo: string | null }>("/mail/actions", { body: v }),
    onMutate: async (v) => {
      if (REMOVING.includes(v.action)) {
        for (const id of v.ids) leaving.set(id, (leaving.get(id) ?? 0) + 1);
        dropFromLists(qc, v.ids);
        // Answers of list requests still on their way would put the mails back.
        await qc.cancelQueries({ queryKey: ["mail", "list"] });
        dropFromLists(qc, v.ids);
      }
      else if (v.action === "seen" || v.action === "unseen") patchInLists(qc, v.ids, { seen: v.action === "seen", unreadCount: v.action === "seen" ? 0 : 1 });
      else if (v.action === "flag" || v.action === "unflag") patchInLists(qc, v.ids, { flagged: v.action === "flag", flaggedAny: v.action === "flag" });
    },
    onSettled: async (_d, _e, v) => {
      await invalidateMail(qc).catch(() => undefined);
      if (REMOVING.includes(v.action))
        for (const id of v.ids) {
          const n = (leaving.get(id) ?? 1) - 1;
          if (n > 0) leaving.set(id, n);
          else leaving.delete(id);
        }
    },
  });
}

export async function undo(token: string) {
  return api<{ ok: true; count: number }>("/mail/undo", { body: { token } });
}

// ---- Live updates ------------------------------------------------------------------------

/** Keeps lists and counters fresh while the app is open (server-sent events). */
export function useMailEvents(onNew?: (mails: { id: number; fromName: string; from: string; subject: string }[]) => void) {
  const qc = useQueryClient();
  useEffect(() => {
    let es: EventSource | null = null;
    let timer: number | undefined;
    let pending = false;
    const refresh = () => {
      if (pending) return;
      pending = true;
      window.setTimeout(() => {
        pending = false;
        void invalidateMail(qc);
      }, 400);
    };
    // The server sends "hello" on connect and a "ping" every 25 s. A connection that stays silent longer is dead
    // (iPad/iPhone after sleep, a proxy that dropped it without telling) and is opened again.
    let lastSign = Date.now();
    const alive = () => (lastSign = Date.now());
    const open = () => {
      es?.close();
      window.clearTimeout(timer);
      lastSign = Date.now();
      es = new EventSource("/api/mail/events");
      // Events sent while the connection was down are lost: catch up on every (re)connect.
      es.addEventListener("hello", () => {
        alive();
        refresh();
      });
      es.addEventListener("ping", alive);
      es.addEventListener("messages", () => (alive(), refresh()));
      es.addEventListener("account", () => (alive(), refresh()));
      es.addEventListener("sent", () => (alive(), refresh()));
      es.addEventListener("sendError", () => (alive(), refresh()));
      es.addEventListener("dav", () => {
        alive();
        void qc.invalidateQueries({ queryKey: ["dav"] });
      });
      es.addEventListener("new", (e) => {
        alive();
        refresh();
        try {
          onNew?.((JSON.parse((e as MessageEvent).data) as { mails: { id: number; fromName: string; from: string; subject: string }[] }).mails);
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        window.clearTimeout(timer);
        timer = window.setTimeout(open, 5000);
      };
    };
    open();
    const watchdog = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSign > 60_000) open();
    }, 15_000);
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      void invalidateMail(qc);
      // Back from sleep: the old connection is most likely gone even if the browser has not noticed yet.
      if (!es || es.readyState !== EventSource.OPEN || Date.now() - lastSign > 30_000) open();
    };
    const onVisible = wake;
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      es?.close();
      window.clearTimeout(timer);
      window.clearInterval(watchdog);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [qc, onNew]);
}

// ---- Small helpers ------------------------------------------------------------------------

export const boxPath = (box: string, id?: number) => `/m/${encodeURIComponent(box)}${id ? `/${id}` : ""}`;

export function displayName(p: { name?: string; address: string }) {
  return p.name?.trim() || p.address;
}

export function initials(s: string) {
  const parts = s.replace(/[<>"]/g, "").split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

/** A stable colour per sender for the round avatar. */
export function senderColor(s: string) {
  const palette = ["#7048e8", "#0d9488", "#3b82f6", "#e5484d", "#d68a00", "#18a058", "#8b5cf6", "#0ea5e9", "#db2777", "#64748b"];
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

export function listDate(ts: number, locale: string, now = new Date()) {
  const d = new Date(ts);
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return dateText(d, locale, { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return locale.startsWith("de") ? "Gestern" : "Yesterday";
  if (now.getTime() - ts < 6 * 864e5) return dateText(d, locale, { weekday: "long" });
  if (d.getFullYear() === now.getFullYear()) return dateText(d, locale, { day: "numeric", month: "short" });
  return dateText(d, locale, { day: "2-digit", month: "2-digit", year: "2-digit" });
}

export function newDraftId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
}

const PROVIDER_NAMES: Record<string, string> = {
  icloud: "iCloud", gmail: "Gmail", outlook: "Outlook", gmx: "GMX", webde: "WEB.DE", tonline: "T-Online", yahoo: "Yahoo",
  ionos: "IONOS", strato: "Strato", posteo: "Posteo", mailbox: "mailbox.org",
};

/**
 * The short name of a mailbox: its own label, else the provider ("iCloud"), else the address.
 * With several mailboxes of the same provider and no label, the address keeps them apart.
 */
export function accountName(a: Pick<Account, "id" | "label" | "email" | "provider">, all?: Pick<Account, "id" | "provider">[]) {
  if (a.label.trim()) return a.label.trim();
  const p = PROVIDER_NAMES[a.provider];
  if (p && !all?.some((o) => o.id !== a.id && o.provider === a.provider)) return p;
  return a.email;
}

// ---- Drag & drop of mails onto folders -------------------------------------------------------

export const DRAG_MIME = "application/x-photon-mails";
export interface DragMails {
  rows: { id: number; accountId: number; count: number }[];
  threads: boolean;
}
/** A list row stands for its whole conversation in threaded lists (own sent mails stay put). */
export async function expandThreadIds(rows: DragMails["rows"], threads: boolean) {
  const out = new Map<number, number>();
  for (const r of rows) {
    if (!threads || r.count <= 1) {
      out.set(r.id, r.accountId);
      continue;
    }
    const th = await api<{ messages: MessageSummary[] }>(`/mail/threads/${r.id}`).catch(() => null);
    for (const m of th?.messages.filter((x) => !["sent", "drafts"].includes(x.role)) ?? []) out.set(m.id, m.accountId);
    if (!th) out.set(r.id, r.accountId);
  }
  return out;
}
