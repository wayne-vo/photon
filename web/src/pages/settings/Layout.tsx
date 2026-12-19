import { NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router";
import { PanelLeft, Layers, BookUser, FileStack, Camera, Filter, Sparkles, ChevronLeft, ChevronRight, Info, KeyRound, LogOut, Mail, Palette, SlidersHorizontal, User, Users } from "lucide-react";
import { useMe } from "@/lib/api";
import { useT, type MessageKey } from "@/lib/i18n";
import { accountName, scopePath, setScope, type MailScope } from "@/lib/mail";
import { useNavLayout } from "@/lib/navLayout";
import { AccountIcon } from "@/components/mail/AccountIcon";
import { MyAvatar, useLogout } from "@/components/Shell";
import { PageHeader, cn } from "@/components/ui";

type Item = { to: string; key: MessageKey; icon: typeof User; color: string };

function useGroups() {
  const { user } = useMe();
  const groups: { key: MessageKey; items: Item[] }[] = [
    {
      key: "settings.account",
      items: [
        { to: "profile", key: "settings.profile", icon: User, color: "#2563eb" },
        { to: "appearance", key: "settings.appearance", icon: Palette, color: "#0ea5e9" },
        { to: "mailboxes", key: "settings.mailboxes", icon: Mail, color: "#3b82f6" },
        { to: "mail", key: "settings.mail", icon: SlidersHorizontal, color: "#0891b2" },
        { to: "navigation", key: "settings.navigation", icon: PanelLeft, color: "#4f46e5" },
        { to: "rules", key: "settings.rules", icon: Filter, color: "#d68a00" },
        { to: "claude", key: "settings.claude", icon: Sparkles, color: "#c2410c" },
        { to: "dav", key: "settings.dav", icon: BookUser, color: "#0d9488" },
        { to: "files", key: "settings.files", icon: FileStack, color: "#7c3aed" },
        { to: "security", key: "settings.security", icon: KeyRound, color: "#17a673" },
      ],
    },
  ];
  if (user.role === "admin") {
    groups.push({
      key: "settings.admin",
      items: [
        { to: "users", key: "settings.users", icon: Users, color: "#0ea5e9" },
      ],
    });
  }
  groups.push({ key: "settings.about", items: [{ to: "about", key: "settings.about", icon: Info, color: "#64748b" }] });
  return groups;
}

function Nav({ mobile }: { mobile?: boolean }) {
  const { t } = useT();
  const groups = useGroups();
  return (
    <div className="space-y-6">
      {groups.map((g) => (
        <div key={g.key}>
          <div className="mb-2 px-3 text-[12px] font-bold tracking-[0.1em] text-subtle uppercase">{t(g.key)}</div>
          <div className={cn(mobile && "overflow-hidden rounded-3xl border border-line bg-surface shadow-card")}>
            {g.items.map(({ to, key, icon: Icon, color }, i) => (
              <NavLink
                key={to}
                to={`/settings/${to}`}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-3 px-3 transition",
                    mobile ? "h-14 px-4" : "h-11 rounded-xl",
                    mobile && i > 0 && "border-t border-line",
                    !mobile && (isActive ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg"),
                  )
                }
              >
                <span className="inline-flex size-7 items-center justify-center rounded-lg text-white" style={{ background: color }}>
                  <Icon className="size-4" strokeWidth={2.2} />
                </span>
                <span className="flex-1 text-[15px] font-semibold">{t(key)}</span>
                {mobile && <ChevronRight className="size-4 text-subtle" />}
              </NavLink>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** /settings on phones: the "Mehr" menu. On larger screens it jumps to the first section. */
/** Sidebar entries that have no tab of their own on phones (the tabs are the first four, see Settings → Seitenleiste). */
function PhoneApps() {
  const { t } = useT();
  const layout = useNavLayout();
  const navigate = useNavigate();
  const accounts = layout.entries.flatMap((e) => (e.kind === "account" ? [e.account] : []));
  const tabKeys = new Set(layout.tabs.map((e) => e.key));
  const rest = layout.visible.filter((e) => !tabKeys.has(e.key));
  if (!layout.ready || !rest.length) return null;
  const pick = (s: MailScope) => {
    navigate(scopePath(s), { replace: true });
    setScope(s);
  };
  const cls = (i: number) => cn("flex h-14 w-full items-center gap-3 px-4 text-left", i > 0 && "border-t border-line");
  return (
    <div className="overflow-hidden rounded-3xl border border-line bg-surface shadow-card">
      {rest.map((e, i) => {
        if (e.kind === "page") {
          const Icon = e.page.icon;
          return (
            <NavLink key={e.key} to={e.page.to} className={cls(i)}>
              <span className="inline-flex size-7 items-center justify-center rounded-lg bg-accent-gradient text-white"><Icon className="size-4" strokeWidth={2.2} /></span>
              <span className="flex-1 text-[15px] font-semibold">{t(e.page.label)}</span>
              <ChevronRight className="size-4 text-subtle" />
            </NavLink>
          );
        }
        const a = e.kind === "account" ? e.account : null;
        return (
          <button key={e.key} onClick={() => pick(a ? a.id : "all")} className={cls(i)}>
            {a ? (
              <span className="inline-flex size-7 items-center justify-center rounded-lg bg-accent-gradient text-white"><AccountIcon account={a} className="size-4" strokeWidth={2.2} /></span>
            ) : (
              <span className="inline-flex size-7 items-center justify-center rounded-lg bg-accent-gradient text-white"><Layers className="size-4" strokeWidth={2.2} /></span>
            )}
            <span className="flex-1 truncate text-[15px] font-semibold">{a ? accountName(a, accounts) : t("mail.allMailboxes")}</span>
            <ChevronRight className="size-4 text-subtle" />
          </button>
        );
      })}
    </div>
  );
}

export function SettingsIndex() {
  const { t } = useT();
  const { user } = useMe();
  const logout = useLogout();
  const isWide = typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches;
  if (isWide) return <Navigate to="/settings/profile" replace />;
  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.more")} />
      {/* Tapping the card opens the profile (name and profile picture). */}
      <NavLink to="/settings/profile" className="flex items-center gap-3 rounded-3xl border border-line bg-surface p-4 shadow-card active:bg-surface-2">
        <span className="relative shrink-0">
          <MyAvatar className="size-14 text-lg" />
          <span className="absolute -right-0.5 -bottom-0.5 inline-flex size-6 items-center justify-center rounded-full border-2 border-surface bg-accent text-white">
            <Camera className="size-3" strokeWidth={2.5} />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-bold">{user.displayName}</div>
          <div className="truncate text-[13px] text-subtle">{user.avatar > 0 ? `@${user.username}` : t("avatar.setHint")}</div>
        </div>
        <ChevronRight className="size-4 shrink-0 text-subtle" />
      </NavLink>
      <PhoneApps />
      <Nav mobile />
      <button
        onClick={logout}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-3xl border border-line bg-surface text-[15px] font-semibold text-danger shadow-card"
      >
        <LogOut className="size-4" />
        {t("nav.logout")}
      </button>
    </div>
  );
}

export function SettingsLayout() {
  const { t } = useT();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const isIndex = pathname.replace(/\/+$/, "") === "/settings";

  return (
    <div className="md:grid md:grid-cols-[220px_1fr] md:gap-10 lg:grid-cols-[240px_1fr]">
      <aside className="hidden md:block">
        <h1 className="mb-6 font-display text-[28px] font-extrabold tracking-tight">{t("settings.title")}</h1>
        <div className="sticky top-8">
          <Nav />
        </div>
      </aside>
      <div className="min-w-0">
        {!isIndex && (
          <button
            onClick={() => navigate("/settings")}
            className="-ml-1 mb-3 flex items-center gap-0.5 text-[15px] font-semibold text-accent md:hidden"
          >
            <ChevronLeft className="size-5" />
            {t("nav.more")}
          </button>
        )}
        <div className="max-w-2xl">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
