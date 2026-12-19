import { useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, MessagesSquare, Pencil, Play, Plus, Power, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { listDate } from "@/lib/mail";
import { contextMenu } from "@/components/Menu";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Card, Field, Input, Modal, Section, Segmented, Spinner, Toggle, cn } from "@/components/ui";

type Schedule =
  | { kind: "daily"; time: string }
  | { kind: "weekly"; time: string; days: number[] }
  | { kind: "monthly"; time: string; day: number }
  | { kind: "hourly"; every: number };
export interface Automation {
  id: number;
  name: string;
  prompt: string;
  schedule: Schedule;
  autoApply: boolean;
  notify: boolean;
  enabled: boolean;
  nextRun: number | null;
  lastRun: number | null;
  lastState: string;
  lastChat: string | null;
}
type Draft = Omit<Automation, "id" | "nextRun" | "lastRun" | "lastState" | "lastChat">;

const KEY = ["ai", "automations"];
const DAYS_DE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const DAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function useScheduleText() {
  const { t, locale } = useT();
  const days = locale === "en" ? DAYS_EN : DAYS_DE;
  return (s: Schedule) => {
    if (s.kind === "hourly") return t("auto.sched.hourlyText", { n: s.every });
    if (s.kind === "daily") return t("auto.sched.dailyText", { time: s.time });
    if (s.kind === "monthly") return t("auto.sched.monthlyText", { day: s.day, time: s.time });
    const d = [...s.days].sort();
    const list = d.length === 7 ? t("auto.sched.everyDay") : d.join() === "0,1,2,3,4" ? t("auto.sched.workdays") : d.map((x) => days[x]).join(", ");
    return t("auto.sched.weeklyText", { days: list, time: s.time });
  };
}

