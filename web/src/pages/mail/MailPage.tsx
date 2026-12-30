import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Archive, CheckSquare, Copy, Filter, WifiOff, CornerUpRight, FolderInput, Inbox, Reply, ReplyAll, UserSearch, ListFilter, Mail, MailOpen, Menu as MenuIcon, PanelLeft, PenSquare, Pencil, RefreshCw, RotateCw, Search, Send, Settings, Sparkles, Star, Trash2, X, Languages,
} from "lucide-react";
import { useAiReady } from "@/lib/ai";
import { TriageDialog } from "@/components/ai/TriageDialog";
import { api } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { mergeRoles, isLeaving, boxPath, DRAG_MIME, invalidateMail, type DragMails, type MessageBody, useAccounts, useMessageList, useOverview, type MessageSummary, accountName, lastBox, rememberBox, setScope, useScope, useScopeRaw } from "@/lib/mail";
import { openCompose, draftFrom, forwardFrom, replyFrom } from "@/lib/compose";
import { usePref } from "@/lib/prefs";
import { dropQueued, useOfflineQueue } from "@/lib/offlineOutbox";
import { contextMenu, useMenu } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { copyText } from "@/components/Menu";
import { Button, Spinner, cn } from "@/components/ui";
import { MailboxNav, folderName } from "@/components/mail/MailboxNav";
import { LoadMore, MessageRow, type SwipeKind } from "@/components/mail/MessageList";
import { useFlipList } from "@/lib/motion";
import { randomQuietQuote } from "@/lib/quietQuotes";
import { useEdgeSwipe } from "@/lib/edgeSwipe";
import { canGoBack, makeRoot } from "@/lib/historyRoot";
import { mailToItems, personExtras, Reader, useActionWithUndo } from "@/components/mail/Reader";
import { NewFolderDialog } from "@/components/mail/FolderDialog";
import { COL_DEFAULT, ColumnDivider, LIST_MIN, NAV_MAX, NAV_MIN, READER_MIN, useMailCols } from "@/components/mail/ColumnDivider";
import { indexInList, setListOrder, successor, useNeighbours } from "@/lib/listOrder";

const BOX_TITLE: Record<string, MessageKey> = {
  inbox: "mail.box.allInboxes", today: "mail.box.today", unread: "mail.box.unread", vip: "mail.box.vip", flagged: "mail.box.flagged",
  snoozed: "mail.box.snoozed", invoices: "mail.box.invoices", attachments: "mail.box.attachments", drafts: "mail.box.drafts", sent: "mail.box.sent",
  archive: "mail.box.archive", trash: "mail.box.trash", junk: "mail.box.junk", outbox: "mail.box.outbox",
};
const CATEGORIES: { value: string; key: MessageKey }[] = [
  { value: "", key: "mail.cat.all" },
  { value: "important", key: "mail.cat.important" },
  { value: "invoice", key: "mail.cat.invoice" },
  { value: "newsletter", key: "mail.cat.newsletter" },
  { value: "notification", key: "mail.cat.notification" },
];

function useWide(query: string) {
  const [m, setM] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return m;
}

/** "/", "/m/<box>", "/m/<box>/<id>", "/mailboxes" */
function parsePath(pathname: string) {
  if (pathname === "/mailboxes") return { box: "inbox", id: null as number | null, boxes: true };
  const m = /^\/m\/([^/]+)(?:\/(\d+))?/.exec(pathname);
  if (!m) return { box: "inbox", id: null, boxes: false };
  return { box: decodeURIComponent(m[1]), id: m[2] ? Number(m[2]) : null, boxes: false };
}

