import { useMemo, useState } from "react";
import { openExternal } from "@/lib/links";
import { Link, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, BookOpen, ChevronLeft, Filter, MailOpen, MailX, Newspaper, Search, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { boxPath, invalidateMail, listDate } from "@/lib/mail";
import { SenderAvatar } from "@/components/mail/MessageList";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Spinner, cn } from "@/components/ui";

interface Sender {
  address: string;
  name: string;
  count: number;
  unread: number;
  last: number;
  lastId: number;
  unsubscribe: boolean;
}
type Action = "read" | "archive" | "delete" | "unsubscribe";

/** The newsletter corner: every sender of newsletters, with mass actions (read, archive, delete, unsubscribe). */
export function NewslettersPage() {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ["mail", "newsletters"], queryFn: () => api<Sender[]>("/mail/newsletters") });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"last" | "count">("last");
  const [busy, setBusy] = useState<Action | null>(null);
  const rows = useMemo(() => {
    const f = (list.data ?? []).filter((s) => !q || `${s.name} ${s.address}`.toLowerCase().includes(q.toLowerCase()));
    return sort === "count" ? [...f].sort((a, b) => b.count - a.count) : f;
  }, [list.data, q, sort]);

  const run = async (action: Action, senders: string[]) => {
    if (!senders.length) return;
    const n = (list.data ?? []).filter((s) => senders.includes(s.address)).reduce((x, s) => x + s.count, 0);
    if (action === "delete" && !(await askConfirm({ title: t("news.deleteTitle"), text: t("news.deleteText", { n }), confirm: t("common.delete"), danger: true }))) return;
    if (action === "unsubscribe" && !(await askConfirm({ title: t("news.unsubTitle"), text: t("news.unsubText", { n: senders.length }), confirm: t("mail.unsubscribe") }))) return;
    setBusy(action);
    try {
      const r = await api<{ count?: number; results?: { address: string; ok: boolean; url?: string }[] }>("/mail/newsletters/action", { body: { senders, action } });
      if (action === "unsubscribe") {
        const ok = r.results?.filter((x) => x.ok).length ?? 0;
        const pages = r.results?.filter((x) => !x.ok && x.url) ?? [];
        // Lists without one-click: their page opens (one, browsers block more).
        if (pages[0]?.url) openExternal(pages[0].url);
        toast({ text: t("news.unsubDone", { ok, manual: pages.length }), ms: 6000 });
      } else toast({ text: t("news.done", { n: r.count ?? 0 }) });
      setSel(new Set());
      void invalidateMail(qc);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(null);
    }
  };
  const menu = (s: Sender): MenuItem[] => [
    { label: t("news.read"), icon: <BookOpen />, onClick: () => navigate(boxPath("inbox", s.lastId)) },
    { label: t("news.markRead"), icon: <MailOpen />, separator: true, disabled: !s.unread, onClick: () => void run("read", [s.address]) },
    { label: t("news.archiveAll"), icon: <Archive />, onClick: () => void run("archive", [s.address]) },
    ...(s.unsubscribe ? [{ label: t("mail.unsubscribe"), icon: <MailX />, onClick: () => void run("unsubscribe", [s.address]) }] : []),
    {
      label: t("news.alwaysArchive"),
      icon: <Filter />,
      onClick: () => navigate("/settings/rules", { state: { prefill: { name: s.name || s.address, conditions: [{ field: "from", op: "is", value: s.address }], actions: { archive: true, read: true } } } }),
    },
    { label: t("news.deleteAll"), icon: <Trash2 />, danger: true, separator: true, onClick: () => void run("delete", [s.address]) },
  ];
  const selected = [...sel];
  const toggle = (a: string) => setSel((o) => {
    const n = new Set(o);
    if (n.has(a)) n.delete(a);
    else n.add(a);
    return n;
  });

  return (
    <div className="mail-root flex flex-col">
      <div className="mx-auto flex w-full max-w-3xl min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-3 pt-3 pb-2 md:px-4">
          <Link to="/" className="-ml-1 mb-1 inline-flex items-center text-[14px] font-semibold text-accent md:hidden">
            <ChevronLeft className="size-5" /> {t("nav.mail")}
          </Link>
          <div className="flex items-center gap-2">
            <h1 className="min-w-0 flex-1 truncate font-display text-[24px] leading-tight font-extrabold tracking-tight md:text-[26px]">{t("news.title")}</h1>
            <Link to={`${boxPath("inbox")}?category=newsletter`} className="text-[13.5px] font-semibold text-accent">{t("news.readingList")}</Link>
          </div>
          <p className="text-[13.5px] text-muted">{t("news.intro")}</p>
          <div className="mt-2 flex gap-2">
            <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3">
              <Search className="size-4 text-subtle" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("common.search")} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
              {q && <button onClick={() => setQ("")}><X className="size-4 text-subtle" /></button>}
            </label>
            <select value={sort} onChange={(e) => setSort(e.target.value as "last" | "count")} className="h-10 rounded-xl border border-line bg-surface-2 px-2 text-[14px]">
              <option value="last">{t("news.sortLast")}</option>
              <option value="count">{t("news.sortCount")}</option>
            </select>
          </div>
          {selected.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-2xl bg-accent-soft p-2">
              <span className="px-1 text-[13.5px] font-semibold">{t("mail.selected", { n: selected.length })}</span>
              <span className="flex-1" />
              <Button size="sm" loading={busy === "read"} onClick={() => void run("read", selected)} icon={<MailOpen className="size-4" />}>{t("news.markRead")}</Button>
              <Button size="sm" loading={busy === "archive"} onClick={() => void run("archive", selected)} icon={<Archive className="size-4" />}>{t("mail.archive")}</Button>
              <Button size="sm" loading={busy === "unsubscribe"} onClick={() => void run("unsubscribe", selected)} icon={<MailX className="size-4" />}>{t("mail.unsubscribe")}</Button>
              <Button size="sm" variant="danger" loading={busy === "delete"} onClick={() => void run("delete", selected)} icon={<Trash2 className="size-4" />}>{t("common.delete")}</Button>
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-line bg-surface pb-28 md:pb-6">
          {list.isLoading ? (
            <div className="flex justify-center py-16"><Spinner /></div>
          ) : !rows.length ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-muted">
              <Newspaper className="size-10 opacity-40" />
              <p className="text-[14.5px]">{t("news.none")}</p>
            </div>
          ) : (
            rows.map((s) => {
              const on = sel.has(s.address);
              return (
                <div key={s.address} className={cn("flex items-center gap-3 border-b border-line px-4 py-2.5", on ? "bg-accent-soft" : "hover:bg-surface-2")} {...contextMenu(() => menu(s))}>
                  <button onClick={() => toggle(s.address)} className="shrink-0">
                    {on ? (
                      <span className="inline-flex size-9 items-center justify-center rounded-full bg-accent text-[15px] font-bold text-white">✓</span>
                    ) : (
                      <SenderAvatar name={s.name} address={s.address} />
                    )}
                  </button>
                  <button onClick={() => navigate(boxPath("inbox", s.lastId))} className="min-w-0 flex-1 text-left">
                    <div className="truncate text-[15px] font-semibold">{s.name || s.address}</div>
                    <div className="truncate text-[12.5px] text-muted">
                      {t("news.count", { n: s.count })}
                      {s.unread > 0 && ` · ${t("news.unread", { n: s.unread })}`} · {listDate(s.last, locale)}
                    </div>
                  </button>
                  {s.unsubscribe && (
                    <button onClick={() => void run("unsubscribe", [s.address])} title={t("mail.unsubscribe")} className="shrink-0 rounded-xl px-2.5 py-1.5 text-[12.5px] font-semibold text-muted hover:bg-surface-2 hover:text-danger max-sm:hidden">
                      {t("mail.unsubscribe")}
                    </button>
                  )}
                  <button onClick={() => void run("archive", [s.address])} title={t("news.archiveAll")} className="shrink-0 rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg">
                    <Archive className="size-[18px]" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
