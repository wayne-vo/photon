import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, ChevronRight, ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, EyeOff, Layers, LogOut, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Settings, SlidersHorizontal, WifiOff } from "lucide-react";
import { closeDialog, useDialog } from "@/lib/dialogs";
import { usePref } from "@/lib/prefs";
import { api, useMe } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { accountName, scopePath, setScope, useMailEvents, useOverview, useResolveScope, useScope, useScopeRaw, type MailScope } from "@/lib/mail";
import { useNavLayout } from "@/lib/navLayout";
import { accountMenuItems } from "./mail/MailboxNav";
import { AccountIcon, IconPickerHost } from "./mail/AccountIcon";
import { contextMenu, type MenuItem } from "./Menu";
import { trackVisibility } from "@/lib/push";
import { Composer } from "./mail/Composer";
import { Toaster, toast } from "./Toast";
import { MenuHost } from "./Menu";
import { PromptHost } from "./Prompt";
import { SenderCardHost } from "./mail/SenderCard";
import { flushOffline } from "@/lib/offlineOutbox";
import { setPersonExtras } from "./mail/Reader";
import { UserPlus } from "lucide-react";
import type { ContactSummary } from "@/lib/dav";
import { usePaperlessRequest } from "@/lib/paperless";
import { useViewer } from "@/lib/viewer";
import { useWebmailRequest } from "@/lib/webmail";
import { cn } from "./ui";
import { ErrorBoundary } from "./ErrorBoundary";


const AttachmentViewer = lazy(() => import("@/components/mail/AttachmentViewer").then((m) => ({ default: m.AttachmentViewer })));
const PaperlessHost = lazy(() => import("@/components/Paperless").then((m) => ({ default: m.PaperlessHost })));
const WebmailHost = lazy(() => import("@/components/mail/WebmailView").then((m) => ({ default: m.WebmailHost })));
const EventDialog = lazy(() => import("@/pages/calendar/EventDialog").then((m) => ({ default: m.EventDialog })));
const TaskDialog = lazy(() => import("@/pages/tasks/TaskDialog").then((m) => ({ default: m.TaskDialog })));

/** "Send to Paperless": the dialog's code loads only when it is opened. */
function PaperlessGate() {
  const r = usePaperlessRequest();
  if (!r) return null;
  return (
    <Suspense fallback={null}>
      <PaperlessHost />
    </Suspense>
  );
}

/** Outlook.com in the browser on the server: loads only when opened. */
function WebmailGate() {
  if (!useWebmailRequest()) return null;
  return (
    <Suspense fallback={null}>
      <WebmailHost />
    </Suspense>
  );
}

/** Photon's own file viewer (attachments, mail as PDF): loads only when opened. */
function ViewerGate() {
  const f = useViewer();
  if (!f) return null;
  return (
    <Suspense fallback={null}>
      <AttachmentViewer key={f.url} f={f} />
    </Suspense>
  );
}

/** Dialogs any page can open: new event / task (e.g. from a mail). */
function DialogHost() {
  const d = useDialog();
  if (!d) return null;
  return (
    <Suspense fallback={null}>
      {d.kind === "event" ? (
        <EventDialog key={JSON.stringify(d.target).slice(0, 80)} target={d.target} onClose={closeDialog} />
      ) : (
        <TaskDialog key={JSON.stringify(d.target).slice(0, 80)} target={d.target} onClose={closeDialog} />
      )}
    </Suspense>
  );
}

export function Logo({ className }: { className?: string }) {
  return <img src="/icons/favicon.svg" alt="" className={cn("size-8 rounded-[10px]", className)} />;
}

/** Profile picture, or initials on the accent gradient. */
export function Avatar({ name, userId, version, className }: { name: string; userId?: string; version?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  if (userId && version && !failed) {
    return (
      <img
        src={avatarUrl(userId, version)}
        alt=""
        onError={() => setFailed(true)}
        className={cn("inline-block size-9 shrink-0 rounded-full bg-surface-2 object-cover", className)}
      />
    );
  }
  return (
    <span className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-gradient text-[13px] font-bold text-white", className)}>
      {initials || "?"}
    </span>
  );
}

export const avatarUrl = (userId: string, version: number) => `/api/avatars/${encodeURIComponent(userId)}?v=${version}`;

/** The signed-in user's picture. */
export function MyAvatar({ className }: { className?: string }) {
  const { user } = useMe();
  return <Avatar name={user.displayName} userId={user.id} version={user.avatar} className={className} />;
}

export function useLogout() {
  const qc = useQueryClient();
  return async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    // Cached lists and thumbnails belong to this account.
    navigator.serviceWorker?.controller?.postMessage("clear");
    qc.clear();
    await qc.invalidateQueries({ queryKey: ["status"] });
  };
}