function Editor({ initial, onClose }: { initial: Automation | null; onClose: () => void }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(
    initial
      ? { name: initial.name, prompt: initial.prompt, schedule: initial.schedule, autoApply: initial.autoApply, notify: initial.notify, enabled: initial.enabled }
      : { name: "", prompt: "", schedule: { kind: "weekly", time: "07:00", days: [0] }, autoApply: false, notify: true, enabled: true },
  );
  const [busy, setBusy] = useState(false);
  const s = d.schedule;
  const time = "time" in s ? s.time : "07:00";
  const setKind = (kind: Schedule["kind"]) =>
    setD({
      ...d,
      schedule:
        kind === "hourly" ? { kind, every: 4 } : kind === "daily" ? { kind, time } : kind === "monthly" ? { kind, time, day: 1 } : { kind, time, days: "days" in s ? s.days : [0] },
    });
  const save = async () => {
    setBusy(true);
    try {
      if (initial) await api(`/ai/automations/${initial.id}`, { method: "PATCH", body: d });
      else await api("/ai/automations", { body: d });
      void qc.invalidateQueries({ queryKey: KEY });
      onClose();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const days = locale === "en" ? DAYS_EN : DAYS_DE;
  return (
    <Modal open onClose={onClose} title={initial ? t("auto.edit") : t("auto.new")}>
      <div className="space-y-4">
        <Field label={t("auto.name")}>{(id) => <Input id={id} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder={t("auto.namePlaceholder")} />}</Field>
        <Field label={t("auto.prompt")} hint={t("auto.promptHint")}>
          {(id) => (
            <textarea
              id={id}
              value={d.prompt}
              onChange={(e) => setD({ ...d, prompt: e.target.value })}
              rows={6}
              placeholder={t("auto.promptPlaceholder")}
              className="w-full resize-y rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[15px] outline-none focus:border-accent focus:ring-4 focus:ring-accent-soft"
            />
          )}
        </Field>
        <div className="space-y-2">
          <div className="text-[13px] font-medium text-muted">{t("auto.when")}</div>
          <Segmented
            value={s.kind}
            onChange={setKind}
            className="w-full"
            options={[
              { value: "daily", label: t("auto.sched.daily") },
              { value: "weekly", label: t("auto.sched.weekly") },
              { value: "monthly", label: t("auto.sched.monthly") },
              { value: "hourly", label: t("auto.sched.hourly") },
            ]}
          />
          {s.kind === "weekly" && (
            <div className="flex flex-wrap gap-1.5">
              {days.map((label, i) => {
                const on = s.days.includes(i);
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setD({ ...d, schedule: { ...s, days: on ? (s.days.length > 1 ? s.days.filter((x) => x !== i) : s.days) : [...s.days, i] } })}
                    className={cn("h-9 min-w-11 rounded-full border px-3 text-[13.5px] font-semibold", on ? "border-accent bg-accent-soft text-fg" : "border-line text-muted")}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[14px] text-muted">
            {s.kind === "monthly" && (
              <>
                {t("auto.onDay")}
                <Input type="number" min={1} max={28} value={s.day} onChange={(e) => setD({ ...d, schedule: { ...s, day: Math.min(28, Math.max(1, Number(e.target.value) || 1)) } })} className="w-20" />
              </>
            )}
            {s.kind === "hourly" ? (
              <>
                {t("auto.every")}
                <Input type="number" min={1} max={24} value={s.every} onChange={(e) => setD({ ...d, schedule: { kind: "hourly", every: Math.min(24, Math.max(1, Number(e.target.value) || 1)) } })} className="w-20" />
                {t("auto.hours")}
              </>
            ) : (
              <>
                {t("auto.at")}
                <Input type="time" value={time} onChange={(e) => e.target.value && setD({ ...d, schedule: { ...s, time: e.target.value } as Schedule })} className="w-32" />
              </>
            )}
          </div>
        </div>
        <div className="divide-y divide-line rounded-2xl border border-line">
          <label className="flex items-start gap-3 p-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-semibold">{t("auto.autoApply")}</div>
              <div className="text-[12.5px] text-subtle">{t("auto.autoApplyHint")}</div>
            </div>
            <Toggle checked={d.autoApply} onChange={(v) => setD({ ...d, autoApply: v })} />
          </label>
          <label className="flex items-start gap-3 p-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-semibold">{t("auto.notify")}</div>
              <div className="text-[12.5px] text-subtle">{t("auto.notifyHint")}</div>
            </div>
            <Toggle checked={d.notify} onChange={(v) => setD({ ...d, notify: v })} />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!d.name.trim() || !d.prompt.trim()} onClick={() => void save()}>
            {t("common.save")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Claude automations: a free instruction on a schedule. Settings → Claude. */
export function AutomationsSection() {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const text = useScheduleText();
  const list = useQuery({
    queryKey: KEY,
    queryFn: () => api<Automation[]>("/ai/automations"),
    refetchInterval: (q) => (q.state.data?.some((a) => a.lastState === "running") ? 4000 : 30_000),
  });
  const [editing, setEditing] = useState<Automation | null | "new">(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });
  const runNow = async (a: Automation) => {
    try {
      const r = await api<{ chatId: string }>(`/ai/automations/${a.id}/run`, { body: {} });
      refresh();
      void qc.invalidateQueries({ queryKey: ["ai", "chats"] });
      toast({ text: t("auto.started", { name: a.name }), action: { label: t("ai.chats.open"), run: () => navigate(`/claude/${r.chatId}`) } });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const toggle = async (a: Automation, enabled: boolean) => {
    await api(`/ai/automations/${a.id}`, { method: "PATCH", body: { enabled } }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
    refresh();
  };
  const remove = async (a: Automation) => {
    if (!(await askConfirm({ title: t("auto.delete"), text: t("auto.deleteText", { name: a.name }), confirm: t("auto.delete"), danger: true }))) return;
    await api(`/ai/automations/${a.id}`, { method: "DELETE" });
    refresh();
  };
  const menu = (a: Automation) => [
    { label: t("auto.runNow"), icon: <Play />, onClick: () => void runNow(a) },
    { label: t("auto.edit"), icon: <Pencil />, onClick: () => setEditing(a) },
    ...(a.lastChat ? [{ label: t("auto.openLast"), icon: <MessagesSquare />, onClick: () => navigate(`/claude/${a.lastChat}`) }] : []),
    { label: a.enabled ? t("auto.pause") : t("auto.resume"), icon: <Power />, onClick: () => void toggle(a, !a.enabled) },
    { label: t("auto.delete"), icon: <Trash2 />, danger: true, separator: true, onClick: () => void remove(a) },
  ];
  const when = (ts: number) => `${listDate(ts, locale)} ${new Date(ts).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`;
  const stateText = (a: Automation) =>
    a.lastState === "running"
      ? t("auto.state.running")
      : a.lastState === "idle"
        ? t("auto.state.done")
        : a.lastState.startsWith("error") || a.lastState === "interrupted"
          ? t("auto.state.failed")
          : a.lastState === "stopped"
            ? t("auto.state.stopped")
            : "";

  return (
    <Section title={t("auto.title")} description={t("auto.intro")}>
      <Card className="divide-y divide-line">
        {list.isLoading && (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        )}
        {list.data?.map((a) => (
          <div key={a.id} className={cn("flex items-start gap-3 p-4", !a.enabled && "opacity-60")} {...contextMenu(() => menu(a))}>
            <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <CalendarClock className="size-[18px]" />
            </span>
            <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(a)}>
              <div className="flex items-center gap-2">
                <span className="truncate text-[15px] font-semibold">{a.name}</span>
                {a.autoApply && <span className="shrink-0 rounded-full bg-warning-soft px-2 py-0.5 text-[11.5px] font-semibold text-warning">{t("auto.badgeAuto")}</span>}
              </div>
              <div className="text-[13px] text-muted">{text(a.schedule)}</div>
              <div className="mt-0.5 text-[12.5px] text-subtle">
                {a.enabled && a.nextRun ? t("auto.next", { when: when(a.nextRun) }) : t("auto.paused")}
                {a.lastRun ? ` · ${t("auto.last", { when: when(a.lastRun) })}${stateText(a) ? ` (${stateText(a)})` : ""}` : ""}
              </div>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <button onClick={() => void runNow(a)} title={t("auto.runNow")} disabled={a.lastState === "running"} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40">
                {a.lastState === "running" ? <Spinner className="size-4 text-accent" /> : <Play className="size-4" />}
              </button>
              <Toggle checked={a.enabled} onChange={(v) => void toggle(a, v)} label={t("auto.enabled")} />
            </div>
          </div>
        ))}
        {list.data && !list.data.length && <p className="p-4 text-[14px] text-subtle">{t("auto.empty")}</p>}
        <div className="p-3">
          <Button icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>
            {t("auto.new")}
          </Button>
        </div>
      </Card>
      {editing && <Editor initial={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}
