import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Copy, Eye, EyeOff, Pencil, Plus, RefreshCw, Settings, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import {
  addDays, invalidateDav, isEventCalendar, localSpan, sameDay, startOfDay, startOfMonth, startOfWeek, useCollections, useDavSources, useEvents, type Occurrence,
} from "@/lib/dav";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { Button, Segmented, Spinner, cn } from "@/components/ui";
import { deleteOccurrence, EventDialog, type EventTarget } from "./EventDialog";

type View = "month" | "week" | "list";
/** The generated birthday calendar (contacts) – hidden like the others, by this id. */
const BIRTHDAYS = -1;

// Calendars hidden on this device (the server still syncs them).
const HIDDEN_KEY = "photon.cal.hidden";
let hidden: number[] = (() => {
  try {
    return JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]") as number[];
  } catch {
    return [];
  }
})();
const hiddenListeners = new Set<() => void>();
function setHidden(v: number[]) {
  hidden = v;
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(v));
  } catch {
    /* ignore */
  }
  hiddenListeners.forEach((l) => l());
}
function useHidden() {
  return useSyncExternalStore(
    (cb) => {
      hiddenListeners.add(cb);
      return () => hiddenListeners.delete(cb);
    },
    () => hidden,
  );
}

function useWide(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** Events touching a local day (all-day ones by their date). */
function onDay(o: Occurrence, day: number) {
  const { start, end } = localSpan(o);
  const next = addDays(day, 1);
  if (o.allDay) return start < next && end > day;
  return start < next && (end > day || (end === start && start >= day));
}

function timeLabel(ms: number, locale: string) {
  return new Date(ms).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

/** Lays out timed events of one day side by side where they overlap. */
function layoutDay(items: Occurrence[], day: number) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: { o: Occurrence; top: number; height: number; col: number; cols: number }[] = [];
  let cluster: typeof out = [];
  let clusterEnd = 0;
  const flush = () => {
    const n = Math.max(1, ...cluster.map((c) => c.col + 1));
    cluster.forEach((c) => (c.cols = n));
    out.push(...cluster);
    cluster = [];
  };
  for (const o of sorted) {
    const s = Math.max(o.start, day);
    const e = Math.min(Math.max(o.end, o.start + 15 * 60000), addDays(day, 1));
    if (cluster.length && s >= clusterEnd) flush();
    const used = new Set(cluster.filter((c) => c.o.end > s).map((c) => c.col));
    let col = 0;
    while (used.has(col)) col++;
    cluster.push({ o, top: (s - day) / 3600e3, height: Math.max(0.35, (e - s) / 3600e3), col, cols: 1 });
    clusterEnd = Math.max(clusterEnd, e);
  }
  flush();
  return out;
}

export function CalendarPage() {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const wide = useWide("(min-width: 740px)");
  const sources = useDavSources();
  const cols = useCollections("calendar");
  const hiddenIds = useHidden();
  const [view, setView] = useState<View>(() => (localStorage.getItem("photon.cal.view") as View) || "month");
  const [cursor, setCursor] = useState(() => startOfDay(Date.now()));
  const [selected, setSelected] = useState(() => startOfDay(Date.now()));
  const [dialog, setDialog] = useState<EventTarget | null>(null);
  const effView: View = !wide && view === "week" ? "month" : view;
  useEffect(() => {
    try {
      localStorage.setItem("photon.cal.view", view);
    } catch {
      /* ignore */
    }
  }, [view]);

  const range = useMemo(() => {
    if (effView === "month") {
      const from = startOfWeek(startOfMonth(cursor));
      return { from, to: addDays(from, 42) };
    }
    if (effView === "week") {
      const from = startOfWeek(cursor);
      return { from, to: addDays(from, 7) };
    }
    const from = startOfDay(cursor);
    return { from, to: addDays(from, 60) };
  }, [effView, cursor]);
  const events = useEvents(range.from, range.to, !hiddenIds.includes(BIRTHDAYS));
  const list = useMemo(() => (events.data ?? []).filter((e) => !hiddenIds.includes(e.collectionId)), [events.data, hiddenIds]);
  const navigate = useNavigate();
  /** Opens an entry: birthdays lead to the contact. */
  const openOcc = (o: Occurrence) => (o.birthday && o.contactId ? navigate(`/contacts/${o.contactId}`) : setDialog({ mode: "view", occurrence: o }));

  const hasCalendars = (sources.data?.sources ?? []).some((s) => s.calendars);
  if (sources.data && !hasCalendars) {
    return (
      <div className="mail-root flex flex-col items-center justify-center gap-4 p-8 text-center">
        <span className="inline-flex size-16 items-center justify-center rounded-3xl bg-accent-gradient text-white shadow-float">
          <CalendarDays className="size-8" />
        </span>
        <div>
          <h2 className="font-display text-[22px] font-extrabold">{t("cal.emptyTitle")}</h2>
          <p className="mt-1 max-w-sm text-[14.5px] text-muted">{t("cal.emptyText")}</p>
        </div>
        <Link to="/settings/dav">
          <Button variant="primary" size="lg">{t("dav.connect")}</Button>
        </Link>
      </div>
    );
  }

  const step = (n: number) => {
    const d = new Date(cursor);
    if (effView === "month") d.setMonth(d.getMonth() + n, 1);
    else if (effView === "week") d.setDate(d.getDate() + 7 * n);
    else d.setDate(d.getDate() + 30 * n);
    setCursor(d.getTime());
  };
  const title =
    effView === "week"
      ? (() => {
          const s = startOfWeek(cursor);
          const e = addDays(s, 6);
          return `${new Date(s).toLocaleDateString(locale, { day: "numeric", month: "short" })} – ${new Date(e).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" })}`;
        })()
      : new Date(cursor).toLocaleDateString(locale, { month: "long", year: "numeric" });

  const newAt = (start: number, allDay = false) => setDialog({ mode: "new", start, allDay });
  const defaultStart = (day: number) => {
    const now = new Date();
    const d = new Date(day);
    d.setHours(sameDay(day, now.getTime()) ? now.getHours() + 1 : 9, 0, 0, 0);
    return d.getTime();
  };

  const eventMenu = (o: Occurrence): MenuItem[] => {
    if (o.birthday) return [{ label: t("menu.showContact"), icon: <CalendarDays />, onClick: () => openOcc(o) }];
    const col = cols.list.find((c) => c.id === o.collectionId);
    return [
      { label: t("cal.open"), icon: <CalendarDays />, onClick: () => openOcc(o) },
      ...(col?.readOnly
        ? []
        : [
            { label: t("common.edit"), icon: <Pencil />, onClick: () => setDialog({ mode: "edit", occurrence: o }) },
            {
              label: t("cal.duplicate"),
              icon: <Copy />,
              onClick: () => setDialog({ mode: "new", start: localSpan(o).start, end: o.allDay ? localSpan(o).end - 864e5 : o.end, allDay: o.allDay, summary: o.summary, location: o.location, collectionId: o.collectionId }),
            },
            ...(o.recurring
              ? [
                  { label: t("cal.deleteOne"), icon: <Trash2 />, danger: true, separator: true, onClick: () => void del(o, "one") },
                  { label: t("cal.deleteAll"), icon: <Trash2 />, danger: true, onClick: () => void del(o, "all") },
                ]
              : [{ label: t("common.delete"), icon: <Trash2 />, danger: true, separator: true, onClick: () => void del(o, "all") }]),
          ]),
    ];
  };
  const del = async (o: Occurrence, which: "one" | "all") => {
    try {
      await deleteOccurrence(o, which);
      void invalidateDav(qc);
      toast({ text: t("cal.deleted") });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const dayMenu = (day: number): MenuItem[] => [
    { label: t("cal.newEvent"), icon: <Plus />, onClick: () => newAt(defaultStart(day)) },
    { label: t("cal.newAllDay"), icon: <CalendarDays />, onClick: () => newAt(day, true) },
  ];

  const chip = (o: Occurrence, compact = false) => (
    <button
      key={o.key}
      onClick={(e) => {
        e.stopPropagation();
        openOcc(o);
      }}
      {...contextMenu(() => eventMenu(o))}
      className={cn("flex w-full min-w-0 items-center gap-1 truncate rounded-md px-1.5 text-left text-[12px] leading-[18px] font-semibold", o.allDay ? "text-white" : "hover:bg-surface-2")}
      style={o.allDay ? { background: o.color } : undefined}
      title={o.summary}
    >
      {!o.allDay && <span className="size-1.5 shrink-0 rounded-full" style={{ background: o.color }} />}
      {!o.allDay && !compact && <span className="shrink-0 text-subtle tabular-nums">{timeLabel(o.start, locale)}</span>}
      <span className="truncate">{o.summary || t("cal.noTitle")}</span>
    </button>
  );

  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(addDays(startOfWeek(Date.now()), i)).toLocaleDateString(locale, { weekday: wide ? "short" : "narrow" }));

  const month = () => {
    const first = startOfMonth(cursor);
    const days = Array.from({ length: 42 }, (_, i) => addDays(range.from, i));
    const m = new Date(first).getMonth();
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="grid shrink-0 grid-cols-7 border-b border-line text-center text-[12px] font-semibold text-subtle">
          {weekdays.map((w, i) => <div key={i} className="py-1.5">{w}</div>)}
        </div>
        <div className={cn("grid grid-cols-7 grid-rows-6", wide ? "min-h-0 flex-1" : "shrink-0")}>
          {days.map((day) => {
            const items = list.filter((o) => onDay(o, day)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
            const today = sameDay(day, Date.now());
            const sel = !wide && sameDay(day, selected);
            return (
              <div
                key={day}
                onClick={() => (wide ? undefined : setSelected(day))}
                onDoubleClick={() => wide && newAt(defaultStart(day))}
                {...contextMenu(() => dayMenu(day))}
                className={cn("min-w-0 overflow-hidden border-r border-b border-line p-1", new Date(day).getMonth() !== m && "bg-surface-2/50 text-subtle", wide ? "" : "h-14")}
              >
                <div className="flex justify-center md:justify-start">
                  <span
                    className={cn(
                      "inline-flex size-6 items-center justify-center rounded-full text-[12.5px] font-semibold",
                      today && "bg-accent text-white",
                      sel && !today && "bg-fg text-bg",
                    )}
                  >
                    {new Date(day).getDate()}
                  </span>
                </div>
                {wide ? (
                  <div className="mt-0.5 space-y-px">
                    {items.slice(0, 4).map((o) => chip(o))}
                    {items.length > 4 && (
                      <button onClick={() => { setCursor(day); setView("week"); }} className="px-1.5 text-[11.5px] font-semibold text-subtle hover:text-fg">
                        {t("cal.more", { n: items.length - 4 })}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="mt-0.5 flex flex-wrap justify-center gap-0.5">
                    {items.slice(0, 4).map((o) => <span key={o.key} className="size-1.5 rounded-full" style={{ background: o.color }} />)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {!wide && <DayList day={selected} items={list.filter((o) => onDay(o, selected))} />}
      </div>
    );
  };

  const DayList = ({ day, items }: { day: number; items: Occurrence[] }) => (
    <div className="min-h-0 flex-1 overflow-y-auto border-t border-line bg-surface pb-28">
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <span className="text-[13px] font-bold text-subtle">{new Date(day).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" })}</span>
        <button onClick={() => newAt(defaultStart(day))} className="rounded-lg p-1.5 text-accent"><Plus className="size-5" /></button>
      </div>
      {!items.length && <p className="px-4 py-6 text-center text-[14px] text-subtle">{t("cal.nothing")}</p>}
      {items.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start).map((o) => agendaRow(o))}
    </div>
  );

  const agendaRow = (o: Occurrence) => (
    <button key={o.key} onClick={() => openOcc(o)} {...contextMenu(() => eventMenu(o))} className="flex w-full items-stretch gap-3 border-b border-line px-4 py-2.5 text-left hover:bg-surface-2">
      <span className="w-1 shrink-0 rounded-full" style={{ background: o.color }} />
      <span className="w-14 shrink-0 text-[13px] text-muted tabular-nums">
        {o.allDay ? t("cal.allDayShort") : (
          <>
            {timeLabel(o.start, locale)}
            <br />
            <span className="text-subtle">{timeLabel(o.end, locale)}</span>
          </>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{o.summary || t("cal.noTitle")}</span>
        {o.location && <span className="block truncate text-[13px] text-muted">{o.location}</span>}
      </span>
    </button>
  );

  const agenda = () => {
    const days = Array.from({ length: 60 }, (_, i) => addDays(range.from, i));
    const withItems = days.map((d) => ({ d, items: list.filter((o) => onDay(o, d)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start) })).filter((x) => x.items.length);
    return (
      <div className="min-h-0 flex-1 overflow-y-auto bg-surface pb-28 md:pb-4">
        {!withItems.length && <p className="p-8 text-center text-muted">{t("cal.nothing")}</p>}
        {withItems.map(({ d, items }) => (
          <div key={d}>
            <div className={cn("sticky top-0 z-10 border-b border-line bg-surface-2/95 px-4 py-1.5 text-[12.5px] font-bold backdrop-blur", sameDay(d, Date.now()) ? "text-accent" : "text-subtle")}>
              {new Date(d).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" })}
            </div>
            {items.map((o) => agendaRow(o))}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="mail-root flex">
      {wide && (
        <aside className="hidden w-[240px] shrink-0 overflow-y-auto border-r border-line px-3 py-4 xl:block">
          <button onClick={() => newAt(defaultStart(selected))} disabled={!cols.writable.length} className="mb-4 flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-accent-gradient text-[15px] font-semibold text-white shadow-[0_8px_24px_-10px_var(--accent)] disabled:opacity-50">
            <Plus className="size-4" /> {t("cal.newEvent")}
          </button>
          <CalendarList />
        </aside>
      )}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3 pb-2 md:px-4">
          <h1 className="min-w-0 flex-1 truncate font-display text-[20px] leading-tight font-extrabold tracking-tight capitalize md:text-[26px]">{title}</h1>
          <div className="flex items-center">
            <button onClick={() => step(-1)} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg" title={t("cal.prev")}><ChevronLeft className="size-5" /></button>
            <button onClick={() => { setCursor(startOfDay(Date.now())); setSelected(startOfDay(Date.now())); }} className="rounded-xl px-2.5 py-1.5 text-[14px] font-semibold text-accent hover:bg-accent-soft">{t("common.today")}</button>
            <button onClick={() => step(1)} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg" title={t("cal.next")}><ChevronRight className="size-5" /></button>
            <button
              onClick={async () => {
                toast({ text: t("dav.syncing"), ms: 1500 });
                await api("/dav/sync", { body: {} }).catch(() => undefined);
                void invalidateDav(qc);
              }}
              className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg"
              title={t("common.refresh")}
            >
              <RefreshCw className={cn("size-[18px]", events.isFetching && "animate-spin")} />
            </button>
            <button onClick={() => newAt(defaultStart(selected))} disabled={!cols.writable.length} className="rounded-xl p-2 text-accent hover:bg-accent-soft disabled:opacity-40 xl:hidden" title={t("cal.newEvent")}>
              <Plus className="size-[21px]" />
            </button>
          </div>
          <Segmented
            className="w-full md:w-auto"
            value={effView}
            onChange={(v) => setView(v as View)}
            options={[
              { value: "month", label: t("cal.view.month") },
              ...(wide ? [{ value: "week", label: t("cal.view.week") }] : []),
              { value: "list", label: t("cal.view.list") },
            ]}
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-t border-line">
          {events.isLoading ? (
            <div className="flex justify-center py-16"><Spinner /></div>
          ) : effView === "month" ? (
            month()
          ) : effView === "week" ? (
            <WeekView from={range.from} items={list} chip={chip} onSlot={newAt} onOpen={openOcc} eventMenu={eventMenu} dayMenu={dayMenu} />
          ) : (
            agenda()
          )}
        </div>
      </section>
      {dialog && <EventDialog key={dialog.mode === "new" ? `n${dialog.start}` : dialog.occurrence.key} target={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}

function WeekView({ from, items, chip, onSlot, onOpen, eventMenu, dayMenu }: {
  from: number; items: Occurrence[]; chip: (o: Occurrence, compact?: boolean) => React.ReactNode; onSlot: (start: number, allDay?: boolean) => void;
  onOpen: (o: Occurrence) => void; eventMenu: (o: Occurrence) => MenuItem[]; dayMenu: (day: number) => MenuItem[];
}) {
  const { locale } = useT();
  const HOUR = 48;
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroller.current?.scrollTo({ top: HOUR * 7 });
  }, [from]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const h = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(h);
  }, []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid shrink-0 grid-cols-[52px_repeat(7,1fr)] border-b border-line">
        <div />
        {days.map((d) => (
          <div key={d} className="min-w-0 border-l border-line px-1 py-1.5 text-center" {...contextMenu(() => dayMenu(d))}>
            <div className="text-[11.5px] font-semibold text-subtle">{new Date(d).toLocaleDateString(locale, { weekday: "short" })}</div>
            <div className={cn("mx-auto inline-flex size-7 items-center justify-center rounded-full text-[14px] font-bold", sameDay(d, now) && "bg-accent text-white")}>{new Date(d).getDate()}</div>
            <div className="mt-1 space-y-px" onDoubleClick={() => onSlot(d, true)}>
              {items.filter((o) => o.allDay && onDay(o, d)).map((o) => chip(o, true))}
            </div>
          </div>
        ))}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative grid grid-cols-[52px_repeat(7,1fr)]" style={{ height: HOUR * 24 }}>
          <div className="relative">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="absolute right-2 -translate-y-1/2 text-[11px] text-subtle tabular-nums" style={{ top: h * HOUR }}>
                {h ? `${String(h).padStart(2, "0")}:00` : ""}
              </div>
            ))}
          </div>
          {days.map((d) => {
            const timed = items.filter((o) => !o.allDay && onDay(o, d));
            return (
              <div
                key={d}
                className="relative border-l border-line"
                onDoubleClick={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  const h = Math.floor(((e.clientY - r.top) / HOUR) * 2) / 2;
                  onSlot(d + h * 3600e3);
                }}
                {...contextMenu(() => dayMenu(d))}
              >
                {Array.from({ length: 24 }, (_, h) => <div key={h} className="absolute inset-x-0 border-t border-line/70" style={{ top: h * HOUR }} />)}
                {sameDay(d, now) && <div className="absolute inset-x-0 z-20 h-0.5 bg-danger" style={{ top: ((now - d) / 3600e3) * HOUR }} />}
                {layoutDay(timed, d).map(({ o, top, height, col, cols }) => (
                  <button
                    key={o.key}
                    onClick={() => onOpen(o)}
                    onDoubleClick={(e) => e.stopPropagation()}
                    {...contextMenu(() => eventMenu(o))}
                    className="absolute z-10 overflow-hidden rounded-lg border-l-[3px] px-1.5 py-0.5 text-left text-[12px] leading-tight shadow-sm"
                    style={{
                      top: top * HOUR + 1,
                      height: height * HOUR - 2,
                      left: `calc(${(col / cols) * 100}% + 2px)`,
                      width: `calc(${100 / cols}% - 4px)`,
                      borderColor: o.color,
                      background: `color-mix(in srgb, ${o.color} 16%, var(--surface))`,
                    }}
                  >
                    <div className="truncate font-semibold">{o.summary}</div>
                    {height > 0.8 && <div className="truncate text-muted">{timeLabel(o.start, locale)}{o.location ? ` · ${o.location}` : ""}</div>}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Calendars with show/hide on this device (right click: only this one, colour, settings). */
function CalendarList() {
  const { t } = useT();
  const qc = useQueryClient();
  const s = useDavSources();
  const hiddenIds = useHidden();
  const sources = (s.data?.sources ?? []).filter((x) => x.calendars && x.collections.some((c) => isEventCalendar(c) && c.enabled));
  const all = sources.flatMap((x) => x.collections.filter((c) => isEventCalendar(c) && c.enabled));
  const hasContacts = (s.data?.sources ?? []).some((x) => x.contacts);
  const bdVisible = !hiddenIds.includes(BIRTHDAYS);
  return (
    <div className="space-y-4">
      {sources.map((src) => (
        <div key={src.id}>
          <div className="px-1.5 pb-1 text-[13px] font-bold text-muted">{src.label}</div>
          {src.collections
            .filter((c) => isEventCalendar(c) && c.enabled)
            .map((c) => {
              const visible = !hiddenIds.includes(c.id);
              return (
                <button
                  key={c.id}
                  onClick={() => setHidden(visible ? [...hiddenIds, c.id] : hiddenIds.filter((x) => x !== c.id))}
                  {...contextMenu(() => [
                    { label: visible ? t("cal.hide") : t("cal.show"), icon: visible ? <EyeOff /> : <Eye />, onClick: () => setHidden(visible ? [...hiddenIds, c.id] : hiddenIds.filter((x) => x !== c.id)) },
                    { label: t("cal.onlyThis"), icon: <Eye />, onClick: () => setHidden(all.filter((x) => x.id !== c.id).map((x) => x.id)) },
                    { label: t("cal.showAll"), icon: <Eye />, onClick: () => setHidden([]) },
                    {
                      label: t("cal.color"),
                      icon: <span className="size-3 rounded-full" style={{ background: c.color }} />,
                      separator: true,
                      items: ["#2563eb", "#0ea5e9", "#0d9488", "#18a058", "#d68a00", "#e5484d", "#db2777", "#8b5cf6", "#64748b"].map((col) => ({
                        label: col === c.color ? "✓" : " ",
                        icon: <span className="size-3.5 rounded-full" style={{ background: col }} />,
                        onClick: async () => {
                          await api(`/dav/collections/${c.id}`, { method: "PATCH", body: { color: col } });
                          void invalidateDav(qc);
                        },
                      })),
                    },
                    { label: t("common.settings"), icon: <Settings />, onClick: () => (window.location.href = "/settings/dav") },
                  ])}
                  className="flex h-9 w-full items-center gap-2.5 rounded-xl px-2 text-left text-[14px] font-semibold hover:bg-surface-2"
                >
                  <span className={cn("inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] border-2")} style={{ borderColor: c.color, background: visible ? c.color : "transparent" }}>
                    {visible && <span className="text-[10px] leading-none text-white">✓</span>}
                  </span>
                  <span className={cn("min-w-0 flex-1 truncate", !visible && "text-subtle")}>{c.name}</span>
                  {c.readOnly && <span className="text-[11px] text-subtle">{t("cal.readOnly")}</span>}
                </button>
              );
            })}
        </div>
      ))}
      {hasContacts && (
        <div>
          <div className="px-1.5 pb-1 text-[13px] font-bold text-muted">{t("nav.contacts")}</div>
          <button
            onClick={() => setHidden(bdVisible ? [...hiddenIds, BIRTHDAYS] : hiddenIds.filter((x) => x !== BIRTHDAYS))}
            className="flex h-9 w-full items-center gap-2.5 rounded-xl px-2 text-left text-[14px] font-semibold hover:bg-surface-2"
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] border-2" style={{ borderColor: "#db2777", background: bdVisible ? "#db2777" : "transparent" }}>
              {bdVisible && <span className="text-[10px] leading-none text-white">✓</span>}
            </span>
            <span className={cn("min-w-0 flex-1 truncate", !bdVisible && "text-subtle")}>{t("cal.birthdays")}</span>
          </button>
        </div>
      )}
      <Link to="/settings/dav" className="block px-2 text-[13px] font-semibold text-accent">{t("dav.manage")}</Link>
    </div>
  );
}

