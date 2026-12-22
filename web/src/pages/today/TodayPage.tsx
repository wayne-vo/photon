import { dateText } from "@/lib/intl";
import { useMemo, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { Cake, CalendarDays, ChevronRight, Inbox, ListTodo, Plus, Sun } from "lucide-react";
import { useMe } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { addDays, localSpan, sameDay, startOfDay, useCollections, useDavSources, useEvents, useTodos, type Occurrence } from "@/lib/dav";
import { boxPath, displayName, initials, senderColor, useMessageList } from "@/lib/mail";
import { openDialog } from "@/lib/dialogs";
import { contextMenu } from "@/components/Menu";
import { cn } from "@/components/ui";
import { groupOf, TaskRow, useTaskMenu } from "@/pages/tasks/TasksPage";

function Card({ title, icon, to, action, delay = 0, children }: { title: string; icon: ReactNode; to?: string; action?: ReactNode; delay?: number; children: ReactNode }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-3xl border border-line bg-surface shadow-card animate-rise-in" style={{ animationDelay: `${delay}ms` }}>
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-2">
        <span className="text-accent [&>svg]:size-[18px]">{icon}</span>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold">{title}</h2>
        {action}
        {to && (
          <Link to={to} className="inline-flex items-center text-[13px] font-semibold text-accent">
            <ChevronRight className="size-4" />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ text }: { text: string }) => <p className="px-4 pt-1 pb-4 text-[14px] text-subtle">{text}</p>;

export function TodayPage() {
  const { t, locale } = useT();
  const me = useMe();
  const navigate = useNavigate();
  const now = Date.now();
  const today = startOfDay(now);
  const sources = useDavSources();
  const calendars = useCollections("calendar");
  const taskLists = useCollections("tasks");
  const events = useEvents(today, addDays(today, 8));
  const todos = useTodos(false);
  const unread = useMessageList({ box: "unread", threads: true });
  const taskMenu = useTaskMenu();

  const hour = new Date().getHours();
  const greeting = hour < 11 ? t("today.morning") : hour < 18 ? t("today.day") : t("today.evening");
  const name = me.user.displayName.split(" ")[0] || me.user.username;

  const all = events.data ?? [];
  const onDay = (o: Occurrence, day: number) => {
    const { start, end } = localSpan(o);
    return start < addDays(day, 1) && (end > day || start >= day);
  };
  const todayEvents = all.filter((o) => !o.birthday && onDay(o, today)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
  const upcoming = all.filter((o) => !o.birthday && !onDay(o, today) && localSpan(o).start < addDays(today, 3)).sort((a, b) => a.start - b.start).slice(0, 4);
  const birthdays = all.filter((o) => o.birthday).sort((a, b) => a.start - b.start);
  const dueTasks = useMemo(() => (todos.data ?? []).filter((x) => ["overdue", "today"].includes(groupOf(x))), [todos.data]);
  const mails = (unread.data?.pages[0]?.messages ?? []).slice(0, 6);
  const hasDav = (sources.data?.sources.length ?? 0) > 0;

  const time = (ms: number) => dateText(new Date(ms), locale, { hour: "2-digit", minute: "2-digit" });
  const eventRow = (o: Occurrence, withDay = false) => {
    const live = !o.allDay && o.start <= now && o.end > now;
    const past = !o.allDay && o.end <= now;
    return (
      <button
        key={o.key}
        onClick={() => (o.birthday && o.contactId ? navigate(`/contacts/${o.contactId}`) : openDialog({ kind: "event", target: { mode: "view", occurrence: o } }))}
        {...contextMenu(() => [{ label: t("cal.open"), icon: <CalendarDays />, onClick: () => openDialog({ kind: "event", target: { mode: "view", occurrence: o } }) }])}
        className={cn("flex w-full items-stretch gap-3 border-t border-line px-4 py-2.5 text-left hover:bg-surface-2", past && "opacity-55")}
      >
        <span className="w-1 shrink-0 rounded-full" style={{ background: o.color }} />
        <span className="w-[68px] shrink-0 text-[13px] text-muted tabular-nums">
          {withDay && <span className="block font-semibold">{dateText(new Date(localSpan(o).start), locale, { weekday: "short" })}</span>}
          {o.allDay ? t("cal.allDayShort") : time(o.start)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[15px] font-semibold">{o.summary || t("cal.noTitle")}</span>
            {live && <span className="shrink-0 rounded-full bg-accent px-2 py-px text-[11px] font-bold text-white">{t("today.now")}</span>}
          </span>
          {o.location && <span className="block truncate text-[13px] text-muted">{o.location}</span>}
        </span>
      </button>
    );
  };

  return (
    <div className="mx-auto w-full max-w-5xl min-w-0 px-1 pb-28 md:pb-10">
      <header className="mb-5 min-w-0 px-1 animate-rise-in">
        <p className="text-[14px] font-semibold text-muted">{dateText(new Date(), locale, { weekday: "long", day: "numeric", month: "long" })}</p>
        <h1 className="font-display text-[28px] leading-tight font-extrabold tracking-tight break-words md:text-[34px]">
          {greeting}, {name}
        </h1>
      </header>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-4">
          {hasDav && calendars.list.length > 0 && (
            <Card
              title={t("today.events")}
              icon={<CalendarDays />}
              to="/calendar"
              action={
                calendars.writable.length > 0 && (
                  <button onClick={() => { const d = new Date(); d.setHours(d.getHours() + 1, 0, 0, 0); openDialog({ kind: "event", target: { mode: "new", start: d.getTime() } }); }} className="rounded-lg p-1 text-accent hover:bg-accent-soft" title={t("cal.newEvent")}>
                    <Plus className="size-[18px]" />
                  </button>
                )
              }
            >
              {todayEvents.length ? todayEvents.map((o) => eventRow(o)) : <Empty text={t("today.noEvents")} />}
              {upcoming.length > 0 && (
                <>
                  <div className="border-t border-line px-4 pt-2.5 pb-1 text-[12px] font-bold text-subtle">{t("today.next")}</div>
                  {upcoming.map((o) => eventRow(o, true))}
                </>
              )}
            </Card>
          )}
          {hasDav && taskLists.list.length > 0 && (
            <Card
              title={t("today.tasks")}
              delay={60}
              icon={<ListTodo />}
              to="/tasks"
              action={
                <button onClick={() => openDialog({ kind: "task", target: { due: Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()), dueAllDay: true } })} className="rounded-lg p-1 text-accent hover:bg-accent-soft" title={t("tasks.new")}>
                  <Plus className="size-[18px]" />
                </button>
              }
            >
              <div className="border-t border-line">
                {dueTasks.length ? dueTasks.slice(0, 10).map((x) => <TaskRow key={x.id} t={x} menu={() => taskMenu(x)} />) : <Empty text={t("today.noTasks")} />}
              </div>
            </Card>
          )}
          {birthdays.length > 0 && (
            <Card title={t("today.birthdays")} icon={<Cake />} delay={100}>
              {birthdays.map((o) => (
                <button key={o.key} onClick={() => o.contactId && navigate(`/contacts/${o.contactId}`)} className="flex w-full items-center gap-3 border-t border-line px-4 py-2.5 text-left hover:bg-surface-2">
                  <Cake className="size-4 shrink-0 text-[#db2777]" />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{o.summary}</span>
                  <span className={cn("shrink-0 text-[13px]", sameDay(localSpan(o).start, now) ? "font-bold text-[#db2777]" : "text-muted")}>
                    {sameDay(localSpan(o).start, now) ? t("common.today") : dateText(new Date(localSpan(o).start), locale, { weekday: "short", day: "numeric", month: "short" })}
                  </span>
                </button>
              ))}
            </Card>
          )}
          {!hasDav && sources.data && (
            <Card title={t("today.connectTitle")} icon={<Sun />}>
              <p className="px-4 pb-3 text-[14px] text-muted">{t("today.connectText")}</p>
              <div className="px-4 pb-4"><Link to="/settings/dav" className="text-[14px] font-semibold text-accent">{t("dav.connect")} →</Link></div>
            </Card>
          )}
        </div>
        <div className="min-w-0">
          <Card title={t("today.unread")} icon={<Inbox />} to={boxPath("unread")} delay={120}>
            {mails.length ? (
              mails.map((m) => (
                <button key={m.id} onClick={() => navigate(boxPath("unread", m.id))} className="flex w-full items-center gap-3 border-t border-line px-4 py-2.5 text-left hover:bg-surface-2">
                  <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-[13px] font-bold text-white" style={{ background: senderColor(m.from) }}>
                    {initials(displayName({ name: m.fromName, address: m.from }))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-bold">{displayName({ name: m.fromName, address: m.from })}</span>
                    <span className="block truncate text-[13.5px] text-muted">{m.subject || t("mail.noSubject")}</span>
                  </span>
                </button>
              ))
            ) : (
              <Empty text={unread.isLoading ? "…" : t("today.inboxZero")} />
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
