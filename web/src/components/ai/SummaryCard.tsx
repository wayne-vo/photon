import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, CheckCircle2, ChevronDown, ChevronUp, ListTodo, RefreshCw, Sparkles, X } from "lucide-react";
import { openDialog } from "@/lib/dialogs";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api } from "@/lib/api";
import type { Analysis } from "@/lib/ai";
import { errorMessage, useT } from "@/lib/i18n";
import { Spinner, cn } from "@/components/ui";
import { contextMenu, copyText } from "@/components/Menu";
import { toast } from "@/components/Toast";

/** Claude's briefing above a mail: summary, key facts, to-dos and reply ideas. */
export function SummaryCard({ id, onReply, onClose, showReplies = true }: { id: number; onReply: (instruction: string) => void; onClose: () => void; showReplies?: boolean }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(true);
  const q = useQuery({
    queryKey: ["ai", "analyze", id],
    queryFn: () => api<Analysis>("/ai/analyze", { body: { id } }),
    staleTime: Infinity,
    retry: false,
  });
  const refresh = async () => {
    qc.setQueryData(["ai", "analyze", id], undefined);
    await qc.fetchQuery({ queryKey: ["ai", "analyze", id], queryFn: () => api<Analysis>("/ai/analyze", { body: { id, force: true } }) }).catch(() => undefined);
  };
  const a = q.data;
  const due = (d?: string) => {
    if (!d) return null;
    const ts = Date.parse(d);
    if (!Number.isFinite(ts)) return d;
    return new Date(ts).toLocaleString(locale, d.includes("T") ? { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "short" });
  };
  return (
    <section
      className="relative overflow-hidden rounded-3xl border border-accent/25 bg-surface shadow-card"
      {...contextMenu(() =>
        a
          ? [
              { label: t("common.copy"), onClick: () => void copyText([a.summary, ...a.points.map((p) => `• ${p}`)].join("\n"), () => toast({ text: t("common.copied") })) },
              { label: t("ai.refresh"), icon: <RefreshCw />, onClick: () => void refresh() },
              { label: t("ai.hide"), icon: <X />, onClick: onClose },
            ]
          : null,
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-accent-soft to-transparent" aria-hidden />
      <div className="relative flex items-center gap-2 px-4 pt-3 pb-1">
        <span className="inline-flex size-6 items-center justify-center rounded-lg bg-accent-gradient text-white">
          <Sparkles className="size-3.5" />
        </span>
        <span className="text-[13px] font-bold tracking-wide text-accent">{t("ai.summary")}</span>
        {a?.priority === "high" && <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[11.5px] font-bold text-danger">{t("ai.priority.high")}</span>}
        {a?.needsReply && <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11.5px] font-bold text-warning">{t("ai.needsReply")}</span>}
        <div className="flex-1" />
        {a && (
          <button onClick={() => void refresh()} title={t("ai.refresh")} className="rounded-lg p-1.5 text-subtle hover:bg-surface-2 hover:text-fg">
            <RefreshCw className={cn("size-3.5", q.isFetching && "animate-spin")} />
          </button>
        )}
        <button onClick={() => setOpen(!open)} className="rounded-lg p-1.5 text-subtle hover:bg-surface-2 hover:text-fg">
          {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
        <button onClick={onClose} title={t("ai.hide")} className="rounded-lg p-1.5 text-subtle hover:bg-surface-2 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      {open && (
        <div className="relative px-4 pb-4">
          {q.isLoading || (q.isFetching && !a) ? (
            <div className="flex items-center gap-2 py-3 text-[14px] text-muted">
              <Spinner className="size-4" /> {t("ai.reading")}
            </div>
          ) : q.isError ? (
            <div className="py-2 text-[14px] text-danger">
              {errorMessage(t, q.error)}{" "}
              {(q.error as { code?: string })?.code === "ai_no_key" && (
                <button onClick={() => navigate("/settings/claude")} className="font-semibold text-accent">
                  {t("ai.setup")}
                </button>
              )}
            </div>
          ) : a ? (
            <>
              <p className="text-[15px] leading-relaxed">{a.summary}</p>
              {a.points.length > 0 && (
                <ul className="mt-2 space-y-1 text-[14px] text-fg/90">
                  {a.points.map((p, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent" />
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              )}
              {a.todos.length > 0 && (
                <div className="mt-3 space-y-1.5">
                  {a.todos.map((td, i) => (
                    <div key={i} className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-[14px]">
                      <CheckCircle2 className="size-4 shrink-0 text-accent" />
                      <span className="min-w-0 flex-1">{td.text}</span>
                      {td.due && <span className="shrink-0 text-[12.5px] font-semibold text-muted">{due(td.due)}</span>}
                      {td.due && Number.isFinite(Date.parse(td.due)) && (
                        <button
                          title={t("ai.toCalendar")}
                          onClick={() => openDialog({ kind: "event", target: { mode: "new", start: Date.parse(td.due!), allDay: !td.due!.includes("T"), summary: td.text } })}
                          className="shrink-0 rounded-lg p-1 text-muted hover:bg-surface hover:text-accent"
                        >
                          <CalendarPlus className="size-4" />
                        </button>
                      )}
                      <button
                        title={t("ai.toTask")}
                        onClick={() => {
                          const due = td.due ? Date.parse(td.due) : NaN;
                          openDialog({ kind: "task", target: { summary: td.text, due: Number.isFinite(due) ? due : null, dueAllDay: !!td.due && !td.due.includes("T"), url: `${location.origin}/m/inbox/${id}` } });
                        }}
                        className="shrink-0 rounded-lg p-1 text-muted hover:bg-surface hover:text-accent"
                      >
                        <ListTodo className="size-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {showReplies && a.replies.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {a.replies.map((r, i) => (
                    <button
                      key={i}
                      onClick={() => onReply(r.instruction)}
                      title={r.instruction}
                      className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-3 py-1.5 text-[13px] font-semibold text-accent hover:border-accent"
                    >
                      <Sparkles className="size-3.5" />
                      {r.label}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
