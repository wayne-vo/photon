import { dateText } from "@/lib/intl";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, CheckSquare, Flag, FolderInput, ListTodo, Pencil, Plus, RefreshCw, StickyNote, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { addDays, invalidateDav, localToAllDay, startOfDay, todoDue, useCollections, useDavSources, useTodos, type Todo, type TodoInput } from "@/lib/dav";
import { openDialog } from "@/lib/dialogs";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Spinner, cn } from "@/components/ui";
import { PRIORITIES } from "./TaskDialog";

type Group = "overdue" | "today" | "tomorrow" | "week" | "later" | "none";

export function groupOf(t: Todo, now = Date.now()): Group {
  const due = todoDue(t);
  if (due === null) return "none";
  const today = startOfDay(now);
  if (t.dueAllDay ? due < today : due < now) return "overdue";
  if (due < addDays(today, 1)) return "today";
  if (due < addDays(today, 2)) return "tomorrow";
  if (due < addDays(today, 7)) return "week";
  return "later";
}

export async function patchTodo(id: number, todo: TodoInput) {
  await api(`/dav/todos/${id}`, { method: "PUT", body: { todo } });
}

/** One task line: checkbox, title, due date; shared with the "Today" page. */
export function TaskRow({ t: task, menu }: { t: Todo; menu?: () => MenuItem[] }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const [done, setDone] = useState(task.done);
  const due = todoDue(task);
  const g = groupOf(task);
  const toggle = async () => {
    setDone(!done);
    try {
      await patchTodo(task.id, { done: !done });
      if (!done) toast({ text: t("tasks.doneToast"), action: { label: t("mail.undo"), run: async () => { await patchTodo(task.id, { done: false }); void invalidateDav(qc); } } });
    } catch (e) {
      setDone(done);
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
    void invalidateDav(qc);
  };
  const dueText =
    due === null
      ? ""
      : g === "today"
        ? task.dueAllDay ? t("common.today") : dateText(new Date(due), locale, { hour: "2-digit", minute: "2-digit" })
        : g === "tomorrow"
          ? t("tasks.tomorrow")
          : dateText(new Date(due), locale, { weekday: g === "week" ? "long" : undefined, day: "numeric", month: g === "week" ? undefined : "short" });
  return (
    <div className="flex items-center gap-3 border-b border-line px-4 py-2.5 hover:bg-surface-2" {...(menu ? contextMenu(menu) : {})}>
      <button
        onClick={() => void toggle()}
        aria-label={t("tasks.markDone")}
        className={cn("inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border-2 transition", done ? "border-transparent text-white" : "hover:bg-surface-2")}
        style={{ borderColor: done ? undefined : task.color, background: done ? task.color : undefined }}
      >
        {done && <Check className="size-3.5" strokeWidth={3} />}
      </button>
      <button onClick={() => openDialog({ kind: "task", target: { id: task.id } })} className="min-w-0 flex-1 text-left">
        <div className={cn("truncate text-[15px] font-medium", done && "text-subtle line-through")}>{task.summary || t("cal.noTitle")}</div>
        {(dueText || task.notes) && (
          <div className={cn("flex items-center gap-1.5 text-[12.5px]", g === "overdue" && !done ? "font-semibold text-danger" : "text-muted")}>
            {dueText}
            {task.notes && <StickyNote className="size-3 text-subtle" />}
          </div>
        )}
      </button>
      {task.priority > 0 && task.priority <= 4 && <Flag className="size-4 shrink-0 text-danger" />}
    </div>
  );
}

export function useTaskMenu() {
  const { t } = useT();
  const qc = useQueryClient();
  const lists = useCollections("tasks");
  return (task: Todo): MenuItem[] => {
    const run = async (todo: TodoInput, collectionId?: number) => {
      try {
        await api(`/dav/todos/${task.id}`, { method: "PUT", body: { todo, collectionId } });
      } catch (e) {
        toast({ text: errorMessage(t, e), tone: "danger" });
      }
      void invalidateDav(qc);
    };
    const day = (n: number) => localToAllDay(addDays(startOfDay(Date.now()), n));
    return [
      { label: task.done ? t("tasks.markOpen") : t("tasks.markDone"), icon: <Check />, onClick: () => void run({ done: !task.done }) },
      { label: t("common.edit"), icon: <Pencil />, onClick: () => openDialog({ kind: "task", target: { id: task.id } }) },
      {
        label: t("tasks.due"),
        icon: <CalendarClock />,
        separator: true,
        items: [
          { label: t("common.today"), onClick: () => void run({ due: day(0), dueAllDay: true }) },
          { label: t("tasks.tomorrow"), onClick: () => void run({ due: day(1), dueAllDay: true }) },
          { label: t("tasks.nextWeek"), onClick: () => void run({ due: day(7 - ((new Date().getDay() + 6) % 7)), dueAllDay: true }) },
          { label: t("tasks.noDate"), onClick: () => void run({ due: null }) },
        ],
      },
      { label: t("tasks.priority"), icon: <Flag />, items: PRIORITIES.map((p) => ({ label: `${task.priority === p.v || (p.v === 1 && task.priority > 0 && task.priority < 5) ? "✓ " : ""}${t(p.k)}`, onClick: () => void run({ priority: p.v }) })) },
      ...(lists.writable.length > 1
        ? [{ label: t("tasks.moveTo"), icon: <FolderInput />, items: lists.writable.filter((l) => l.id !== task.collectionId).map((l) => ({ label: l.name, onClick: () => void run({}, l.id) })) }]
        : []),
      {
        label: t("common.delete"),
        icon: <Trash2 />,
        danger: true,
        separator: true,
        onClick: async () => {
          if (!(await askConfirm({ title: t("tasks.delete"), text: t("tasks.deleteText", { name: task.summary }), confirm: t("common.delete"), danger: true }))) return;
          await api(`/dav/todos/${task.id}`, { method: "DELETE" }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
          void invalidateDav(qc);
        },
      },
    ];
  };
}

/** "Einkaufen morgen" → due tomorrow. */
function quickParse(text: string): TodoInput {
  const words: [RegExp, number][] = [
    [/\s+(heute|today)$/i, 0],
    [/\s+(morgen|tomorrow)$/i, 1],
    [/\s+(übermorgen)$/i, 2],
  ];
  for (const [re, n] of words) if (re.test(text)) return { summary: text.replace(re, ""), due: localToAllDay(addDays(startOfDay(Date.now()), n)), dueAllDay: true };
  return { summary: text };
}

export function TasksPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const sources = useDavSources();
  const lists = useCollections("tasks");
  const open = useTodos(false);
  const [showDone, setShowDone] = useState(false);
  const doneList = useTodos(true);
  const [filter, setFilter] = useState<number | null>(null);
  const [quick, setQuick] = useState("");
  const menu = useTaskMenu();
  const visible = (open.data ?? []).filter((x) => filter === null || x.collectionId === filter);
  const groups = useMemo(() => {
    const order: Group[] = ["overdue", "today", "tomorrow", "week", "later", "none"];
    return order.map((g) => ({ g, items: visible.filter((x) => groupOf(x) === g) })).filter((x) => x.items.length);
  }, [visible]);

  if (sources.data && !lists.list.length)
    return (
      <div className="mail-root flex flex-col items-center justify-center gap-4 p-8 text-center">
        <span className="inline-flex size-16 items-center justify-center rounded-3xl bg-accent-gradient text-white shadow-float"><ListTodo className="size-8" /></span>
        <div>
          <h2 className="font-display text-[22px] font-extrabold">{t("tasks.emptyTitle")}</h2>
          <p className="mt-1 max-w-sm text-[14.5px] text-muted">{t("tasks.emptyText")}</p>
        </div>
        <Link to="/settings/dav"><Button variant="primary" size="lg">{t("dav.connect")}</Button></Link>
      </div>
    );

  const add = async () => {
    const text = quick.trim();
    const target = filter ?? lists.writable[0]?.id;
    if (!text || !target) return;
    setQuick("");
    try {
      await api("/dav/todos", { body: { collectionId: target, todo: quickParse(text) } });
      void invalidateDav(qc);
    } catch (e) {
      setQuick(text);
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const label: Record<Group, string> = {
    overdue: t("tasks.g.overdue"), today: t("common.today"), tomorrow: t("tasks.tomorrow"), week: t("tasks.g.week"), later: t("tasks.g.later"), none: t("tasks.noDate"),
  };

  return (
    <div className="mail-root flex flex-col">
      <div className="mx-auto flex w-full max-w-3xl min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-3 pt-3 pb-2 md:px-4">
          <div className="flex items-center gap-1">
            <h1 className="min-w-0 flex-1 truncate font-display text-[24px] leading-tight font-extrabold tracking-tight md:text-[26px]">{t("nav.tasks")}</h1>
            <button
              onClick={async () => {
                await api("/dav/sync", { body: {} }).catch(() => undefined);
                void invalidateDav(qc);
              }}
              className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg"
              title={t("common.refresh")}
            >
              <RefreshCw className={cn("size-[19px]", open.isFetching && "animate-spin")} />
            </button>
            <button onClick={() => openDialog({ kind: "task", target: { collectionId: filter ?? undefined } })} className="rounded-xl p-2 text-accent hover:bg-accent-soft" title={t("tasks.new")}>
              <Plus className="size-[21px]" />
            </button>
          </div>
          {lists.list.length > 1 && (
            <div className="no-scrollbar mt-2 flex gap-1.5 overflow-x-auto">
              {[{ id: null as number | null, name: t("mail.area.all"), color: "" }, ...lists.list].map((l) => (
                <button
                  key={l.id ?? "all"}
                  onClick={() => setFilter(l.id)}
                  className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-semibold", filter === l.id ? "bg-accent text-white" : "bg-surface-2 text-muted hover:text-fg")}
                >
                  {l.color && <span className="size-2 rounded-full" style={{ background: l.color }} />}
                  {l.name}
                </button>
              ))}
            </div>
          )}
          <form
            className="mt-2 flex h-11 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 focus-within:border-accent focus-within:ring-4 focus-within:ring-accent-soft"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <Plus className="size-4 shrink-0 text-subtle" />
            <input value={quick} onChange={(e) => setQuick(e.target.value)} placeholder={t("tasks.quickAdd")} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-subtle" />
            {quick && <button type="button" onClick={() => setQuick("")} className="text-subtle"><X className="size-4" /></button>}
          </form>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-line bg-surface pb-28 md:pb-6">
          {open.isLoading ? (
            <div className="flex justify-center py-16"><Spinner /></div>
          ) : !groups.length ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-muted">
              <CheckSquare className="size-10 opacity-40" />
              <p className="text-[14.5px]">{t("tasks.allDone")}</p>
            </div>
          ) : (
            groups.map(({ g, items }) => (
              <div key={g}>
                <div className={cn("sticky top-0 z-10 border-b border-line bg-surface-2/95 px-4 py-1.5 text-[12.5px] font-bold backdrop-blur", g === "overdue" ? "text-danger" : "text-subtle")}>
                  {label[g]} <span className="font-semibold opacity-70">{items.length}</span>
                </div>
                {items.map((x) => <TaskRow key={x.id} t={x} menu={() => menu(x)} />)}
              </div>
            ))
          )}
          <button onClick={() => setShowDone(!showDone)} className="w-full px-4 py-3 text-left text-[13.5px] font-semibold text-accent">
            {showDone ? t("tasks.hideDone") : t("tasks.showDone")}
          </button>
          {showDone && (doneList.data ?? []).filter((x) => filter === null || x.collectionId === filter).map((x) => <TaskRow key={`d${x.id}`} t={x} menu={() => menu(x)} />)}
        </div>
      </div>
    </div>
  );
}
