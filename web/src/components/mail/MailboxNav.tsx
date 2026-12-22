import { useMemo, useState, type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { AppWindow,
  AlertTriangle, Archive, CalendarClock, ChevronDown, ChevronRight, Clock, File, FileText, Flag, Folder, FolderPlus, Inbox,
  Layers, Mail, Shapes, MailOpen, Newspaper, Paperclip, Pencil, Receipt, RefreshCw, Send, Settings, ShieldAlert, Star, Sun, Trash2, Eraser, EyeOff,
} from "lucide-react";
import { openWebmail } from "@/lib/webmail";
import { api } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import {
  accountName, boxPath, DRAG_MIME, expandThreadIds, invalidateMail, scopePath, setScope, undo, useAccounts, useArea, useMailAction, useOverview,
  useScope, type Account, type AreaFilter, type DragMails, type Folder as FolderT,
} from "@/lib/mail";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { useOfflineQueue } from "@/lib/offlineOutbox";
import { useOrderedAccounts } from "@/lib/navLayout";
import { AccountIcon, openIconPicker } from "./AccountIcon";
import { askConfirm, askText } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { cn } from "@/components/ui";

type T = ReturnType<typeof useT>["t"];

/** "Mark all as read" for a list, with undo. */
export async function markBoxRead(qc: QueryClient, t: T, box: string, area: AreaFilter, account?: number | null) {
  try {
    const r = await api<{ count: number; undo: string | null }>("/mail/read-all", { body: { box, area, account: account ?? null } });
    void invalidateMail(qc);
    toast({
      text: r.count ? t("menu.markedRead", { n: r.count }) : t("menu.nothingUnread"),
      action: r.undo ? { label: t("mail.undo"), run: async () => { await undo(r.undo!); void invalidateMail(qc); } } : undefined,
    });
  } catch (e) {
    toast({ text: errorMessage(t, e), tone: "danger" });
  }
}

export async function refresh(qc: QueryClient, t: T, body: { accountId?: number; folderId?: number }) {
  await api("/mail/sync", { body }).catch(() => undefined);
  window.setTimeout(() => void invalidateMail(qc), 1500);
  toast({ text: t("mail.checking"), ms: 2000 });
}

/** Rename a mailbox (its label); empty = back to the automatic name. */
export async function renameAccount(qc: QueryClient, t: T, a: Account, all?: Account[]) {
  const v = await askText({ title: t("menu.renameMailbox"), label: t("mailboxes.label"), value: a.label || accountName(a, all), placeholder: accountName({ ...a, label: "" }, all) });
  if (v === null) return;
  await api(`/mail/accounts/${a.id}`, { method: "PATCH", body: { label: v } }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
  void qc.invalidateQueries({ queryKey: ["mail"] });
}

const ROLE_ICON: Record<string, typeof Inbox> = { inbox: Inbox, sent: Send, drafts: File, archive: Archive, trash: Trash2, junk: ShieldAlert };
const ROLE_KEY: Record<string, MessageKey> = {
  inbox: "mail.box.inbox", sent: "mail.box.sent", drafts: "mail.box.drafts", archive: "mail.box.archive", trash: "mail.box.trash", junk: "mail.box.junk",
};
const ROLE_ORDER = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

function Row({ to, icon: Icon, label, count, color, depth = 0, onNavigate, end = true, trailing, menu, onDropMails }: {
  to: string; icon: typeof Inbox; label: string; count?: number; color?: string; depth?: number; onNavigate?: () => void; end?: boolean; trailing?: ReactNode;
  menu?: () => MenuItem[];
  /** Mails dragged from the list land here. */
  onDropMails?: (d: DragMails) => void;
}) {
  const ctx = menu ? contextMenu(menu) : undefined;
  const [over, setOver] = useState(false);
  const accepts = (e: React.DragEvent) => !!onDropMails && e.dataTransfer.types.includes(DRAG_MIME);
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onNavigate}
      {...ctx}
      data-drop={onDropMails ? "" : undefined}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        try {
          onDropMails!(JSON.parse(e.dataTransfer.getData(DRAG_MIME)) as DragMails);
        } catch {
          /* not ours */
        }
      }}
      className={({ isActive }) =>
        cn(
          "group flex h-10 items-center gap-2.5 rounded-xl pr-2.5 text-[14px] font-semibold transition",
          isActive ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
          over && "bg-accent-soft text-fg ring-2 ring-accent",
        )
      }
      style={{ paddingLeft: 10 + depth * 14, ...ctx?.style }}
    >
      {({ isActive }) => (
        <>
          <Icon className={cn("size-[18px] shrink-0", isActive && "text-accent")} style={color && !isActive ? { color } : undefined} strokeWidth={2.1} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {trailing}
          {!!count && <span className={cn("text-[12.5px] tabular-nums", isActive ? "text-accent" : "text-subtle")}>{count}</span>}
        </>
      )}
    </NavLink>
  );
}

