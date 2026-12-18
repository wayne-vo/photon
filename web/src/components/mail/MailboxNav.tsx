import { useMemo, useState, type ReactNode } from "react";
import { NavLink } from "react-router";
import {
  AlertTriangle, Archive, Briefcase, CalendarClock, ChevronDown, ChevronRight, Clock, File, FileText, Flag, Folder, FolderPlus, Home, Inbox,
  Layers, Mail, Paperclip, Receipt, Send, ShieldAlert, Star, Sun, Trash2,
} from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { boxPath, setArea, useArea, useOverview, type Account, type Folder as FolderT } from "@/lib/mail";
import { cn, Segmented } from "@/components/ui";

const ROLE_ICON: Record<string, typeof Inbox> = { inbox: Inbox, sent: Send, drafts: File, archive: Archive, trash: Trash2, junk: ShieldAlert };
const ROLE_KEY: Record<string, MessageKey> = {
  inbox: "mail.box.inbox", sent: "mail.box.sent", drafts: "mail.box.drafts", archive: "mail.box.archive", trash: "mail.box.trash", junk: "mail.box.junk",
};
const ROLE_ORDER = ["inbox", "drafts", "sent", "archive", "junk", "trash"];

function Row({ to, icon: Icon, label, count, color, depth = 0, onNavigate, end = true, trailing }: {
  to: string; icon: typeof Inbox; label: string; count?: number; color?: string; depth?: number; onNavigate?: () => void; end?: boolean; trailing?: ReactNode;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          "group flex h-10 items-center gap-2.5 rounded-xl pr-2.5 text-[14px] font-semibold transition",
          isActive ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
        )
      }
      style={{ paddingLeft: 10 + depth * 14 }}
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

function AccountSection({ account, folders, onNavigate, onNewFolder }: { account: Account; folders: FolderT[]; onNavigate?: () => void; onNewFolder?: (a: Account) => void }) {
  const { t } = useT();
  const storageKey = `photon.nav.${account.id}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== "0";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(storageKey, open ? "0" : "1");
    } catch {
      /* ignore */
    }
  };
  const { roles, rest } = useMemo(() => folderTree(folders), [folders]);
  return (
    <div className="mt-4">
      <div className="group flex items-center gap-1 px-1">
        <button onClick={toggle} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-left">
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: account.color }} />
          <span className="min-w-0 flex-1 truncate text-[12px] font-bold tracking-[0.06em] text-subtle uppercase">{account.label || account.email}</span>
          {account.state === "error" && <AlertTriangle className="size-3.5 shrink-0 text-warning" />}
          {open ? <ChevronDown className="size-3.5 text-subtle" /> : <ChevronRight className="size-3.5 text-subtle" />}
        </button>
        {onNewFolder && account.provider !== "disposable" && (
          <button onClick={() => onNewFolder(account)} title={t("mail.folder.new")} className="rounded-lg p-1 text-subtle opacity-0 transition group-hover:opacity-100 hover:text-fg max-md:opacity-100">
            <FolderPlus className="size-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="mt-1 space-y-0.5">
          {roles.map((f) => (
            <Row key={f.id} to={boxPath(`folder:${f.id}`)} icon={ROLE_ICON[f.role] ?? Folder} label={folderName(f, t)} count={f.role === "inbox" || f.role === "junk" ? f.unread : f.role === "drafts" ? f.total : 0} onNavigate={onNavigate} />
          ))}
          {rest.map((f) => {
            const depth = f.path.split(f.delimiter || "/").length - 1;
            return f.selectable ? (
              <Row key={f.id} to={boxPath(`folder:${f.id}`)} icon={Folder} label={f.name} count={f.unread} depth={depth} onNavigate={onNavigate} />
            ) : (
              <div key={f.id} className="flex h-9 items-center gap-2.5 pr-2 text-[13.5px] font-semibold text-subtle" style={{ paddingLeft: 10 + depth * 14 }}>
                <Folder className="size-[18px]" /> {f.name}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function AreaSwitch({ className }: { className?: string }) {
  const { t } = useT();
  const area = useArea();
  return (
    <Segmented
      className={cn("w-full", className)}
      value={area}
      onChange={setArea}
      options={[
        { value: "all", label: t("mail.area.all"), icon: <Layers className="size-3.5" /> },
        { value: "private", label: t("mail.area.private"), icon: <Home className="size-3.5" /> },
        { value: "work", label: t("mail.area.work"), icon: <Briefcase className="size-3.5" /> },
      ]}
    />
  );
}

export function MailboxNav({ onNavigate, onNewFolder }: { onNavigate?: () => void; onNewFolder?: (a: Account) => void }) {
  const { t } = useT();
  const overview = useOverview();
  const d = overview.data;
  const accounts = d?.accounts.filter((a) => a.enabled) ?? [];
  const smart: { box: string; icon: typeof Inbox; key: MessageKey; count?: number; color?: string }[] = [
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
  return (
    <div>
      <AreaSwitch />
      <div className="mt-3 space-y-0.5">
        {smart.map((s) => (
          <Row key={s.box} to={boxPath(s.box)} icon={s.icon} label={t(s.key)} count={s.count} color={s.color} onNavigate={onNavigate} />
        ))}
        {!!d?.outbox.length && <Row to="/m/outbox" icon={CalendarClock} label={t("mail.box.outbox")} count={d.outbox.length} color="#e5484d" onNavigate={onNavigate} />}
      </div>
      {accounts.map((a) => (
        <AccountSection key={a.id} account={a} folders={d?.folders.filter((f) => f.accountId === a.id) ?? []} onNavigate={onNavigate} onNewFolder={onNewFolder} />
      ))}
    </div>
  );
}