/** Collapsed app sidebar (icons only) – a per-device choice, so it lives in localStorage. */
const SIDE_KEY = "photon.sidebar.collapsed";
const sideListeners = new Set<() => void>();
function useSidebarCollapsed(): [boolean, (v: boolean) => void] {
  const v = useSyncExternalStore(
    (l) => {
      sideListeners.add(l);
      return () => sideListeners.delete(l);
    },
    () => {
      try {
        return localStorage.getItem(SIDE_KEY) === "1";
      } catch {
        return false;
      }
    },
  );
  return [
    v,
    (next) => {
      try {
        localStorage.setItem(SIDE_KEY, next ? "1" : "0");
      } catch {
        /* private mode */
      }
      sideListeners.forEach((l) => l());
    },
  ];
}

/** Right-click entries every sidebar entry shares: move it, hide it, open the layout settings. */
function useEntryMenu() {
  const { t } = useT();
  const navigate = useNavigate();
  const layout = useNavLayout();
  return (key: string): MenuItem[] => {
    const vis = layout.siblings(key);
    const i = vis.indexOf(key);
    return [
      { label: t("navLayout.up"), icon: <ArrowUp />, separator: true, disabled: i <= 0, onClick: () => layout.move(key, -1) },
      { label: t("navLayout.down"), icon: <ArrowDown />, disabled: i < 0 || i >= vis.length - 1, onClick: () => layout.move(key, 1) },
      { label: t("navLayout.top"), icon: <ArrowUpToLine />, disabled: i <= 0, onClick: () => layout.toFirst(key) },
      { label: t("navLayout.bottom"), icon: <ArrowDownToLine />, disabled: i < 0 || i >= vis.length - 1, onClick: () => layout.toLast(key) },
      { label: t("navLayout.hide"), icon: <EyeOff />, onClick: () => layout.setHidden(key, true) },
      { label: t("navLayout.customise"), icon: <SlidersHorizontal />, separator: true, onClick: () => navigate("/settings/navigation") },
    ];
  };
}

/** Whether the mailboxes under "Mail" are unfolded (per device). */
function useMailGroupOpen(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("photon.nav.mailOpen") !== "0";
    } catch {
      return true;
    }
  });
  return [
    open,
    () =>
      setOpen((o) => {
        try {
          localStorage.setItem("photon.nav.mailOpen", o ? "0" : "1");
        } catch {
          /* ignore */
        }
        return !o;
      }),
  ];
}

/** Opens a mailbox in the mail area, at the list it showed last. */
function usePickScope() {
  const navigate = useNavigate();
  return (s: MailScope) => {
    navigate(scopePath(s), { replace: true });
    setScope(s);
  };
}