function folderTree(folders: FolderT[]) {
  const roles = ROLE_ORDER.map((r) => folders.find((f) => f.role === r)).filter((f): f is FolderT => !!f);
  const rest = folders
    .filter((f) => !ROLE_ORDER.includes(f.role) && !["all", "flagged", "important"].includes(f.role) && f.path.toUpperCase() !== "INBOX")
    .sort((a, b) => a.path.localeCompare(b.path));
  return { roles, rest };
}

export function folderName(f: FolderT, t: (k: MessageKey) => string) {
  return ROLE_KEY[f.role] ? t(ROLE_KEY[f.role]) : f.name;
}

/** Right-click menu of a mailbox (mailbox column and app sidebar). */
export function accountMenuItems({ qc, t, navigate, account, all, onNewFolder }: {
  qc: QueryClient; t: T; navigate: (to: string) => void; account: Account; all?: Account[]; onNewFolder?: (a: Account) => void;
}): MenuItem[] {
  const name = accountName(account, all);
  return [
    ...(account.provider === "outlookweb" ? [{ label: t("webmail.open"), icon: <AppWindow />, onClick: () => openWebmail({ accountId: account.id, email: account.email }) }] : []),
    { label: t("common.refresh"), icon: <RefreshCw />, onClick: () => void refresh(qc, t, { accountId: account.id }) },
    { label: t("menu.markAllRead"), icon: <MailOpen />, onClick: () => void markBoxRead(qc, t, `inbox:${account.id}`, "all") },
    { label: t("common.rename"), icon: <Pencil />, separator: true, onClick: () => void renameAccount(qc, t, account, all) },
    { label: t("accountIcon.change"), icon: <Shapes />, onClick: () => openIconPicker(account) },
    ...(onNewFolder ? [{ label: t("mail.folder.new"), icon: <FolderPlus />, onClick: () => onNewFolder(account) }] : []),
    { label: t("menu.mailboxSettings"), icon: <Settings />, separator: true, onClick: () => navigate(`/settings/mailboxes?edit=${account.id}`) },
    {
      label: t("menu.disableMailbox"),
      icon: <EyeOff />,
      onClick: async () => {
        if (!(await askConfirm({ title: t("menu.disableMailbox"), text: t("menu.disableMailboxText", { name }), confirm: t("menu.disable") }))) return;
        await api(`/mail/accounts/${account.id}`, { method: "PATCH", body: { enabled: false } });
        void qc.invalidateQueries({ queryKey: ["mail"] });
      },
    },
  ];
}

/** Phones (no app sidebar): the mailboxes as chips above the folders – tap one to show only that mailbox. */
function ScopeChips({ accounts, scope, onNavigate }: { accounts: Account[]; scope: number | null; onNavigate?: () => void }) {
  const { t } = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const unread = useOverview().data?.unreadByAccount ?? {};
  if (accounts.length < 2) return null;
  const pick = (s: number | "all") => {
    navigate(scopePath(s), { replace: true });
    setScope(s);
    onNavigate?.();
  };
  const chip = (active: boolean) =>
    cn("press inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[14px] font-semibold transition", active ? "border-accent bg-accent-soft text-fg" : "border-line text-muted");
  return (
    <div className="no-scrollbar -mx-1 mb-4 flex gap-2 overflow-x-auto px-1 md:hidden">
      {accounts.map((a) => (
        <button key={a.id} onClick={() => pick(a.id)} className={chip(scope === a.id)} {...contextMenu(() => accountMenuItems({ qc, t, navigate, account: a, all: accounts }))}>
          <AccountIcon account={a} className="size-4" />
          {accountName(a, accounts)}
          {!!unread[a.id] && <span className="text-[12.5px] text-subtle tabular-nums">{unread[a.id]}</span>}
        </button>
      ))}
      <button onClick={() => pick("all")} className={chip(scope === null)}>
        <Layers className="size-4" /> {t("mail.allMailboxes")}
      </button>
    </div>
  );
}

