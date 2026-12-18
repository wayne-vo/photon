import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { allDayToLocal, invalidateDav, localToAllDay, useCollections, useTodo, type TodoInput } from "@/lib/dav";
import type { TaskTarget } from "@/lib/dialogs";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Field, Input, Modal, Spinner, Toggle } from "@/components/ui";

const pad = (n: number) => String(n).padStart(2, "0");
const dateStr = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const timeStr = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const join = (date: string, time: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = (time || "00:00").split(":").map(Number);
  return new Date(y, m - 1, d, h, mi).getTime();
};

export const PRIORITIES: { v: number; k: MessageKey }[] = [
  { v: 0, k: "tasks.prio.none" },
  { v: 1, k: "tasks.prio.high" },
  { v: 5, k: "tasks.prio.medium" },
  { v: 9, k: "tasks.prio.low" },
];
const prioBucket = (p: number) => (p === 0 ? 0 : p <= 4 ? 1 : p === 5 ? 5 : 9);

export function TaskDialog({ target, onClose }: { target: TaskTarget; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const lists = useCollections("tasks");
  const existing = useTodo(target.id ?? null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<null | { summary: string; description: string; hasDue: boolean; date: string; time: string; withTime: boolean; priority: number; collectionId: number }>(null);

  useEffect(() => {
    if (f) return;
    const src = target.id ? existing.data : undefined;
    if (target.id && !src) return;
    const due = src ? (src.due === null ? null : src.dueAllDay ? allDayToLocal(src.due) : src.due) : target.due ?? null;
    const allDay = src ? src.dueAllDay : target.dueAllDay ?? true;
    setF({
      summary: src?.summary ?? target.summary ?? "",
      description: src?.description ?? target.description ?? "",
      hasDue: due !== null,
      date: dateStr(due ?? Date.now()),
      time: due !== null && !allDay ? timeStr(due) : "09:00",
      withTime: due !== null && !allDay,
      priority: prioBucket(src?.priority ?? 0),
      collectionId: src?.collectionId ?? target.collectionId ?? lists.writable[0]?.id ?? 0,
    });
  }, [f, target, existing.data, lists.writable]);

  if (!f) return <Modal open onClose={onClose} title={t("tasks.task")}><div className="flex justify-center py-8"><Spinner /></div></Modal>;
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });

  const save = async () => {
    const input: TodoInput = {
      summary: f.summary.trim(),
      description: f.description,
      due: f.hasDue ? (f.withTime ? join(f.date, f.time) : localToAllDay(join(f.date, "00:00"))) : null,
      dueAllDay: !f.withTime,
      priority: f.priority,
      ...(target.url ? { url: target.url } : {}),
    };
    setBusy(true);
    try {
      if (target.id) {
        const prev = existing.data!.collectionId;
        await api(`/dav/todos/${target.id}`, { method: "PUT", body: { todo: input, collectionId: f.collectionId !== prev ? f.collectionId : undefined } });
      } else await api("/dav/todos", { body: { collectionId: f.collectionId, todo: input } });
      void invalidateDav(qc);
      toast({ text: t("common.saved") });
      onClose();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  if (!lists.writable.length && !target.id)
    return (
      <Modal open onClose={onClose} title={t("tasks.new")}>
        <p className="text-[14.5px] text-muted">{t("tasks.noLists")}</p>
        <div className="mt-4 flex justify-end">
          <Button variant="primary" onClick={() => { onClose(); window.location.href = "/settings/dav"; }}>{t("dav.connect")}</Button>
        </div>
      </Modal>
    );

  return (
    <Modal open onClose={onClose} title={target.id ? t("tasks.edit") : t("tasks.new")}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input value={f.summary} onChange={(e) => set({ summary: e.target.value })} placeholder={t("tasks.title")} autoFocus className="text-[17px] font-semibold" />
        <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
          {t("tasks.due")}
          <Toggle checked={f.hasDue} onChange={(hasDue) => set({ hasDue })} />
        </label>
        {f.hasDue && (
          <div className="flex flex-wrap items-center gap-2">
            <Input type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} className="w-auto flex-1" />
            {f.withTime && <Input type="time" value={f.time} onChange={(e) => set({ time: e.target.value })} className="w-[110px]" />}
            <label className="flex items-center gap-2 text-[13.5px] text-muted">
              <Toggle checked={f.withTime} onChange={(withTime) => set({ withTime })} /> {t("tasks.withTime")}
            </label>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("tasks.priority")}>
            {(id) => (
              <select id={id} value={f.priority} onChange={(e) => set({ priority: Number(e.target.value) })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
                {PRIORITIES.map((p) => <option key={p.v} value={p.v}>{t(p.k)}</option>)}
              </select>
            )}
          </Field>
          {lists.writable.length > 0 && (
            <Field label={t("tasks.list")}>
              {(id) => (
                <select id={id} value={f.collectionId} onChange={(e) => set({ collectionId: Number(e.target.value) })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
                  {lists.writable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </Field>
          )}
        </div>
        <textarea value={f.description} onChange={(e) => set({ description: e.target.value })} rows={4} placeholder={t("cal.notes")} className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-[15px] outline-none focus:border-accent" />
        <div className="flex items-center justify-end gap-2">
          {target.id && (
            <Button
              type="button"
              variant="danger"
              className="mr-auto"
              onClick={async () => {
                if (!(await askConfirm({ title: t("tasks.delete"), text: t("tasks.deleteText", { name: f.summary }), confirm: t("common.delete"), danger: true }))) return;
                await api(`/dav/todos/${target.id}`, { method: "DELETE" }).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
                void invalidateDav(qc);
                onClose();
              }}
            >
              {t("common.delete")}
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!f.summary.trim() || !f.collectionId}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
