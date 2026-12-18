import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, CalendarDays, Clock, MapPin, Pencil, Repeat, StickyNote, Trash2, Users } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { allDayToLocal, invalidateDav, localToAllDay, useCollections, useEvent, type EventInput, type Occurrence } from "@/lib/dav";
import { toast } from "@/components/Toast";
import { Button, Field, Input, Modal, Spinner, Toggle, cn } from "@/components/ui";

export type EventTarget =
  | { mode: "new"; start: number; end?: number; allDay?: boolean; collectionId?: number; summary?: string; description?: string; location?: string }
  | { mode: "view" | "edit"; occurrence: Occurrence };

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

const REPEATS: { value: string; key: MessageKey }[] = [
  { value: "", key: "cal.repeat.none" },
  { value: "FREQ=DAILY", key: "cal.repeat.daily" },
  { value: "FREQ=WEEKLY", key: "cal.repeat.weekly" },
  { value: "FREQ=MONTHLY", key: "cal.repeat.monthly" },
  { value: "FREQ=YEARLY", key: "cal.repeat.yearly" },
];
const ALARMS: { value: number | null; key: MessageKey }[] = [
  { value: null, key: "cal.alarm.none" },
  { value: 0, key: "cal.alarm.atStart" },
  { value: 5, key: "cal.alarm.5" },
  { value: 15, key: "cal.alarm.15" },
  { value: 30, key: "cal.alarm.30" },
  { value: 60, key: "cal.alarm.60" },
  { value: 1440, key: "cal.alarm.1440" },
];

export function formatRange(o: { start: number; end: number; allDay: boolean }, locale: string) {
  if (o.allDay) {
    const s = allDayToLocal(o.start);
    const e = allDayToLocal(o.end) - 864e5;
    const f = (x: number) => new Date(x).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "long", year: "numeric" });
    return e > s ? `${f(s)} – ${f(e)}` : f(s);
  }
  const s = new Date(o.start);
  const e = new Date(o.end);
  const day = s.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "long", year: "numeric" });
  const t = (d: Date) => d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return s.toDateString() === e.toDateString() ? `${day}, ${t(s)} – ${t(e)}` : `${day}, ${t(s)} – ${e.toLocaleDateString(locale, { day: "numeric", month: "short" })} ${t(e)}`;
}

