import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BookUser, CalendarDays, Inbox, ListTodo, LogOut, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Settings, Sparkles, Sun, WifiOff } from "lucide-react";
import { closeDialog, useDialog } from "@/lib/dialogs";
import { usePref } from "@/lib/prefs";
import { api, useMe } from "@/lib/api";
import { useT, type MessageKey } from "@/lib/i18n";
import { useMailEvents, useOverview } from "@/lib/mail";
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
import { cn } from "./ui";
import { ErrorBoundary } from "./ErrorBoundary";

const mainNav: { to: string; key: MessageKey; icon: typeof Inbox; end?: boolean; phone?: boolean }[] = [
  { to: "/today", key: "nav.today", icon: Sun, phone: true },
  { to: "/", key: "nav.mail", icon: Inbox, end: true, phone: true },
  { to: "/calendar", key: "nav.calendar", icon: CalendarDays, phone: true },
  { to: "/tasks", key: "nav.tasks", icon: ListTodo, phone: true },
  // On phones the contacts sit under "Mehr" (five tabs at most).
  { to: "/contacts", key: "nav.contacts", icon: BookUser },
  { to: "/claude", key: "nav.claude", icon: Sparkles },
];

const AttachmentViewer = lazy(() => import("@/components/mail/AttachmentViewer").then((m) => ({ default: m.AttachmentViewer })));
const PaperlessHost = lazy(() => import("@/components/Paperless").then((m) => ({ default: m.PaperlessHost })));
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

function Sidebar() {
  const { t } = useT();
  const { pathname } = useLocation();
  const inMail = pathname === "/" || pathname.startsWith("/m/");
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
        "fixed inset-y-0 left-0 z-30 hidden w-[76px] flex-col border-r border-side-line bg-side pt-top text-white transition-[width] duration-200 md:flex",
        wide && "lg:w-[248px]",
      )}
    >
      <div className={cn("mt-2 flex h-16 shrink-0 items-center gap-2.5 px-5", wide ? "lg:px-5" : "justify-center px-0")}>
        <img src="/icons/logo-white.svg" alt="" className="size-8 shrink-0" />
        <span className={cn("flex-1 font-display text-[18px] font-extrabold tracking-tight text-white", label)}>Photon</span>
        <button
          onClick={() => setCollapsed(true)}
          title={t("nav.collapse")}
          className={cn("rounded-lg p-1.5 text-side-fg hover:bg-side-hover hover:text-white", wide ? "hidden lg:inline-flex" : "hidden")}
        >
          <PanelLeftClose className="size-[18px]" />
        </button>
      </div>
      <nav className="no-scrollbar mt-2 flex-1 overflow-y-auto px-3 pb-3">
        <div className="space-y-1">
          {mainNav.map(({ to, key, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} replace title={t(key)} className={({ isActive }) => item(isActive || (to === "/" && inMail))}>
              <Icon className="size-[20px] shrink-0" strokeWidth={2.1} />
              <span className={label}>{t(key)}</span>
            </NavLink>
          ))}
        </div>
        {collapsed && (
          <button onClick={() => setCollapsed(false)} title={t("nav.expand")} className={cn(item(false), "mt-3 hidden w-full lg:flex")}>
            <PanelLeftOpen className="size-[20px] shrink-0" strokeWidth={2.1} />
          </button>
        )}
      </nav>
      <div className="space-y-1 border-t border-side-line px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
  const items = [
    ...mainNav.filter((n) => n.phone),
    { to: "/settings", key: "nav.more" as MessageKey, icon: MoreHorizontal, end: false },
  ];
  return (
    <nav id="tabbar" className="fixed inset-x-0 bottom-0 z-30 border-t border-line glass pb-[max(0.35rem,env(safe-area-inset-bottom))] md:hidden">
      {/* Docked to the bottom edge like a native iOS tab bar. */}
      <div className="mx-auto flex max-w-lg items-stretch justify-between px-2 pt-1.5">
        {items.map(({ to, key, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            // Sections are tabs, not steps: switching doesn't add a history entry, so "back" (and the
            // iOS edge swipe) never jumps between them – on the mail list the edge swipe opens the mailboxes.
            replace
            className={({ isActive }) =>
              cn(
                "flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10.5px] font-semibold transition",
                isActive || (to === "/" && inMail) ? "text-accent" : "text-subtle active:text-fg",
              )
            }
          >
            {({ isActive }) => (
              <>
                <span className="press inline-flex">
                  <Icon key={String(isActive || (to === "/" && inMail))} className={cn("size-[24px]", (isActive || (to === "/" && inMail)) && "animate-pop")} strokeWidth={2} />
                </span>
                {t(key)}
              </>
            )}
          </NavLink>
        ))}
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
  const unread = useOverview().data?.counts.inbox;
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
      <SenderCardHost />
      <PromptHost />
    </div>
  );
}