function Outbox() {
  const { t, locale } = useT();
  const overview = useOverview();
  const qc = useQueryClient();
  const items = overview.data?.outbox ?? [];
  const queued = useOfflineQueue();
  if (!items.length && !queued.length) return <p className="p-8 text-center text-muted">{t("mail.outboxEmpty")}</p>;
  return (
    <div className="space-y-2 p-3">
      {queued.map((q) => (
        <div
          key={q.key}
          className="rounded-2xl border border-dashed border-line-strong bg-surface p-3"
          {...contextMenu(() => [
            { label: t("mail.edit"), icon: <Pencil />, onClick: () => { dropQueued(q.key); openCompose({ ...(q.mail as object), html: String(q.mail.html ?? "") }); } },
            { label: t("mail.discard"), icon: <Trash2 />, danger: true, onClick: () => dropQueued(q.key) },
          ])}
        >
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-warning">
            <WifiOff className="size-3.5" /> {q.error ? errorMessage(t, { code: q.error }) : t("offline.waiting")}
          </div>
          <div className="mt-1 truncate text-[15px] font-semibold">{q.mail.subject || t("mail.noSubject")}</div>
          <div className="truncate text-[13px] text-muted">{(q.mail.to ?? []).map((x) => x.name || x.address).join(", ")}</div>
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => dropQueued(q.key)}>{t("mail.discard")}</Button>
            <Button size="sm" onClick={() => { dropQueued(q.key); openCompose({ ...(q.mail as object), html: String(q.mail.html ?? "") }); }}>{t("mail.edit")}</Button>
          </div>
        </div>
      ))}
      {items.map((o) => {
        const edit = async () => {
          const r = await api<{ mail: Record<string, unknown> }>(`/mail/outbox/${o.id}/undo`, { method: "POST" }).catch(() => null);
          if (!r) await api(`/mail/outbox/${o.id}`, { method: "DELETE" });
          void invalidateMail(qc);
          if (r) openCompose({ ...(r.mail as object), html: String(r.mail.html ?? "") });
        };
        return (
        <div
          key={o.id}
          className="rounded-2xl border border-line bg-surface p-3"
          {...contextMenu(() => [
            ...(o.state === "failed"
              ? [{ label: t("mail.retry"), icon: <RotateCw />, onClick: async () => { await api(`/mail/outbox/${o.id}/retry`, { method: "POST" }); void invalidateMail(qc); } }]
              : [{ label: t("menu.sendNow"), icon: <Send />, onClick: async () => { await api(`/mail/outbox/${o.id}/retry`, { method: "POST" }).catch(() => undefined); void invalidateMail(qc); } }]),
            { label: t("mail.edit"), icon: <Pencil />, onClick: () => void edit() },
            { label: t("mail.discard"), icon: <Trash2 />, danger: true, separator: true, onClick: async () => { await api(`/mail/outbox/${o.id}`, { method: "DELETE" }); void invalidateMail(qc); } },
          ])}
        >
          <div className="text-[14.5px] font-semibold">{o.subject || t("mail.noSubject")}</div>
          <div className="text-[13px] text-muted">{o.to.map((p) => p.address).join(", ")}</div>
          <div className={cn("mt-1 text-[12.5px]", o.state === "failed" ? "text-danger" : "text-subtle")}>
            {o.state === "failed" ? errorMessage(t, { code: o.error }) : t("mail.scheduled", { when: new Date(o.sendAt).toLocaleString(locale) })}
          </div>
          <div className="mt-2 flex gap-2">
            {o.state === "failed" && (
              <Button size="sm" onClick={async () => { await api(`/mail/outbox/${o.id}/retry`, { method: "POST" }); void invalidateMail(qc); }}>
                {t("mail.retry")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void edit()}>
              {o.state === "failed" ? t("mail.discard") : t("mail.edit")}
            </Button>
          </div>
        </div>
        );
      })}
    </div>
  );
}

/** Empty list: a short note plus a random quote about calm (new one each time the list is opened). */
function QuietEmpty() {
  const { t, locale } = useT();
  const [q] = useState(randomQuietQuote);
  const en = locale === "en";
  return (
    <div className="animate-rise-in flex flex-col items-center px-8 py-16 text-center">
      <p className="text-[12.5px] font-semibold tracking-wide text-subtle uppercase">{t("mail.empty")}</p>
      <blockquote className="mt-5 max-w-[34ch] font-display text-[17px] leading-relaxed text-muted italic">{en ? `“${q.en}”` : `„${q.de}“`}</blockquote>
      <p className="mt-3 text-[13px] text-subtle">
        {en ? (q.authorEn ?? q.author) : q.author}
        <span className="opacity-70"> · {en ? q.source.en : q.source.de}</span>
      </p>
    </div>
  );
}

function EmptyMailboxes() {
  const { t } = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <span className="inline-flex size-16 items-center justify-center rounded-3xl bg-accent-gradient text-white shadow-float">
        <Mail className="size-8" />
      </span>
      <div>
        <h2 className="font-display text-[22px] font-extrabold">{t("mail.welcome.title")}</h2>
        <p className="mt-1 max-w-sm text-[14.5px] text-muted">{t("mail.welcome.text")}</p>
      </div>
      <Link to="/settings/mailboxes?add=1">
        <Button variant="primary" size="lg">
          {t("mailboxes.add")}
        </Button>
      </Link>
    </div>
  );
}