function Form({ target, onClose }: { target: EventTarget; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const cols = useCollections("calendar");
  const occ = target.mode === "new" ? null : target.occurrence;
  const detail = useEvent(occ?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<null | {
    summary: string; location: string; description: string; allDay: boolean; sDate: string; sTime: string; eDate: string; eTime: string;
    rrule: string; alarm: number | null; collectionId: number;
  }>(null);

  useEffect(() => {
    if (f) return;
    if (target.mode === "new") {
      const allDay = !!target.allDay;
      const start = target.start;
      const end = target.end ?? (allDay ? start : start + 3600e3);
      setF({
        summary: target.summary ?? "", location: target.location ?? "", description: target.description ?? "", allDay,
        sDate: dateStr(start), sTime: timeStr(start), eDate: dateStr(end), eTime: timeStr(end), rrule: "", alarm: null,
        collectionId: target.collectionId ?? cols.writable[0]?.id ?? 0,
      });
    } else if (detail.data && occ) {
      const d = detail.data;
      // The edited repeat's own times; the series shifts by the same amount.
      const s = occ.allDay ? allDayToLocal(occ.start) : occ.start;
      const e = occ.allDay ? allDayToLocal(occ.end) - 864e5 : occ.end;
      setF({
        summary: d.summary, location: d.location, description: d.description, allDay: d.allDay, sDate: dateStr(s), sTime: timeStr(s), eDate: dateStr(e), eTime: timeStr(e),
        rrule: d.rrule, alarm: d.alarm, collectionId: d.collectionId,
      });
    }
  }, [f, target, detail.data, occ, cols.writable]);

  if (!f) return <div className="flex justify-center py-10"><Spinner /></div>;
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });

  const save = async () => {
    let start = f.allDay ? localToAllDay(join(f.sDate, "00:00")) : join(f.sDate, f.sTime);
    let end = f.allDay ? localToAllDay(join(f.eDate, "00:00")) + 864e5 : join(f.eDate, f.eTime);
    if (end < start) end = f.allDay ? start + 864e5 : start + 3600e3;
    const known = REPEATS.some((r) => r.value === f.rrule);
    const input: EventInput = { summary: f.summary.trim(), location: f.location.trim(), description: f.description, start, end, allDay: f.allDay, alarm: f.alarm };
    // A custom repeat rule from another app stays as it is unless a different one is picked.
    if (known || target.mode === "new") input.rrule = f.rrule;
    setBusy(true);
    try {
      if (target.mode === "new") await api("/dav/events", { body: { collectionId: f.collectionId, event: input } });
      else {
        const o = target.occurrence;
        await api(`/dav/events/${o.id}`, {
          method: "PUT",
          body: { event: input, occurrenceStart: o.recurring ? o.start : undefined, collectionId: f.collectionId !== o.collectionId ? f.collectionId : undefined },
        });
      }
      void invalidateDav(qc);
      toast({ text: t("common.saved") });
      onClose();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
    void start;
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Input value={f.summary} onChange={(e) => set({ summary: e.target.value })} placeholder={t("cal.title")} autoFocus className="text-[17px] font-semibold" />
      <Input value={f.location} onChange={(e) => set({ location: e.target.value })} placeholder={t("cal.location")} />
      <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
        {t("cal.allDay")}
        <Toggle checked={f.allDay} onChange={(allDay) => set({ allDay })} />
      </label>
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
        <span className="w-12 text-[13px] font-semibold text-subtle">{t("cal.starts")}</span>
        <Input type="date" value={f.sDate} onChange={(e) => {
          // Moving the start moves the end along.
          const delta = join(e.target.value, "12:00") - join(f.sDate, "12:00");
          set({ sDate: e.target.value, eDate: dateStr(join(f.eDate, "12:00") + delta) });
        }} />
        {!f.allDay ? <Input type="time" value={f.sTime} onChange={(e) => {
          const delta = join(f.sDate, e.target.value) - join(f.sDate, f.sTime);
          const ne = join(f.eDate, f.eTime) + delta;
          set({ sTime: e.target.value, eDate: dateStr(ne), eTime: timeStr(ne) });
        }} className="w-[110px]" /> : <span />}
        <span className="w-12 text-[13px] font-semibold text-subtle">{t("cal.ends")}</span>
        <Input type="date" value={f.eDate} onChange={(e) => set({ eDate: e.target.value })} />
        {!f.allDay ? <Input type="time" value={f.eTime} onChange={(e) => set({ eTime: e.target.value })} className="w-[110px]" /> : <span />}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("cal.repeat")}>
          {(id) => (
            <select id={id} value={REPEATS.some((r) => r.value === f.rrule) ? f.rrule : "__custom"} onChange={(e) => e.target.value !== "__custom" && set({ rrule: e.target.value })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
              {REPEATS.map((r) => <option key={r.value} value={r.value}>{t(r.key)}</option>)}
              {!REPEATS.some((r) => r.value === f.rrule) && <option value="__custom">{t("cal.repeat.custom")}</option>}
            </select>
          )}
        </Field>
        <Field label={t("cal.alarm")}>
          {(id) => (
            <select id={id} value={f.alarm === null ? "" : String(f.alarm)} onChange={(e) => set({ alarm: e.target.value === "" ? null : Number(e.target.value) })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
              {ALARMS.map((a) => <option key={String(a.value)} value={a.value === null ? "" : String(a.value)}>{t(a.key)}</option>)}
              {f.alarm !== null && !ALARMS.some((a) => a.value === f.alarm) && <option value={String(f.alarm)}>{t("cal.alarm.custom", { n: f.alarm })}</option>}
            </select>
          )}
        </Field>
      </div>
      {cols.writable.length > 0 && (
        <Field label={t("cal.calendar")}>
          {(id) => (
            <select id={id} value={f.collectionId} onChange={(e) => set({ collectionId: Number(e.target.value) })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
              {cols.writable.map((c) => <option key={c.id} value={c.id}>{cols.writable.some((o) => o.source.id !== c.source.id) ? `${c.source.label} – ` : ""}{c.name}</option>)}
            </select>
          )}
        </Field>
      )}
      <textarea value={f.description} onChange={(e) => set({ description: e.target.value })} rows={3} placeholder={t("cal.notes")} className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-[15px] outline-none focus:border-accent" />
      {occ?.recurring && <p className="text-[12.5px] text-subtle">{t("cal.seriesHint")}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!f.collectionId}>{t("common.save")}</Button>
      </div>
    </form>
  );
}

export async function deleteOccurrence(o: Occurrence, which: "one" | "all") {
  await api(`/dav/events/${o.id}${which === "one" && o.rid ? `?rid=${encodeURIComponent(o.rid)}` : ""}`, { method: "DELETE" });
}

function View({ o, onEdit, onClose }: { o: Occurrence; onEdit: () => void; onClose: () => void }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const d = useEvent(o.id);
  const cols = useCollections("calendar");
  const col = cols.list.find((c) => c.id === o.collectionId);
  const [confirming, setConfirming] = useState(false);
  const del = async (which: "one" | "all") => {
    try {
      await deleteOccurrence(o, which);
      void invalidateDav(qc);
      toast({ text: t("cal.deleted") });
      onClose();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const line = (icon: React.ReactNode, v: React.ReactNode) => (
    <div className="flex gap-3 text-[14.5px]">
      <span className="mt-0.5 shrink-0 text-subtle [&>svg]:size-[18px]">{icon}</span>
      <div className="min-w-0 flex-1 break-words">{v}</div>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <span className="mt-1.5 size-3 shrink-0 rounded-full" style={{ background: o.color }} />
        <h3 className="min-w-0 flex-1 text-[19px] leading-snug font-bold">{o.summary || t("cal.noTitle")}</h3>
      </div>
      {line(<Clock />, formatRange(o, locale))}
      {o.recurring && line(<Repeat />, t("cal.isRecurring"))}
      {o.location && line(<MapPin />, <a className="text-accent" href={`https://maps.apple.com/?q=${encodeURIComponent(o.location)}`} target="_blank" rel="noopener">{o.location}</a>)}
      {col && line(<CalendarDays />, `${col.source.label} – ${col.name}`)}
      {d.data?.alarm != null && line(<Bell />, t("cal.alarmBefore", { n: d.data.alarm }))}
      {!!d.data?.attendees.length && line(<Users />, d.data.attendees.map((a) => a.name || a.email).join(", "))}
      {d.data?.description && line(<StickyNote />, <span className="whitespace-pre-line">{d.data.description}</span>)}
      {confirming ? (
        <div className="space-y-2 rounded-2xl bg-surface-2 p-3">
          <p className="text-[14px] font-semibold">{t("cal.deleteWhich")}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
            <Button size="sm" variant="danger" onClick={() => void del("one")}>{t("cal.deleteOne")}</Button>
            <Button size="sm" variant="danger" onClick={() => void del("all")}>{t("cal.deleteAll")}</Button>
          </div>
        </div>
      ) : (
        <div className={cn("flex justify-end gap-2 pt-2", col?.readOnly && "hidden")}>
          <Button
            variant="danger"
            icon={<Trash2 className="size-4" />}
            onClick={() => (o.recurring ? setConfirming(true) : void del("all"))}
          >
            {t("common.delete")}
          </Button>
          <Button variant="primary" icon={<Pencil className="size-4" />} onClick={onEdit}>{t("common.edit")}</Button>
        </div>
      )}
    </div>
  );
}

export function EventDialog({ target, onClose }: { target: EventTarget; onClose: () => void }) {
  const { t } = useT();
  const [mode, setMode] = useState(target.mode);
  const title = mode === "new" ? t("cal.newEvent") : mode === "edit" ? t("cal.editEvent") : t("cal.event");
  return (
    <Modal open onClose={onClose} title={title}>
      {mode === "view" && target.mode !== "new" ? (
        <View o={target.occurrence} onEdit={() => setMode("edit")} onClose={onClose} />
      ) : (
        <Form target={mode === "edit" && target.mode !== "new" ? { mode: "edit", occurrence: target.occurrence } : target} onClose={onClose} />
      )}
    </Modal>
  );
}