function Sidebar() {
  const { t } = useT();
  const { pathname } = useLocation();
  const inMail = pathname === "/" || pathname.startsWith("/m/");
  const navigate = useNavigate();
  const scopeRaw = useScopeRaw();
  const scope = useScope();
  const qc = useQueryClient();
  const layout = useNavLayout();
  const entryMenu = useEntryMenu();
  const pickScope = usePickScope();
  const overview = useOverview();
  const accounts = (overview.data?.accounts ?? []).filter((a) => a.enabled);
  const unread = overview.data?.unreadByAccount ?? {};
  const boxes = layout.boxes;
  const unreadTotal = Object.values(unread).reduce((x, y) => x + y, 0);
  const [mailOpen, toggleMail] = useMailGroupOpen();
  const { user } = useMe();
  const logout = useLogout();
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  // Below lg the bar is always narrow; from lg on it follows the user's choice.
  const wide = !collapsed;
  const label = wide ? "hidden lg:inline" : "hidden";
  const item = (active: boolean) =>
    cn(
      "group flex h-11 items-center gap-3 rounded-xl px-3 text-[14.5px] font-semibold transition justify-center",
      wide && "lg:justify-start",
      active ? "bg-side-active text-side-active-fg" : "text-side-fg hover:bg-side-hover hover:text-white",
    );
  return (
    <aside
      className={cn(
        "fixed inset-y-0 left-0 z-30 hidden w-[76px] flex-col border-r border-side-line bg-side pt-top text-white transition-[width] duration-200 select-none [-webkit-touch-callout:none] [-webkit-user-select:none] md:flex",
        wide && "lg:w-[248px]",
      )}
    >
      <div className={cn("mt-2 flex h-16 shrink-0 items-center gap-2.5 px-5", wide ? "lg:px-5" : "justify-center px-0")}>
        <img src="/icons/logo-white.svg" alt="" className="size-8 shrink-0" />
        <span className={cn("flex-1 font-display text-[18px] font-extrabold tracking-tight text-white", label)}>Photon</span>
      </div>
      <nav className="no-scrollbar mt-2 flex-1 overflow-y-auto px-3 pb-3">
        <div className="space-y-1">
          {layout.pages.map((e) => {
            if (e.kind !== "page") return null;
            const { to, label: key, icon: Icon, end } = e.page;
            if (to === "/" && boxes.length) {
              // "Mail" is the folder of the mailboxes: it opens the mail area, and folds its mailboxes away.
              const lit = inMail && !mailOpen;
              return (
                <div key={e.key}>
                  <button
                    onClick={() => {
                      if (!inMail) {
                        navigate(scopePath(scopeRaw), { replace: true });
                        if (!mailOpen) toggleMail();
                      } else toggleMail();
                    }}
                    title={t(key)}
                    aria-expanded={mailOpen}
                    className={cn(item(lit), "w-full", inMail && !lit && "text-white")}
                    {...contextMenu(() => [
                      { label: mailOpen ? t("menu.collapse") : t("menu.expand"), icon: mailOpen ? <ChevronRight /> : <ChevronDown />, onClick: toggleMail },
                      ...entryMenu(e.key),
                    ])}
                  >
                    <span className="relative inline-flex">
                      <Icon className="size-[20px] shrink-0" strokeWidth={2.1} />
                      {!mailOpen && !!unreadTotal && <span className={cn("absolute -top-1 -right-1.5 size-2 rounded-full bg-accent ring-2 ring-side", wide && "lg:hidden")} />}
                    </span>
                    <span className={cn("flex-1 text-left", label)}>{t(key)}</span>
                    {!mailOpen && !!unreadTotal && <span className={cn("text-[12.5px] tabular-nums opacity-80", wide ? "hidden lg:inline" : "hidden")}>{unreadTotal}</span>}
                    <ChevronDown className={cn("size-4 shrink-0 opacity-60 transition-transform duration-300", !mailOpen && "-rotate-90", wide ? "hidden lg:inline" : "hidden")} />
                  </button>
                  {/* Folds with a glide: the grid row animates from 0fr to 1fr. */}
                  <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease-glide)]", mailOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")} inert={!mailOpen}>
                    <div className="min-h-0 overflow-hidden">
                      <div className={cn("mt-1 space-y-0.5 rounded-xl bg-white/[0.04] py-1", wide && "lg:ml-[21px] lg:rounded-none lg:border-l lg:border-side-line lg:bg-transparent lg:py-0 lg:pl-2")}>
                        {boxes.map((b) => {
                          if (b.kind === "account") {
                            const a = b.account;
                            const active = inMail && scope === a.id;
                            const name = accountName(a, accounts);
                            return (
                              <button
                                key={b.key}
                                onClick={() => pickScope(a.id)}
                                title={`${name} · ${a.email}`}
                                aria-current={active ? "true" : undefined}
                                className={cn(item(active), "h-10 w-full", wide && "lg:px-2.5")}
                                {...contextMenu(() => [...accountMenuItems({ qc, t, navigate, account: a, all: accounts }), ...entryMenu(b.key)])}
                              >
                                <span className="relative inline-flex size-[20px] shrink-0 items-center justify-center">
                                  <AccountIcon account={a} className="size-[18px]" />
                                  {!!unread[a.id] && <span className={cn("absolute -top-1 -right-1.5 size-2 rounded-full bg-accent ring-2 ring-side", wide && "lg:hidden")} />}
                                </span>
                                <span className={cn("min-w-0 flex-1 truncate text-left text-[14px]", label)}>{name}</span>
                                {a.state === "error" && <AlertTriangle className={cn("size-3.5 shrink-0 text-warning", wide ? "hidden lg:inline" : "hidden")} />}
                                {!!unread[a.id] && <span className={cn("text-[12.5px] tabular-nums opacity-80", wide ? "hidden lg:inline" : "hidden")}>{unread[a.id]}</span>}
                              </button>
                            );
                          }
                          const active = inMail && scope === null;
                          return (
                            <button key="all" onClick={() => pickScope("all")} title={t("mail.allMailboxes")} aria-current={active ? "true" : undefined} className={cn(item(active), "h-10 w-full", wide && "lg:px-2.5")} {...contextMenu(() => entryMenu("all"))}>
                              <Layers className="size-[18px] shrink-0" strokeWidth={2.1} />
                              <span className={cn("min-w-0 flex-1 truncate text-left text-[14px]", label)}>{t("mail.allMailboxes")}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            }
            return (
              <NavLink
                key={e.key}
                to={to}
                end={end}
                replace
                title={t(key)}
                // "Mail" (without mailboxes listed) opens the picked mailbox where it was left.
                onClick={to === "/" ? (ev) => { ev.preventDefault(); navigate(scopePath(scopeRaw), { replace: true }); } : undefined}
                className={({ isActive }) => item(to === "/" ? inMail : isActive)}
                {...contextMenu(() => entryMenu(e.key))}
              >
                <Icon className="size-[20px] shrink-0" strokeWidth={2.1} />
                <span className={label}>{t(key)}</span>
              </NavLink>
            );
          })}
        </div>
      </nav>
      <div className="space-y-1 border-t border-side-line px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {/* Fold / unfold the bar – a fixed place right above the settings (only from lg on; below it is always narrow). */}
        <button
          onClick={() => setCollapsed(!collapsed)}
          title={collapsed ? t("nav.expand") : t("nav.collapse")}
          className={cn(item(false), "hidden w-full lg:flex")}
        >
          {collapsed ? <PanelLeftOpen className="size-[20px] shrink-0" strokeWidth={2.1} /> : <PanelLeftClose className="size-[20px] shrink-0" strokeWidth={2.1} />}
          <span className={cn("text-left", label)}>{collapsed ? t("nav.expand") : t("nav.collapse")}</span>
        </button>
        <NavLink to="/settings" title={t("nav.settings")} className={({ isActive }) => item(isActive)}>
          <Settings className="size-[20px] shrink-0" strokeWidth={2.1} />
          <span className={label}>{t("nav.settings")}</span>
        </NavLink>
        <div className={cn("flex items-center gap-3 rounded-xl px-1.5 py-1.5 justify-center", wide && "lg:justify-start lg:px-2")}>
          <NavLink to="/settings/profile" title={t("settings.profile")} className="shrink-0 rounded-full ring-2 ring-white/10">
            <MyAvatar />
          </NavLink>
          <div className={cn("min-w-0 flex-1", wide ? "hidden lg:block" : "hidden")}>
            <div className="truncate text-[13.5px] font-semibold text-white">{user.displayName}</div>
            <div className="truncate text-[12px] text-side-fg">@{user.username}</div>
          </div>
          <button onClick={logout} title={t("nav.logout")} className={cn("rounded-lg p-2 text-side-fg hover:bg-side-hover hover:text-white", wide ? "hidden lg:inline-flex" : "hidden")}>
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}

function TabBar() {
  const { t } = useT();
  const { pathname } = useLocation();
  const inMail = pathname === "/" || pathname.startsWith("/m/") || pathname === "/mailboxes";
  const navigate = useNavigate();
  const scopeRaw = useScopeRaw();
  const scope = useScope();
  const layout = useNavLayout();
  const pickScope = usePickScope();
  const accounts = (useOverview().data?.accounts ?? []).filter((a) => a.enabled);
  const picked = scope ? accounts.find((a) => a.id === scope) : undefined;
  const cls = (active: boolean) =>
    cn("flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10.5px] font-semibold transition", active ? "text-accent" : "text-subtle active:text-fg");
  // Long press on the mail tab: switch mailbox.
  const mailMenu = (): MenuItem[] => [
    ...layout.boxes.map((b) =>
      b.kind === "account"
        ? { label: accountName(b.account, accounts), icon: <AccountIcon account={b.account} />, onClick: () => pickScope(b.account.id) }
        : { label: t("mail.allMailboxes"), icon: <Layers />, onClick: () => pickScope("all") },
    ),
  ];
  const tabs = layout.tabs.map((e) => {
    if (e.kind !== "page") return null;
    const { to, label: key, icon: Icon, end } = e.page;
    const isMail = to === "/";
    return (
      <NavLink
        key={e.key}
        to={to}
        end={end}
        // Sections are tabs, not steps: switching doesn't add a history entry, so "back" (and the
        // iOS edge swipe) never jumps between them – on the mail list the edge swipe opens the mailboxes.
        replace
        onClick={isMail ? (ev) => { ev.preventDefault(); navigate(scopePath(scopeRaw), { replace: true }); } : undefined}
        className={({ isActive }) => cls(isMail ? inMail : isActive)}
        {...(isMail && layout.boxes.length > 1 ? contextMenu(mailMenu, { above: "#tabbar" }) : {})}
      >
        {({ isActive }) => {
          const on = isMail ? inMail : isActive;
          return (
            <>
              {/* The mail tab is the picked mailbox: its symbol and name ("iCloud"). */}
              <span key={String(on)} className={cn("press inline-flex", on && "animate-pop")}>
                {isMail && picked ? <AccountIcon account={picked} className="size-[24px]" strokeWidth={2} /> : <Icon className="size-[24px]" strokeWidth={2} />}
              </span>
              <span className="max-w-full truncate px-0.5">{isMail && picked ? accountName(picked, accounts) : t(key)}</span>
            </>
          );
        }}
      </NavLink>
    );
  });
  return (
    <nav id="tabbar" className="fixed inset-x-0 bottom-0 z-30 border-t border-line glass pb-[max(0.35rem,env(safe-area-inset-bottom))] select-none [-webkit-touch-callout:none] [-webkit-user-select:none] md:hidden">
      {/* Docked to the bottom edge like a native iOS tab bar. */}
      <div className="mx-auto flex max-w-lg items-stretch justify-between px-2 pt-1.5">
        {tabs}
        <NavLink to="/settings" replace className={({ isActive }) => cls(isActive)}>
          {({ isActive }) => (
            <>
              <span className="press inline-flex">
                <MoreHorizontal key={String(isActive)} className={cn("size-[24px]", isActive && "animate-pop")} strokeWidth={2} />
              </span>
              {t("nav.more")}
            </>
          )}
        </NavLink>
      </div>
    </nav>
  );
}

/** Small note while the device has no connection (lists then come from the offline cache). */
function OfflineBanner() {
  const { t } = useT();
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  useEffect(() => {
    const on = () => setOffline(!navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);
  if (!offline) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+0.5rem)] z-50 flex justify-center px-4">
      <div className="flex items-center gap-2 rounded-full border border-line glass px-3.5 py-1.5 text-[13px] font-semibold shadow-float animate-fade-up">
        <WifiOff className="size-4 text-warning" />
        {t("offline.banner")}
      </div>
    </div>
  );
}

export function Shell() {
  const { pathname } = useLocation();
  useMailEvents();
  const navigate = useNavigate();
  const { t } = useT();
  // A Claude chat finished while another page was open: say so, with a way back to it.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; title: string; state: string }>).detail;
      const bad = d.state === "error" || d.state === "interrupted";
      toast({
        text: t(bad ? "ai.chats.failed" : "ai.chats.done", { title: d.title || t("ai.chats.untitled") }),
        tone: bad ? "danger" : "info",
        ms: 8000,
        action: { label: t("ai.chats.open"), run: () => navigate(`/claude/${d.id}`) },
      });
    };
    window.addEventListener("photon:chat-done", on);
    return () => window.removeEventListener("photon:chat-done", on);
  }, [t, navigate]);
  // Start page "Heute" (setting): once per app start, only when opening the plain address.
  const [startPage, , prefsReady] = usePref<"mail" | "today">("startPage", "mail");
  useEffect(() => {
    if (!prefsReady) return;
    try {
      if (sessionStorage.getItem("photon.started")) return;
      sessionStorage.setItem("photon.started", "1");
    } catch {
      /* ignore */
    }
    if (startPage === "today" && window.location.pathname === "/") navigate("/today", { replace: true });
  }, [prefsReady, startPage, navigate]);
  // Mails written offline go out once there is a connection; the time zone serves quiet hours for push.
  const qcShell = useQueryClient();
  const [tzPref, setTzPref, tzReady] = usePref<string>("tz", "");
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tzReady && tz && tz !== tzPref) setTzPref(tz);
  }, [tzReady, tzPref, setTzPref]);
  useEffect(() => {
    const go = async () => {
      const n = await flushOffline();
      if (n) {
        toast({ text: t("offline.sent", { n }) });
        void qcShell.invalidateQueries({ queryKey: ["mail"] });
      }
    };
    void go();
    window.addEventListener("online", go);
    const h = window.setInterval(go, 60000);
    return () => {
      window.removeEventListener("online", go);
      window.clearInterval(h);
    };
  }, [t, qcShell]);
  // Right click on a person in a mail: open the contact, or start a new one with name and address filled in.
  useEffect(() => {
    setPersonExtras((p) => [
      {
        label: t("menu.contact"),
        icon: <UserPlus />,
        separator: true,
        onClick: async () => {
          const c = await api<ContactSummary | null>(`/dav/contacts/by-address?address=${encodeURIComponent(p.address)}`).catch(() => null);
          if (c) return navigate(`/contacts/${c.id}`);
          const parts = p.name.replace(/["']/g, "").trim().split(/\s+/);
          const [given, family] = parts.length > 1 ? [parts.slice(0, -1).join(" "), parts.at(-1)!] : [parts[0] ?? "", ""];
          navigate("/contacts/new", { state: { prefill: { given, family, emails: [{ type: "home", value: p.address }] } } });
        },
      },
    ]);
  }, [navigate, t]);
  useEffect(() => trackVisibility(), []);
  // A tapped notification asks the open app to show the mail.
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const d = e.data as { type?: string; url?: string } | null;
      if (d?.type === "navigate" && d.url?.startsWith("/")) navigate(d.url);
    };
    navigator.serviceWorker?.addEventListener("message", on);
    return () => navigator.serviceWorker?.removeEventListener("message", on);
  }, [navigate]);
  // The app icon shows the number of unread mails (where supported).
  const overviewShell = useOverview();
  useResolveScope(overviewShell.data?.accounts);
  // The app icon counts every mailbox, whichever one is picked.
  const unread = overviewShell.data ? Object.values(overviewShell.data.unreadByAccount ?? {}).reduce((a, b) => a + b, 0) : undefined;
  useEffect(() => {
    const n = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (unread === undefined) return;
    void (unread ? n.setAppBadge?.(unread) : n.clearAppBadge?.())?.catch(() => undefined);
  }, [unread]);
  // Full-height pages (own scrolling panes): mail, contacts, calendar.
  const mail = pathname === "/" || pathname.startsWith("/m/") || pathname === "/mailboxes" || pathname.startsWith("/contacts") || pathname.startsWith("/calendar") || pathname.startsWith("/tasks") || pathname.startsWith("/claude") || pathname.startsWith("/newsletters");
  const [collapsed] = useSidebarCollapsed();
  useEffect(() => {
    document.documentElement.classList.toggle("pane-page", mail);
    return () => document.documentElement.classList.remove("pane-page");
  }, [mail]);
  return (
    <div className="min-h-dvh">
      <Sidebar />
      <main className={cn("pt-safe md:pl-[76px]", !collapsed && "lg:pl-[248px]")}>
        {mail ? (
          // One key for the whole mail area (list "/", mails "/m/…", mailboxes): the page stays mounted, so
          // opening a mail and going back can animate instead of rebuilding everything.
          <div key={["", "m", "mailboxes"].includes(pathname.split("/")[1]) ? "mail" : pathname.split("/")[1]} className="animate-page-in">
            <ErrorBoundary>
              <Outlet />
            </ErrorBoundary>
          </div>
        ) : (
          <div key={pathname.split("/")[1]} className="mx-auto w-full max-w-7xl min-w-0 px-4 pt-6 pb-32 animate-page-in sm:px-6 md:px-8 md:pt-10 md:pb-12">
            {/* Keyed by path: navigating elsewhere clears an error. */}
            <ErrorBoundary key={pathname}>
              <Outlet />
            </ErrorBoundary>
          </div>
        )}
      </main>
      <TabBar />
      <OfflineBanner />
      <Composer />
      <Toaster />
      <MenuHost />
      <DialogHost />
      <ViewerGate />
      <PaperlessGate />
      <WebmailGate />
      <SenderCardHost />
      <PromptHost />
      <IconPickerHost />
    </div>
  );
}
