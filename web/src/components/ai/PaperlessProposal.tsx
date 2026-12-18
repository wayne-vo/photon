import { useState } from "react";
import { useNavigate } from "react-router";
import { Check, FileStack, FileText, Mail } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { listDate } from "@/lib/mail";
import { waitForTasks, type TaskState } from "@/lib/paperless";
import { contextMenu } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { Button, cn } from "@/components/ui";

export interface PaperlessItem {
  mailId: number;
  /** Attachment part, or "pdf" = the mail itself as PDF. */
  part: string;
  file: string;
  subject: string;
  fromName: string;
  from: string;
  date: number;
  title: string;
  correspondent: { id: number; name: string } | null;
  documentType: { id: number; name: string } | null;
  tags: { id: number; name: string }[];
  created: string | null;
}
export interface PaperlessPart {
  kind: "paperless";
  title: string;
  items: PaperlessItem[];
  state: "open" | "sending" | "applied" | "dismissed";
  /** Per item: chosen, edited title, and the outcome after sending. */
  off?: number[];
  titles?: Record<number, string>;
  results?: Record<number, "done" | "failed" | "pending">;
}

/** Claude's proposal "file these PDFs in Paperless": tick off, adjust titles, send. */
export function PaperlessProposal({ p, onChange }: { p: PaperlessPart; onChange: (p: PaperlessPart) => void }) {
  const { t, locale } = useT();
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  const off = new Set(p.off ?? []);
  const titles = p.titles ?? {};
  const chosen = p.items.map((_, i) => i).filter((i) => !off.has(i));
  const shown = all ? p.items : p.items.slice(0, 12);
  const open = p.state === "open";

  const send = async () => {
    onChange({ ...p, state: "sending" });
    const tasks: { i: number; task: string; name: string }[] = [];
    const results: Record<number, "done" | "failed" | "pending"> = {};
    for (const i of chosen) {
      const x = p.items[i];
      try {
        const r = await api<{ tasks: { name: string; task: string }[] }>(`/mail/messages/${x.mailId}/paperless`, {
          body: {
            pdf: x.part === "pdf",
            parts: x.part === "pdf" ? [] : [x.part],
            title: (titles[i] ?? x.title).trim(),
            created: x.created,
            tags: x.tags.map((tg) => tg.id),
            correspondent: x.correspondent?.id ?? null,
            documentType: x.documentType?.id ?? null,
            via: "assistant",
          },
        });
        for (const tk of r.tasks) tasks.push({ i, task: tk.task, name: tk.name });
        results[i] = "pending";
      } catch (e) {
        results[i] = "failed";
        toast({ text: `${x.file}: ${errorMessage(t, e)}`, tone: "danger" });
      }
    }
    onChange({ ...p, state: "applied", results });
    toast({ text: t("paperless.sent", { n: tasks.length }) });
    if (!tasks.length) return;
    void waitForTasks(
      tasks.map((x) => x.task),
      (res: TaskState[]) => {
        const next = { ...results };
        res.forEach((r, k) => (next[tasks[k].i] = r.state === "done" ? "done" : r.state === "failed" ? "failed" : "pending"));
        onChange({ ...p, state: "applied", results: next });
        const failed = res.map((r, k) => ({ r, name: tasks[k].name })).filter((x) => x.r.state === "failed");
        const done = res.filter((r) => r.state === "done").length;
        if (failed.length) {
          const f = failed[0].r as Extract<TaskState, { state: "failed" }>;
          toast({ text: `${t("paperless.done", { n: done })} · ${t("paperless.failed", { name: failed[0].name, reason: f.message })}`, tone: "danger", ms: 9000 });
        } else toast({ text: t("paperless.done", { n: done }), ms: 6000 });
      },
    );
  };

  return (
    <div className={cn("rounded-3xl border bg-surface p-3.5 shadow-card", p.state === "applied" ? "border-success/40" : "border-accent/30")}>
      <div className="mb-2.5 flex items-center gap-2">
        <FileStack className="size-4 text-accent" />
        <span className="min-w-0 flex-1 text-[14.5px] font-bold">{p.title || t("paperless.sendTitle")}</span>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line">
        {shown.map((x, i) => {
          const on = !off.has(i);
          const res = p.results?.[i];
          return (
            <div
              key={`${x.mailId}:${x.part}`}
              className={cn("flex gap-2.5 px-3 py-2.5", i > 0 && "border-t border-line", !on && "opacity-50")}
              {...contextMenu(() => [{ label: t("paperless.openMail"), icon: <Mail />, onClick: () => navigate(`/m/inbox/${x.mailId}`) }])}
            >
              <button
                type="button"
                disabled={!open}
                onClick={() => onChange({ ...p, off: on ? [...off, i] : [...off].filter((k) => k !== i) })}
                className={cn("mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border", on ? "border-accent bg-accent text-white" : "border-line-strong")}
                aria-label={x.file}
              >
                {on && <Check className="size-3.5" strokeWidth={3} />}
              </button>
              <div className="min-w-0 flex-1 space-y-1">
                {open ? (
                  <input
                    value={titles[i] ?? x.title}
                    onChange={(e) => onChange({ ...p, titles: { ...titles, [i]: e.target.value } })}
                    className="w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-[14.5px] font-semibold outline-none hover:border-line focus:border-accent"
                  />
                ) : (
                  <div className="truncate px-1 text-[14.5px] font-semibold">{titles[i] ?? x.title}</div>
                )}
                <div className="flex min-w-0 items-center gap-1.5 px-1 text-[12.5px] text-subtle">
                  <FileText className="size-3.5 shrink-0" />
                  <span className="truncate">{x.file}</span>
                  <span className="shrink-0">· {x.fromName || x.from} · {listDate(x.date, locale)}</span>
                </div>
                <div className="flex flex-wrap gap-1 px-1">
                  {x.correspondent && <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[12px] font-semibold">{x.correspondent.name}</span>}
                  {x.documentType && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent">{x.documentType.name}</span>}
                  {x.tags.map((tg) => <span key={tg.id} className="rounded-full border border-line px-2 py-0.5 text-[12px] text-muted">#{tg.name}</span>)}
                  {x.created && <span className="rounded-full border border-line px-2 py-0.5 text-[12px] text-muted tabular-nums">{new Date(x.created).toLocaleDateString(locale)}</span>}
                </div>
              </div>
              {res && (
                <span className={cn("mt-1 shrink-0 text-[12px] font-semibold", res === "done" ? "text-success" : res === "failed" ? "text-danger" : "text-subtle")}>
                  {res === "done" ? <Check className="size-4" /> : res === "failed" ? "✕" : "…"}
                </span>
              )}
            </div>
          );
        })}
        {p.items.length > shown.length && (
          <button onClick={() => setAll(true)} className="w-full border-t border-line py-2 text-[13px] font-semibold text-accent">
            +{p.items.length - shown.length}
          </button>
        )}
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        {open && (
          <>
            <Button size="sm" variant="ghost" onClick={() => onChange({ ...p, state: "dismissed" })}>
              {t("ai.dismiss")}
            </Button>
            <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} disabled={!chosen.length} onClick={() => void send()}>
              {t("paperless.fileN", { n: chosen.length })}
            </Button>
          </>
        )}
        {p.state === "sending" && <span className="text-[13px] text-subtle">{t("paperless.sending")}</span>}
        {p.state === "applied" && (
          <span className="mr-auto inline-flex items-center gap-1 text-[13px] font-semibold text-success">
            <Check className="size-4" /> {t("paperless.handedOver")}
          </span>
        )}
        {p.state === "dismissed" && <span className="text-[13px] text-subtle">{t("ai.dismissed")}</span>}
      </div>
    </div>
  );
}