function AccountSection({ account, folders, onNavigate, onNewFolder, solo }: {
  account: Account; folders: FolderT[]; onNavigate?: () => void; onNewFolder?: (a: Account) => void;
  /** The only mailbox shown (picked in the sidebar): no folding, folders always visible. */
  solo?: boolean;
}) {
  const { t } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accounts = useAccounts();
  const storageKey = `photon.nav.${account.id}`;
  const [openStored, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== "0";
    } catch {
      return true;
    }
  });
  const open = solo || openStored;
  const toggle = () => {
    if (solo) return;
    setOpen(!open);
    try {
      localStorage.setItem(storageKey, open ? "0" : "1");
    } catch {
      /* ignore */
    }
  };
  const { roles, rest } = useMemo(() => folderTree(folders), [folders]);
  const canFolders = account.provider !== "disposable" && account.provider !== "outlookweb";
  const name = accountName(account, accounts.data);
  const action = useMailAction();
  /** Dropped mails move into the folder (only mails of this mailbox; IMAP can't move between accounts). */
  const dropInto = (f: FolderT) => async (d: DragMails) => {
    const all = await expandThreadIds(d.rows, d.threads);
    const ids = [...all].filter(([, acc]) => acc === account.id).map(([id]) => id);
    if (!ids.length) return toast({ text: t("dnd.otherMailbox"), tone: "danger" });
    try {
      const r = await action.mutateAsync({ ids, action: "move", target: f.id });
      toast({
        text: ids.length < all.size ? t("dnd.movedSome", { n: ids.length, folder: folderName(f, t) }) : t("dnd.moved", { n: ids.length, folder: folderName(f, t) }),
        action: r.undo ? { label: t("mail.undo"), run: async () => { await undo(r.undo!); void invalidateMail(qc); } } : undefined,
      });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };

  const accountMenu = (): MenuItem[] => {
    const items = accountMenuItems({ qc, t, navigate, account, all: accounts.data, onNewFolder: canFolders ? onNewFolder : undefined });
    if (solo) return items;
    items.splice(items.length - 2, 0, { label: open ? t("menu.collapse") : t("menu.expand"), icon: open ? <ChevronRight /> : <ChevronDown />, onClick: toggle });
    return items;
  };

  const folderMenu = (f: FolderT): MenuItem[] => {
    const own = !f.role || f.role === "";
    const box = `folder:${f.id}`;
    return [
      { label: t("menu.markAllRead"), icon: <MailOpen />, disabled: !f.unread, onClick: () => void markBoxRead(qc, t, box, "all") },
      { label: t("common.refresh"), icon: <RefreshCw />, onClick: () => void refresh(qc, t, { folderId: f.id }) },
      ...(canFolders
        ? [
            { label: t("menu.newSubfolder"), icon: <FolderPlus />, separator: true, onClick: () => onNewFolder?.(account) },
            ...(own
              ? [
                  {
                    label: t("common.rename"),
                    icon: <Pencil />,
                    onClick: async () => {
                      const v = await askText({ title: t("menu.renameFolder"), label: t("mail.folder.name"), value: f.name });
                      if (!v || v === f.name) return;
                      await api(`/mail/folders/${f.id}`, { method: "PATCH", body: { name: v } }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
                      void invalidateMail(qc);
                    },
                  },
                  {
                    label: t("menu.deleteFolder"),
                    icon: <Trash2 />,
                    danger: true,
                    onClick: async () => {
                      if (!(await askConfirm({ title: t("menu.deleteFolder"), text: t("menu.deleteFolderText", { name: f.name }), confirm: t("common.delete"), danger: true }))) return;
                      await api(`/mail/folders/${f.id}`, { method: "DELETE" }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
                      void invalidateMail(qc);
                    },
                  } as MenuItem,
                ]
              : []),
          ]
        : []),
      ...(f.role === "trash" || f.role === "junk"
        ? [
            {
              label: t("menu.emptyFolder"),
              icon: <Eraser />,
              danger: true,
              separator: true,
              disabled: !f.total,
              onClick: async () => {
                if (!(await askConfirm({ title: t("menu.emptyFolder"), text: t("menu.emptyFolderText", { name: folderName(f, t) }), confirm: t("menu.emptyFolder"), danger: true }))) return;
                await api(`/mail/folders/${f.id}/empty`, { method: "POST" }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
                void invalidateMail(qc);
              },
            } as MenuItem,
          ]
        : []),
    ];
  };

  const headCtx = contextMenu(accountMenu);
  return (
    <div className={solo ? "" : "mt-4"}>
      {/* With one mailbox picked, the sidebar already says which one: no heading, the folders start right away. */}
      {!solo && <div className="group flex items-center gap-1 px-1" {...headCtx}>
        <button onClick={toggle} title={account.email} className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left", solo && "cursor-default")}>
          <AccountIcon account={account} className="size-4 text-muted" />
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-bold text-muted">{name}</span>
          {account.state === "error" && <AlertTriangle className="size-3.5 shrink-0 text-warning" />}
          {!solo && (open ? <ChevronDown className="size-3.5 text-subtle" /> : <ChevronRight className="size-3.5 text-subtle" />)}
        </button>
        {onNewFolder && canFolders && (
          <button onClick={() => onNewFolder(account)} title={t("mail.folder.new")} className="rounded-lg p-1 text-subtle opacity-0 transition group-hover:opacity-100 hover:text-fg max-md:opacity-100">
            <FolderPlus className="size-3.5" />
          </button>
        )}
      </div>}
      {solo && account.state === "error" && (
        <div className="mb-1 flex items-center gap-2 px-2.5 py-1 text-[13px] font-semibold text-warning" {...headCtx}>
          <AlertTriangle className="size-3.5 shrink-0" /> <span className="truncate">{account.error || name}</span>
        </div>
      )}
      {open && (
        <div className={cn("space-y-0.5", !solo && "mt-1")}>
          {roles.map((f) => (
            <Row key={f.id} to={boxPath(`folder:${f.id}`)} icon={ROLE_ICON[f.role] ?? Folder} label={folderName(f, t)} count={f.role === "inbox" || f.role === "junk" ? f.unread : f.role === "drafts" ? f.total : 0} onNavigate={onNavigate} menu={() => folderMenu(f)} onDropMails={f.role === "drafts" || f.role === "sent" ? undefined : dropInto(f)} />
          ))}
          {rest.map((f) => {
            const depth = f.path.split(f.delimiter || "/").length - 1;
            return f.selectable ? (
              <Row key={f.id} to={boxPath(`folder:${f.id}`)} icon={Folder} label={f.name} count={f.unread} depth={depth} onNavigate={onNavigate} menu={() => folderMenu(f)} onDropMails={dropInto(f)} />
            ) : (
              <div key={f.id} className="flex h-9 items-center gap-2.5 pr-2 text-[13.5px] font-semibold text-subtle" style={{ paddingLeft: 10 + depth * 14 }}>
                <Folder className="size-[18px]" /> {f.name}
              </div>
            );
          })}
          {solo && onNewFolder && canFolders && (
            <button onClick={() => onNewFolder(account)} className="flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-[13.5px] font-semibold text-subtle hover:bg-surface-2 hover:text-fg">
              <FolderPlus className="size-[18px]" /> {t("mail.folder.new")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function MailboxNav({ onNavigate, onNewFolder }: { onNavigate?: () => void; onNewFolder?: (a: Account) => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const area = useArea();
  const overview = useOverview();
  const action = useMailAction();
  const queued = useOfflineQueue();
  const flagDropped = async (d: DragMails) => {
    const ids = [...(await expandThreadIds(d.rows, d.threads)).keys()];
    await action.mutateAsync({ ids, action: "flag" }).catch(() => undefined);
    toast({ text: t("mail.done.flagged") });
  };
  const d = overview.data;
  const accounts = useOrderedAccounts(d?.accounts.filter((a) => a.enabled) ?? []);
  // One mailbox picked in the sidebar: only its folders, and the overview boxes count only its mails.
  const scope = useScope();
  const scoped = scope ? accounts.find((a) => a.id === scope) : undefined;
  // The overview (All inboxes, Today, Unread, …) folds away for people who only look at one mailbox.
  const [smartOpen, setSmartOpen] = useState(() => {
    try {
      return localStorage.getItem("photon.nav.smart") !== "0";
    } catch {
      return true;
    }
  });
  const toggleSmart = () => {
    setSmartOpen(!smartOpen);
    try {
      localStorage.setItem("photon.nav.smart", smartOpen ? "0" : "1");
    } catch {
      /* ignore */
    }
  };
  const allSmart: { box: string; icon: typeof Inbox; key: MessageKey; count?: number; color?: string }[] = [
    { box: "inbox", icon: Inbox, key: "mail.box.allInboxes", count: d?.counts.inbox, color: "var(--accent)" },
    { box: "today", icon: Sun, key: "mail.box.today", count: d?.counts.today, color: "#f59e0b" },
    { box: "unread", icon: Mail, key: "mail.box.unread", color: "#3b82f6" },
    { box: "vip", icon: Star, key: "mail.box.vip", count: d?.counts.vip, color: "#eab308" },
    { box: "flagged", icon: Flag, key: "mail.box.flagged", count: d?.counts.flagged, color: "#f97316" },
    { box: "snoozed", icon: Clock, key: "mail.box.snoozed", count: d?.counts.snoozed, color: "#0d9488" },
    { box: "invoices", icon: Receipt, key: "mail.box.invoices", color: "#18a058" },
    { box: "attachments", icon: Paperclip, key: "mail.box.attachments", color: "#64748b" },
    { box: "drafts", icon: FileText, key: "mail.box.drafts", count: d?.counts.drafts, color: "#8b5cf6" },
    { box: "sent", icon: Send, key: "mail.box.sent", color: "#0ea5e9" },
  ];
  // Inbox, drafts and sent are the mailbox's own folders when one is picked.
  const smart = scoped ? allSmart.filter((s) => !["inbox", "drafts", "sent"].includes(s.box)) : allSmart;
  const acc = scoped?.id ?? null;
  const smartCtx = contextMenu(() => [
    { label: smartOpen ? t("menu.collapse") : t("menu.expand"), icon: smartOpen ? <ChevronRight /> : <ChevronDown />, onClick: toggleSmart },
    { label: t("menu.markAllRead"), icon: <MailOpen />, onClick: () => void markBoxRead(qc, t, "inbox", area, acc) },
    { label: t("common.refresh"), icon: <RefreshCw />, onClick: () => void refresh(qc, t, {}) },
  ]);
  const smartCount = scoped ? (d?.counts.today ?? 0) : (d?.counts.inbox ?? 0);
  return (
    <div>
      <ScopeChips accounts={accounts} scope={scoped ? scoped.id : null} onNavigate={onNavigate} />
      {scoped && (
        <div className="mb-4">
          <AccountSection account={scoped} folders={d?.folders.filter((f) => f.accountId === scoped.id) ?? []} onNavigate={onNavigate} onNewFolder={onNewFolder} solo />
        </div>
      )}
      <div className="flex items-center gap-1 px-1" {...smartCtx}>
        <button onClick={toggleSmart} aria-expanded={smartOpen} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left">
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-bold text-muted">{t("mail.smartBoxes")}</span>
          {!smartOpen && !!smartCount && <span className="text-[12.5px] text-subtle tabular-nums">{smartCount}</span>}
          {smartOpen ? <ChevronDown className="size-3.5 text-subtle" /> : <ChevronRight className="size-3.5 text-subtle" />}
        </button>
        {/* Lines the chevron up with the mailbox headers, which carry a "new folder" button there. */}
        {onNewFolder && <span className="w-[22px] shrink-0" />}
      </div>
      {/* Folds with a glide: the grid row animates from 0fr to 1fr. */}
      <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease-glide)]", smartOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")} inert={!smartOpen}>
      <div className="mt-1 min-h-0 space-y-0.5 overflow-hidden">
        {smart.map((s) => (
          <Row
            key={s.box}
            to={boxPath(s.box)}
            icon={s.icon}
            label={t(s.key)}
            count={s.count}
            color={s.color}
            onNavigate={onNavigate}
            onDropMails={s.box === "flagged" ? (d) => void flagDropped(d) : undefined}
            menu={() => [
              ...(["drafts", "sent"].includes(s.box) ? [] : [{ label: t("menu.markAllRead"), icon: <MailOpen />, onClick: () => void markBoxRead(qc, t, s.box, area, acc) }]),
              { label: t("common.refresh"), icon: <RefreshCw />, onClick: () => void refresh(qc, t, {}) },
            ]}
          />
        ))}
        {(!!d?.outbox.length || queued.length > 0) && (
          <Row to="/m/outbox" icon={CalendarClock} label={t("mail.box.outbox")} count={(d?.outbox.length ?? 0) + queued.length} color="#e5484d" onNavigate={onNavigate} />
        )}
        <Row to="/newsletters" icon={Newspaper} label={t("news.title")} color="#0d9488" onNavigate={onNavigate} end={false} />
      </div>
      </div>
      {!scoped && accounts.map((a) => (
        <AccountSection key={a.id} account={a} folders={d?.folders.filter((f) => f.accountId === a.id) ?? []} onNavigate={onNavigate} onNewFolder={onNewFolder} />
      ))}
    </div>
  );
}