function ListPane({ box, activeId, onOpen, onMenu, menuLabel }: { box: string; activeId: number | null; onOpen: (id: number) => void; onMenu?: () => void; menuLabel?: string }) {
  const { t, locale } = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const overview = useOverview();
  const accounts = useAccounts();
  const [q, setQ] = useState("");
  // "All mails from …" from the sender card.
  useEffect(() => {
    const on = (e: Event) => setQ(String((e as CustomEvent<string>).detail));
    window.addEventListener("photon:search", on);
    return () => window.removeEventListener("photon:search", on);
  }, []);
  const [query, setQuery] = useState("");
  // "?category=newsletter" (reading list from the newsletter corner) preselects a chip.
  const [category, setCategory] = useState(() => new URLSearchParams(window.location.search).get("category") ?? "");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [threads] = usePref<boolean>("mail.threads", true);
  const [categories] = usePref<boolean>("mail.categories", true);
  const [swipeLeft] = usePref<SwipeKind>("mail.swipeLeft", "delete");
  const [swipeRight] = usePref<SwipeKind>("mail.swipeRight", "read");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const lastClicked = useRef<number | null>(null);
  const [serverHits, setServerHits] = useState<MessageSummary[] | null>(null);
  const [searchingServer, setSearchingServer] = useState(false);
  const act = useActionWithUndo();
  const menu = useMenu();
  const { ready: aiReady } = useAiReady();
  const [triage, setTriage] = useState(false);
  const closeTriage = useCallback(() => setTriage(false), []);
  const searching = !!query;
  const list = useMessageList({ box: searching ? "search" : box, q: query, category: box === "inbox" || box.startsWith("inbox:") ? category : "", unread: onlyUnread, threads });

  useEffect(() => {
    const h = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(h);
  }, [q]);
  useEffect(() => {
    setSelected(new Set());
    setSelecting(false);
    setServerHits(null);
  }, [box, query]);

  const messages = useMemo(() => {
    const l = list.data?.pages.flatMap((p) => p.messages) ?? [];
    if (!serverHits) return l;
    const ids = new Set(l.map((m) => m.id));
    return [...l, ...serverHits.filter((m) => !ids.has(m.id))];
  }, [list.data, serverHits]);
  // The reader steps through this list (previous/next, next mail after deleting).
  useEffect(() => {
    if (box !== "outbox") setListOrder(messages.filter((m) => m.role !== "drafts").map((m) => m.id));
  }, [messages, box]);
  const accountById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  // Rows glide into place when mails leave or arrive (not when switching mailbox or search).
  const listRef = useRef<HTMLDivElement>(null);
  useFlipList(listRef, box === "outbox" ? [] : messages.map((m) => m.id), `${box}|${query}|${category}|${onlyUnread}|${threads}`);
  const scope = useScope();
  const scoped = scope ? overview.data?.accounts.find((a) => a.id === scope) : undefined;
  const multiAccount = !scoped && (overview.data?.accounts.length ?? 0) > 1;
  const isFolder = box.startsWith("folder:");
  const folder = isFolder ? overview.data?.folders.find((f) => f.id === Number(box.split(":")[1])) : undefined;
  // With one mailbox picked, its inbox is titled with the mailbox's name ("iCloud") instead of "All inboxes".
  const title = searching
    ? t("mail.searchResults")
    : folder
      ? folderName(folder, t)
      : box === "inbox" && scoped
        ? accountName(scoped, overview.data?.accounts)
        : t(BOX_TITLE[box.split(":")[0]] ?? "mail.box.allInboxes");
  const showCats = categories && (box === "inbox" || folder?.role === "inbox") && !searching;
  const lastPage = list.data?.pages.at(-1);
  const canOlder = isFolder && !list.hasNextPage && lastPage && !lastPage.complete;

  const toggle = (id: number, shift: boolean) => {
    setSelecting(true);
    setSelected((s) => {
      const n = new Set(s);
      if (shift && lastClicked.current != null) {
        const a = messages.findIndex((m) => m.id === lastClicked.current);
        const b = messages.findIndex((m) => m.id === id);
        for (const m of messages.slice(Math.min(a, b), Math.max(a, b) + 1)) n.add(m.id);
      } else if (n.has(id)) n.delete(id);
      else n.add(id);
      lastClicked.current = id;
      return n;
    });
  };
  /** A list row stands for its whole conversation in threaded lists. */
  const threadIds = async (ids: number[]) => {
    if (!threads) return ids;
    const out = new Set<number>();
    for (const id of ids) {
      const m = messages.find((x) => x.id === id);
      if (!m || m.count <= 1) out.add(id);
      else {
        const th = await api<{ messages: MessageSummary[] }>(`/mail/threads/${id}`).catch(() => null);
        (th?.messages.filter((x) => !["sent", "drafts"].includes(x.role)) ?? [m]).forEach((x) => out.add(x.id));
      }
    }
    return [...out];
  };
  const bulk = async (action: "archive" | "delete" | "seen" | "unseen" | "flag", label: string) => {
    const ids = await threadIds([...selected]);
    setSelecting(false);
    setSelected(new Set());
    await act(ids, action, label);
  };

  const swipe = async (m: MessageSummary, kind: SwipeKind) => {
    const ids = await threadIds([m.id]);
    if (kind === "delete") return act(ids, m.role === "trash" ? "purge" : "delete", m.role === "trash" ? t("mail.done.deletedForever") : t("mail.done.deleted"));
    if (kind === "archive") return act(ids, "archive", t("mail.done.archived"));
    if (kind === "flag") return act(ids, m.flaggedAny ? "unflag" : "flag", m.flaggedAny ? t("mail.done.unflagged") : t("mail.done.flagged"));
    if (kind === "read") return act(ids, m.unreadCount ? "seen" : "unseen", m.unreadCount ? t("mail.done.read") : t("mail.done.unread"));
  };
  const answer = async (m: MessageSummary, kind: "reply" | "all" | "forward") => {
    if (!accounts.data) return;
    const b = await api<MessageBody>(`/mail/messages/${m.id}`).catch(() => null);
    if (!b) return;
    openCompose(kind === "forward" ? forwardFrom(b, accounts.data, t, locale) : replyFrom(b, accounts.data, kind === "all", t, locale));
  };
  const claudeReply = async (m: MessageSummary) => {
    if (!accounts.data) return;
    const b = await api<MessageBody>(`/mail/messages/${m.id}`).catch(() => null);
    if (b) openCompose({ ...replyFrom(b, accounts.data, false, t, locale), ai: {} });
  };
  const rowMenu = (m: MessageSummary, x: number, y: number) => {
    const moveTargets = mergeRoles(overview.data?.folders ?? []).filter((f) => f.accountId === m.accountId && f.selectable && !["all", "flagged", "important"].includes(f.role) && f.id !== m.folderId && (!f.role || f.role !== m.role));
    const own = m.role === "sent" || m.role === "drafts";
    menu.open(x, y, [
      ...(m.role === "drafts"
        ? []
        : [
            { label: t("mail.reply"), icon: <Reply />, onClick: () => void answer(m, "reply") },
            { label: t("mail.replyAll"), icon: <ReplyAll />, onClick: () => void answer(m, "all") },
            { label: t("mail.forward"), icon: <CornerUpRight />, onClick: () => void answer(m, "forward") },
            ...(aiReady && m.role !== "sent"
              ? [
                  { label: t("ai.replyWithClaude"), icon: <Sparkles />, separator: true, onClick: () => void claudeReply(m) },
                  { label: t("ai.summarize"), icon: <Sparkles />, onClick: () => navigate(boxPath(box, m.id), { state: { summarize: true } }) },
                  { label: t("ai.tr.translate"), icon: <Languages />, onClick: () => navigate(boxPath(box, m.id), { state: { translate: true } }) },
                ]
              : []),
          ]),
      { label: m.unreadCount ? t("mail.markRead") : t("mail.markUnread"), icon: m.unreadCount ? <MailOpen /> : <Mail />, separator: m.role !== "drafts", onClick: async () => act(await threadIds([m.id]), m.unreadCount ? "seen" : "unseen", m.unreadCount ? t("mail.done.read") : t("mail.done.unread")) },
      { label: m.flaggedAny ? t("mail.unflag") : t("mail.flag"), icon: <Star />, onClick: async () => act(await threadIds([m.id]), m.flaggedAny ? "unflag" : "flag", m.flaggedAny ? t("mail.done.unflagged") : t("mail.done.flagged")) },
      { label: t("mail.archive"), icon: <Archive />, onClick: async () => act(await threadIds([m.id]), "archive", t("mail.done.archived")) },
      {
        label: t("mail.moveTo"),
        icon: <FolderInput />,
        disabled: !moveTargets.length,
        items: moveTargets.map((f) => ({ label: folderName(f, t), onClick: async () => act(await threadIds([m.id]), "move", t("mail.done.moved"), f.id) })),
      },
      { label: t("mail.delete"), icon: <Trash2 />, danger: true, onClick: async () => act(await threadIds([m.id]), "delete", t("mail.done.deleted")) },
      ...(own
        ? []
        : [
            { label: t("menu.mailsFrom"), icon: <UserSearch />, separator: true, onClick: () => setQ(m.from) },
            { label: t("common.copyAddress"), icon: <Copy />, onClick: () => void copyText(m.from, () => toast({ text: t("common.copied") })) },
            ...personExtras({ name: m.fromName, address: m.from }),
            {
              label: t("rules.forSender"),
              icon: <Filter />,
              onClick: () => navigate("/settings/rules", { state: { prefill: { name: m.fromName || m.from, conditions: [{ field: "from", op: "contains", value: m.from }], actions: { read: false } } } }),
            },
          ]),
      ...mailToItems(t, m),
      { label: t("mail.select"), icon: <CheckSquare />, separator: true, onClick: () => toggle(m.id, false) },
    ]);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pt-3 pb-2 md:px-4">
        <div className="flex items-center gap-1">
          {onMenu && (
            <button onClick={onMenu} className="-ml-1 rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg" title={menuLabel ?? t("mail.mailboxes")}>
              {menuLabel ? <PanelLeft className="size-5" /> : <MenuIcon className="size-5" />}
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[24px] leading-tight font-extrabold tracking-tight md:text-[26px]">{title}</h1>
          </div>
          {selecting ? (
            <button onClick={() => { setSelecting(false); setSelected(new Set()); }} className="rounded-xl px-2.5 py-1.5 text-[15px] font-semibold text-accent">
              {t("common.done")}
            </button>
          ) : (
            <>
              {aiReady && box !== "outbox" && box !== "drafts" && (
                <button onClick={() => setTriage(true)} disabled={!messages.length} className="rounded-xl p-2 text-accent hover:bg-accent-soft disabled:opacity-40" title={t("ai.triage.title")}>
                  <Sparkles className="size-[19px]" />
                </button>
              )}
              <button onClick={() => setSelecting(true)} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg" title={t("mail.select")}>
                <CheckSquare className="size-[19px]" />
              </button>
              <button
                onClick={async () => {
                  await api("/mail/sync", { body: box.startsWith("folder:") ? { folderId: Number(box.split(":")[1]) } : {} }).catch(() => undefined);
                  window.setTimeout(() => void invalidateMail(qc), 1500);
                  toast({ text: t("mail.checking"), ms: 2000 });
                }}
                className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg"
                title={t("mail.refresh")}
              >
                <RefreshCw className={cn("size-[19px]", list.isFetching && "animate-spin")} />
              </button>
              <button
                onClick={() => openCompose()}
                className="rounded-xl p-2 text-accent hover:bg-accent-soft max-md:hidden"
                title={t("mail.newMail")}
              >
                <PenSquare className="size-[19px]" />
              </button>
            </>
          )}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 focus-within:border-accent focus-within:ring-4 focus-within:ring-accent-soft">
            <Search className="size-4 shrink-0 text-subtle" />
            <input
              id="mail-search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && (setQ(""), (e.target as HTMLInputElement).blur())}
              placeholder={t("mail.searchPlaceholder")}
              type="search"
              enterKeyHint="search"
              className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-subtle"
            />
            {q && (
              <button onClick={() => setQ("")} className="text-subtle hover:text-fg">
                <X className="size-4" />
              </button>
            )}
          </label>
          <button
            onClick={() => setOnlyUnread(!onlyUnread)}
            title={t("mail.onlyUnread")}
            className={cn("inline-flex h-10 items-center rounded-xl border px-2.5", onlyUnread ? "border-accent bg-accent-soft text-accent" : "border-line bg-surface-2 text-muted")}
          >
            <ListFilter className="size-4" />
          </button>
        </div>
        {showCats && (
          <div className="no-scrollbar -mx-1 mt-2 flex gap-1.5 overflow-x-auto px-1">
            {CATEGORIES.map((c) => (
              <button
                key={c.value}
                onClick={() => setCategory(c.value)}
                className={cn(
                  "shrink-0 rounded-full px-3 py-1 text-[13px] font-semibold transition",
                  category === c.value ? "bg-accent-gradient text-white" : "border border-line bg-surface text-muted hover:text-fg",
                )}
              >
                {t(c.key)}
              </button>
            ))}
          </div>
        )}
        {selecting && (
          <div className="mt-2 flex items-center gap-1 rounded-2xl border border-line bg-surface p-1">
            <span className="px-2 text-[13px] font-semibold text-muted">{t("mail.selected", { n: selected.size })}</span>
            <div className="flex-1" />
            <button disabled={!selected.size} onClick={() => void bulk("seen", t("mail.done.read"))} className="rounded-lg p-2 text-muted hover:bg-surface-2 disabled:opacity-40" title={t("mail.markRead")}>
              <MailOpen className="size-[18px]" />
            </button>
            <button disabled={!selected.size} onClick={() => void bulk("flag", t("mail.done.flagged"))} className="rounded-lg p-2 text-muted hover:bg-surface-2 disabled:opacity-40" title={t("mail.flag")}>
              <Star className="size-[18px]" />
            </button>
            <button disabled={!selected.size} onClick={() => void bulk("archive", t("mail.done.archived"))} className="rounded-lg p-2 text-muted hover:bg-surface-2 disabled:opacity-40" title={t("mail.archive")}>
              <Archive className="size-[18px]" />
            </button>
            <button disabled={!selected.size} onClick={() => void bulk("delete", t("mail.done.deleted"))} className="rounded-lg p-2 text-muted hover:bg-danger-soft hover:text-danger disabled:opacity-40" title={t("mail.delete")}>
              <Trash2 className="size-[18px]" />
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 touch-pan-y overflow-y-auto border-t border-line bg-surface pb-28 md:pb-4">
        {box === "outbox" ? (
          <Outbox />
        ) : list.isLoading ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : list.isError ? (
          <div className="p-8 text-center text-[14px] text-danger">{errorMessage(t, list.error)}</div>
        ) : !messages.length ? (
          searching ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-muted">
              <Inbox className="size-10 opacity-40" />
              <p className="text-[14.5px]">{t("mail.noHits")}</p>
            </div>
          ) : (
            <QuietEmpty key={box} />
          )
        ) : (
          <div ref={listRef} className="relative isolate">
            {messages.map((m) => (
              <MessageRow
                key={m.id}
                m={m}
                account={accountById.get(m.accountId)}
                allAccounts={accounts.data}
                showAccount={multiAccount && !isFolder}
                active={m.id === activeId}
                selected={selected.has(m.id)}
                selecting={selecting}
                onOpen={() => (m.role === "drafts" ? void api(`/mail/messages/${m.id}`).then((b) => openCompose(draftFrom(b as never))) : onOpen(m.id))}
                onToggleSelect={(shift) => toggle(m.id, shift)}
                swipeLeft={swipeLeft}
                swipeRight={swipeRight}
                onSwipeLeft={() => void swipe(m, swipeLeft)}
                onSwipeRight={() => void swipe(m, swipeRight)}
                onContext={(x, y) => rowMenu(m, x, y)}
                dragLabel={() => {
                  const n = selected.has(m.id) ? selected.size : 1;
                  return n > 1 ? t("mail.selected", { n }) : m.subject || t("mail.noSubject");
                }}
                onDragStart={(e) => {
                  // Several selected mails move together; else the dragged one.
                  const rows = (selected.has(m.id) ? messages.filter((x) => selected.has(x.id)) : [m]).map((x) => ({ id: x.id, accountId: x.accountId, count: x.count }));
                  e.dataTransfer.setData(DRAG_MIME, JSON.stringify({ rows, threads } satisfies DragMails));
                  e.dataTransfer.effectAllowed = "move";
                  // Folders hidden (iPad, narrow window)? MailPage opens them for the drop.
                  window.dispatchEvent(new CustomEvent(MAIL_DRAG_EVENT));
                  const ghost = document.createElement("div");
                  ghost.textContent = rows.length > 1 ? t("mail.selected", { n: rows.length }) : m.subject || t("mail.noSubject");
                  ghost.className = "fixed -top-40 left-0 max-w-[260px] truncate rounded-xl bg-accent px-3 py-1.5 text-[13px] font-semibold text-white shadow-float";
                  document.body.appendChild(ghost);
                  e.dataTransfer.setDragImage(ghost, 12, 12);
                  window.setTimeout(() => ghost.remove(), 0);
                }}
              />
            ))}
            <LoadMore active={!!list.hasNextPage && !list.isFetchingNextPage} onMore={() => void list.fetchNextPage()} />
            {list.isFetchingNextPage && (
              <div className="flex justify-center py-4">
                <Spinner />
              </div>
            )}
            {canOlder && (
              <div className="flex justify-center py-4">
                <Button size="sm" onClick={async () => { await api(`/mail/folders/${box.split(":")[1]}/older`, { method: "POST" }).catch(() => undefined); void invalidateMail(qc); }}>
                  {t("mail.loadOlder")}
                </Button>
              </div>
            )}
            {searching && !serverHits && (
              <div className="flex justify-center py-4">
                <Button
                  size="sm"
                  loading={searchingServer}
                  icon={<RotateCw className="size-3.5" />}
                  onClick={async () => {
                    setSearchingServer(true);
                    const r = await api<{ messages: MessageSummary[] }>("/mail/search/server", { body: { q: query } }).catch(() => ({ messages: [] }));
                    setServerHits(r.messages);
                    setSearchingServer(false);
                  }}
                >
                  {t("mail.searchServer")}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      {menu.node}
      {triage && <TriageDialog messages={messages} expand={threadIds} onClose={closeTriage} />}
    </div>
  );
}

/** The phone's mailbox overview ("/mailboxes"); also the panel that follows the edge swipe on the list. */
function MailboxesScreen({ onNewFolder }: { onNewFolder: (accountId: number) => void }) {
  const { t } = useT();
  return (
    <div className="px-4 pt-6 pb-10">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="font-display text-[34px] font-extrabold tracking-tight">{t("mail.mailboxes")}</h1>
        <Link to="/settings/mailboxes" className="rounded-xl p-2 text-muted">
          <Settings className="size-5" />
        </Link>
      </div>
      <MailboxNav onNewFolder={(a) => onNewFolder(a.id)} />
    </div>
  );
}

/** Fired when mails start being dragged from the list. */
const MAIL_DRAG_EVENT = "photon:mail-drag";

function NavDrawer({ onClose, onNewFolder, drop }: { onClose: () => void; onNewFolder: (accountId: number) => void; drop?: boolean }) {
  return (
    <div className={cn("fixed inset-0 z-[60]", !drop && "xl:hidden")}>
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="absolute inset-y-0 left-0 w-[300px] overflow-y-auto border-r border-line glass p-3 pt-[max(1rem,env(safe-area-inset-top))] shadow-float animate-fade-up">
        <MailboxNav onNavigate={onClose} onNewFolder={(a) => onNewFolder(a.id)} />
      </div>
    </div>
  );
}

export function MailPage() {
  const { t } = useT();
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const { box, id, boxes } = parsePath(pathname);
  /** The entry before this mail is the list it was opened from – "back" then really goes back in history. */
  const fromList = !!(state as { fromList?: boolean } | null)?.fromList;
  const wide = useWide("(min-width: 740px)");
  const xl = useWide("(min-width: 1280px)");
  const allAccounts = useAccounts();
  /** "drop": opened by itself while mails are dragged, closes when the drag ends. */
  const [drawer, setDrawer] = useState<false | "menu" | "drop">(false);
  const [cols, setCols] = useMailCols();
  // Room for the columns: the reader keeps READER_MIN, the list gives way first.
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const [rootW, setRootW] = useState(() => window.innerWidth);
  useEffect(() => {
    if (!rootEl) return;
    const ro = new ResizeObserver(() => setRootW(rootEl.clientWidth));
    ro.observe(rootEl);
    return () => ro.disconnect();
  }, [rootEl]);
  const [newFolder, setNewFolder] = useState<number | null>(null);
  const act = useActionWithUndo();

  // The picked mailbox (sidebar): reopen its last list once per app start, remember each list opened,
  // and follow a folder of another mailbox (link, notification) by switching to that mailbox.
  const scopeRaw = useScopeRaw();
  const scope = useScope();
  const overviewData = useOverview().data;
  const restoring = useRef(false);
  useEffect(() => {
    if (scopeRaw === null || pathname !== "/") return;
    try {
      if (sessionStorage.getItem("photon.mail.restored")) return;
      sessionStorage.setItem("photon.mail.restored", "1");
    } catch {
      return;
    }
    const last = lastBox(scopeRaw);
    if (last !== "inbox") {
      restoring.current = true;
      navigate(boxPath(last), { replace: true });
    }
  }, [scopeRaw, pathname, navigate]);
  // Picking a mailbox changes the scope at once, while the route to its list follows as a transition (react-router
  // navigates in startTransition). In between, the new mailbox is paired with the old list: that list must not be
  // remembered for it, nor may a folder of the old mailbox switch the scope back. Both only react to a new list.
  const rememberedBox = useRef<string | null>(null);
  const checkBox = useRef<string | null>(box);
  const seenBox = useRef(box);
  if (seenBox.current !== box) {
    seenBox.current = box;
    checkBox.current = box;
  }
  useEffect(() => {
    if (restoring.current) {
      if (pathname !== "/") restoring.current = false;
      return;
    }
    if (rememberedBox.current === box) return;
    if (!boxes && scopeRaw !== null) {
      rememberedBox.current = box;
      try {
        sessionStorage.setItem("photon.mail.restored", "1");
      } catch {
        /* ignore */
      }
      rememberBox(scopeRaw, box);
    }
  }, [box, boxes, scopeRaw, pathname]);
  useEffect(() => {
    if (checkBox.current !== box || !box.startsWith("folder:") || !scope) return;
    const f = overviewData?.folders.find((x) => x.id === Number(box.split(":")[1]));
    if (!f) return;
    checkBox.current = null;
    if (f.accountId !== scope) setScope(f.accountId);
  }, [box, scope, overviewData]);

  // Stepping between mails replaces the history entry: "back" leads to the list, not through every mail.
  const open = useCallback(
    (mid: number, replace = false) => navigate(boxPath(box, mid), { replace, state: { fromList: replace ? fromList : id == null } }),
    [navigate, box, id, fromList],
  );
  const nb = useNeighbours(id);
  const qc = useQueryClient();
  // Which way the view moves: list → mail slides in from the right, back slides the list in from the left,
  // stepping to the next/previous mail moves sideways. Decided while rendering, from the previous mail.
  const shown = useRef<{ id: number | null; motion: string }>({ id, motion: "" });
  if (shown.current.id !== id) {
    const from = shown.current.id;
    let motion = "";
    if (from == null && id != null) motion = "push";
    else if (from != null && id == null) motion = "pop";
    else if (from != null && id != null) {
      const a = indexInList(from);
      const b = indexInList(id);
      motion = a >= 0 && b >= 0 && b < a ? "prev" : "next";
    }
    shown.current = { id, motion };
  }
  const motion = shown.current.motion;
  /** Fallback when the mail wasn't opened from a list on this screen (notification, Heute, Claude, reload): any cached list that holds it. */
  const nextFromCache = useCallback(
    (cur: number) => {
      for (const [, d] of qc.getQueriesData<{ pages: { messages: MessageSummary[] }[] }>({ queryKey: ["mail", "list"] })) {
        const l = (d?.pages.flatMap((p) => p.messages) ?? []).filter((m) => m.role !== "drafts" && (m.id === cur || !isLeaving(m.id)));
        const i = l.findIndex((m) => m.id === cur);
        if (i < 0) continue;
        const n = l[i + 1] ?? l[i - 1];
        if (n) return n.id;
      }
      return null;
    },
    [qc],
  );
  // Back to the list without piling up history: otherwise the iOS edge swipe on the list would lead into the
  // mail again (or to the previous tab) instead of opening the mailboxes.
  const back = useCallback(() => {
    if (fromList) navigate(-1);
    else navigate(box === "inbox" ? "/" : boxPath(box), { replace: true });
  }, [navigate, box, fromList]);
  // Phones: swipe in from the left edge of the list → mailboxes, however the list was reached (tab, back from a
  // mail, a notification, a folder picked in the mailboxes). For that the list must be the first history entry:
  // otherwise iOS takes the swipe as "back" itself.
  const phoneList = !wide && !id && !boxes;
  useEffect(() => {
    if (phoneList) makeRoot();
  }, [phoneList, pathname]);
  const edge = useEdgeSwipe(phoneList, () => navigate("/mailboxes"));
  // A mail with nothing behind it (opened from a notification or a link at app start, reloaded): iOS has no "back"
  // there, so the edge swipe leads to its list – like everywhere else, where iOS' own swipe goes back.
  const readerEdge = useEdgeSwipe(!wide && !!id && !fromList && !canGoBack(), back);

  // Keyboard shortcuts (computer and iPad with keyboard).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest("input,textarea,[contenteditable=true],select")) return;
      if (document.querySelector('[role="dialog"],[role="menu"]')) return;
      const go = (d: number) => {
        const target = id ? (d > 0 ? nb.next : nb.prev) : Number(document.querySelector<HTMLElement>("[data-id]")?.dataset.id) || null;
        if (!target) return;
        open(target, !!id);
        document.querySelector(`[data-id="${target}"]`)?.scrollIntoView({ block: "nearest" });
      };
      const after = () => {
        const n = id ? (successor(id) ?? nextFromCache(id)) : null;
        if (n) open(n, true);
        else back();
      };
      switch (e.key) {
        case "j":
        case "ArrowDown":
          go(1);
          break;
        case "k":
        case "ArrowUp":
          go(-1);
          break;
        case "n":
          openCompose();
          break;
        case "/":
          document.getElementById("mail-search")?.focus();
          break;
        case "e":
          if (id) {
            const cur = id;
            after();
            void act([cur], "archive", t("mail.done.archived"));
          }
          break;
        case "#":
        case "Delete":
        case "Backspace":
          if (id) {
            const cur = id;
            after();
            void act([cur], "delete", t("mail.done.deleted"));
          }
          break;
        case "u":
          if (id) void act([id], "unseen", t("mail.done.unread"));
          break;
        case "r":
        case "a":
        case "f":
          if (id) window.dispatchEvent(new CustomEvent("photon:reply", { detail: e.key === "r" ? "reply" : e.key === "a" ? "all" : "forward" }));
          break;
        case "s":
          if (id) void act([id], "flag", t("mail.done.flagged"));
          break;
        case "Escape":
          if (id) back();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [id, nb, open, back, act, t]);

  // (Hooks stay above the early returns below: a different hook count between renders crashes the page.)
  // Dragging mails while the folders are out of sight (iPad, narrow window, column hidden): open them
  // beside the list for the drop, close again when the drag ends.
  const foldersHidden = wide && !(xl && !cols.navHidden);
  useEffect(() => {
    if (!foldersHidden) return;
    const start = () => window.setTimeout(() => setDrawer((d) => d || "drop"), 0);
    const end = () => window.setTimeout(() => setDrawer((d) => (d === "drop" ? false : d)), 0);
    window.addEventListener(MAIL_DRAG_EVENT, start);
    document.addEventListener("dragend", end);
    return () => {
      window.removeEventListener(MAIL_DRAG_EVENT, start);
      document.removeEventListener("dragend", end);
    };
  }, [foldersHidden]);

  if (!wide && boxes) {
    return (
      <div className="mail-root overflow-y-auto overscroll-contain">
        <MailboxesScreen onNewFolder={setNewFolder} />
        {newFolder && <NewFolderDialog accountId={newFolder} onClose={() => setNewFolder(null)} />}
      </div>
    );
  }
  if (wide && boxes) {
    navigate("/", { replace: true });
    return null;
  }

  // Only without any mailbox at all; an empty area (Privat/Arbeit) keeps the normal layout with its switch.
  if (allAccounts.data && allAccounts.data.length === 0) {
    return (
      <div className="mail-root">
        <EmptyMailboxes />
      </div>
    );
  }

  const done = () => {
    // After archiving/deleting the open mail: the reader stays and shows the next one in the list.
    const next = id ? (successor(id) ?? nextFromCache(id)) : null;
    if (next && next !== id) return open(next, true);
    if (!id) return back();
    // Opened directly (link, reload on the phone): ask the server for the list once.
    const cur = id;
    void api<{ messages: MessageSummary[] }>(`/mail/list?box=${encodeURIComponent(box)}&area=all${scope && !box.startsWith("folder:") ? `&account=${scope}` : ""}`)
      .then((r) => {
        const l = r.messages.filter((m) => m.role !== "drafts" && (m.id === cur || !isLeaving(m.id)));
        const i = l.findIndex((m) => m.id === cur);
        const n = i >= 0 ? (l[i + 1] ?? l[i - 1]) : undefined;
        if (n) open(n.id, true);
        else back();
      })
      .catch(back);
  };
  const step = {
    onPrev: nb.prev ? () => open(nb.prev!, true) : undefined,
    onNext: nb.next ? () => open(nb.next!, true) : undefined,
    position: nb.index >= 0 ? { index: nb.index, total: nb.total } : undefined,
  };


  if (!wide) {
    return (
      <div className="mail-root">
        {id ? (
          <div key="reader" ref={readerEdge.area} className="relative h-full overflow-hidden">
            <div ref={readerEdge.panel} aria-hidden className="pointer-events-none invisible absolute inset-0 overflow-hidden" style={{ transform: "translate3d(-30%,0,0)" }}>
              {!fromList && <ListPane box={box} activeId={id} onOpen={() => undefined} onMenu={() => undefined} />}
            </div>
            <div ref={readerEdge.shade} className="pointer-events-none absolute inset-0 bg-black opacity-0" />
            <div ref={readerEdge.under} className="relative z-10 h-full">
              <div key={id} className={cn("h-full", motion === "push" ? "animate-push-in" : motion === "prev" ? "animate-step-prev" : motion === "next" ? "animate-step-next" : "")}>
                <Reader id={id} onBack={back} onDone={done} {...step} />
              </div>
              {/* The mail itself is an iframe, which keeps its touches: a thin strip at the edge (below the toolbar) starts the swipe. */}
              {!fromList && !canGoBack() && <div aria-hidden className="absolute bottom-0 left-0 top-14 z-20 w-5 touch-none" />}
            </div>
          </div>
        ) : (
          <div key="list" ref={edge.area} className="relative h-full overflow-hidden">
            <div
              ref={edge.panel}
              aria-hidden
              className="pointer-events-none invisible absolute inset-0 overflow-hidden"
              style={{ transform: "translate3d(-30%,0,0)" }}
            >
              <MailboxesScreen onNewFolder={setNewFolder} />
            </div>
            <div ref={edge.shade} className="pointer-events-none absolute inset-0 bg-black opacity-0" />
            <div ref={edge.under} className={cn("relative z-10 h-full", motion === "pop" && "animate-pop-in")}>
              <ListPane box={box} activeId={null} onOpen={open} onMenu={() => navigate("/mailboxes")} />
            </div>
          </div>
        )}
        {!id && (
          <button
            ref={edge.extra}
            onClick={() => openCompose()}
            className="fixed right-5 bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] z-30 inline-flex size-14 items-center justify-center rounded-full bg-accent-gradient text-white shadow-float active:scale-95"
            aria-label={t("mail.newMail")}
          >
            <PenSquare className="size-6" />
          </button>
        )}
        {newFolder && <NewFolderDialog accountId={newFolder} onClose={() => setNewFolder(null)} />}
      </div>
    );
  }

  const navShown = xl && !cols.navHidden;
  const navW = Math.min(NAV_MAX, Math.max(NAV_MIN, cols.nav));
  const listMax = Math.max(LIST_MIN, rootW - (navShown ? navW : 0) - READER_MIN);
  const listW = Math.min(listMax, Math.max(LIST_MIN, cols.list));
  const colMenu = () => [
    ...(xl
      ? [{ label: cols.navHidden ? t("mail.cols.showNav") : t("mail.cols.hideNav"), icon: <PanelLeft />, onClick: () => setCols({ navHidden: !cols.navHidden }) }]
      : []),
    { label: t("mail.cols.reset"), icon: <RotateCw />, onClick: () => setCols(COL_DEFAULT) },
  ];
  // Dragging the mailbox column almost shut hides it; the list header then offers it again.
  const resizeNav = (w: number) => (w < NAV_MIN - 70 ? setCols({ navHidden: true, nav: COL_DEFAULT.nav }) : setCols({ navHidden: false, nav: Math.min(NAV_MAX, Math.max(NAV_MIN, w)) }));
  const resizeList = (w: number) => setCols({ list: Math.min(listMax, Math.max(LIST_MIN, w)) });

  return (
    <div className="mail-root flex" ref={setRootEl} data-drop-drawer={navShown ? undefined : ""}>
      {navShown && (
        <aside style={{ width: navW }} className="shrink-0 overflow-y-auto px-3 py-4">
          <button onClick={() => openCompose()} className="mb-3 flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-accent-gradient text-[15px] font-semibold text-white shadow-[0_8px_24px_-10px_var(--accent)]">
            <PenSquare className="size-4" /> {t("mail.newMail")}
          </button>
          <MailboxNav onNewFolder={(a) => setNewFolder(a.id)} />
        </aside>
      )}
      {navShown && (
        <ColumnDivider label={t("mail.cols.navDivider")} width={navW} onResize={resizeNav} onEnd={resizeNav} onReset={() => setCols({ nav: COL_DEFAULT.nav, navHidden: false })} menu={colMenu} />
      )}
      <section style={{ width: listW }} className="shrink-0">
        <ListPane
          box={box}
          activeId={id}
          onOpen={open}
          onMenu={!xl ? () => setDrawer("menu") : cols.navHidden ? () => setCols({ navHidden: false }) : undefined}
          menuLabel={xl && cols.navHidden ? t("mail.cols.showNav") : undefined}
        />
      </section>
      <ColumnDivider label={t("mail.cols.listDivider")} width={listW} onResize={resizeList} onEnd={resizeList} onReset={() => setCols({ list: COL_DEFAULT.list })} menu={colMenu} />
      <section className="min-w-0 flex-1">
        {id ? (
          <div key={id} className={cn("h-full", motion === "prev" ? "animate-step-prev" : motion === "next" ? "animate-step-next" : "animate-page-in")}>
            <Reader id={id} onDone={done} {...step} />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-subtle">
            <Mail className="size-12 opacity-30" />
            <p className="text-[14px]">{t("mail.pickOne")}</p>
          </div>
        )}
      </section>
      {drawer && <NavDrawer drop={drawer === "drop"} onClose={() => setDrawer(false)} onNewFolder={(a) => { setDrawer(false); setNewFolder(a); }} />}
      {newFolder && <NewFolderDialog accountId={newFolder} onClose={() => setNewFolder(null)} />}
    </div>
  );
}
