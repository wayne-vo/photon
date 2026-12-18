import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Check, FolderInput, MailOpen, RefreshCw, ShieldAlert, Sparkles, Star, Trash2, Inbox } from "lucide-react";
import { api } from "@/lib/api";
import type { Proposal, TriageAction } from "@/lib/ai";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { invalidateMail, undo as undoAction, useOverview, type MessageSummary } from "@/lib/mail";
import { toast } from "@/components/Toast";
import { Button, Modal, cn } from "@/components/ui";
import { folderName } from "@/components/mail/MailboxNav";

const ORDER: TriageAction[] = ["delete", "spam", "archive", "move", "seen", "flag", "keep"];
const META: Record<TriageAction, { key: MessageKey; icon: React.ReactNode; tone: string }> = {
  delete: { key: "ai.triage.delete", icon: <Trash2 />, tone: "text-danger" },
  spam: { key: "ai.triage.spam", icon: <ShieldAlert />, tone: "text-danger" },
  archive: { key: "ai.triage.archive", icon: <Archive />, tone: "text-accent-2" },
  move: { key: "ai.triage.move", icon: <FolderInput />, tone: "text-accent" },
  seen: { key: "ai.triage.seen", icon: <MailOpen />, tone: "text-accent" },
  flag: { key: "ai.triage.flag", icon: <Star />, tone: "text-[#f97316]" },
  keep: { key: "ai.triage.keep", icon: <Inbox />, tone: "text-muted" },
};

/**
 * "Tidy up with Claude": Claude proposes an action per mail, the user checks the list and applies it.
 * Nothing changes before "Apply".
 */
export function TriageDialog({ messages, expand, onClose }: { messages: MessageSummary[]; expand: (ids: number[]) => Promise<number[]>; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const overview = useOverview();
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [items, setItems] = useState<(Proposal & { on: boolean })[]>([]);
  const [applying, setApplying] = useState(false);
  const started = useRef(false);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const ids = useMemo(() => messages.slice(0, 60).map((m) => m.id), [messages]);

  const run = async (h = hint) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ proposals: Proposal[] }>("/ai/triage", { body: { ids, hint: h } });
      setItems(r.proposals.map((p) => ({ ...p, on: p.action !== "keep" })));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run("");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = ORDER.map((a) => ({ action: a, list: items.filter((i) => i.action === a) })).filter((g) => g.list.length);
  const chosen = items.filter((i) => i.on && i.action !== "keep");
  const folders = new Map((overview.data?.folders ?? []).map((f) => [f.id, f]));

  const apply = async () => {
    setApplying(true);
    const tokens: string[] = [];
    let n = 0;
    try {
      // One request per action (and target folder).
      const plan = new Map<string, number[]>();
      for (const i of chosen) {
        const k = `${i.action}:${i.folderId ?? ""}`;
        plan.set(k, [...(plan.get(k) ?? []), i.id]);
      }
      for (const [k, rowIds] of plan) {
        const [action, folder] = k.split(":");
        const all = await expand(rowIds);
        const r = await api<{ undo: string | null }>("/mail/actions", { body: { ids: all, action, target: folder ? Number(folder) : undefined } });
        if (r.undo) tokens.push(r.undo);
        n += rowIds.length;
      }
      void invalidateMail(qc);
      toast({
        text: t("ai.triage.done", { n }),
        action: tokens.length
          ? {
              label: t("mail.undo"),
              run: async () => {
                for (const tk of tokens.reverse()) await undoAction(tk).catch(() => undefined);
                void invalidateMail(qc);
              },
            }
          : undefined,
      });
      onClose();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
      void invalidateMail(qc);
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={t("ai.triage.title")}>
      <div className="space-y-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <input
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            placeholder={t("ai.triage.hint")}
            className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3 text-[14.5px] outline-none focus:border-accent"
          />
          <Button type="submit" size="sm" icon={<RefreshCw className="size-3.5" />} disabled={busy}>
            {t("ai.triage.again")}
          </Button>
        </form>

        {busy ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center text-muted">
            <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-accent-gradient text-white">
              <Sparkles className="size-6 animate-pulse" />
            </span>
            <p className="text-[14.5px]">{t("ai.triage.working", { n: ids.length })}</p>
          </div>
        ) : error ? (
          <p className="py-6 text-center text-[14px] text-danger">{errorMessage(t, error)}</p>
        ) : !items.length ? (
          <p className="py-6 text-center text-[14px] text-muted">{t("ai.triage.nothing")}</p>
        ) : (
          <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
            {groups.map((g) => {
              const m = META[g.action];
              const allOn = g.list.every((i) => i.on);
              return (
                <div key={g.action}>
                  <div className="mb-1.5 flex items-center gap-2">
                    <span className={cn("[&_svg]:size-4", m.tone)}>{m.icon}</span>
                    <span className="text-[13.5px] font-bold">{t(m.key)}</span>
                    <span className="text-[12.5px] text-subtle">{g.list.length}</span>
                    <div className="flex-1" />
                    {g.action !== "keep" && (
                      <button
                        onClick={() => setItems((x) => x.map((i) => (i.action === g.action ? { ...i, on: !allOn } : i)))}
                        className="text-[12.5px] font-semibold text-accent"
                      >
                        {allOn ? t("ai.triage.none") : t("ai.triage.all")}
                      </button>
                    )}
                  </div>
                  <div className="overflow-hidden rounded-2xl border border-line">
                    {g.list.map((i, n) => {
                      const msg = byId.get(i.id);
                      const f = i.folderId ? folders.get(i.folderId) : undefined;
                      return (
                        <label key={i.id} className={cn("flex cursor-pointer items-start gap-3 px-3 py-2.5", n > 0 && "border-t border-line", g.action === "keep" && "opacity-75")}>
                          {g.action !== "keep" ? (
                            <input
                              type="checkbox"
                              checked={i.on}
                              onChange={() => setItems((x) => x.map((y) => (y.id === i.id ? { ...y, on: !y.on } : y)))}
                              className="mt-1 size-4 accent-[var(--accent)]"
                            />
                          ) : (
                            <span className="mt-1 size-4" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2">
                              <span className="truncate text-[14px] font-semibold">{msg?.fromName || msg?.from}</span>
                              {f && <span className="shrink-0 rounded-md bg-accent-soft px-1.5 text-[11.5px] font-semibold text-accent">→ {folderName(f, t)}</span>}
                            </div>
                            <div className="truncate text-[13.5px]">{msg?.subject || t("mail.noSubject")}</div>
                            <div className="text-[12.5px] text-subtle">{i.reason}</div>
                          </div>
                          <select
                            value={i.action}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setItems((x) => x.map((y) => (y.id === i.id ? { ...y, action: e.target.value as TriageAction, on: e.target.value !== "keep", folderId: e.target.value === "move" ? y.folderId : undefined } : y)))}
                            className="h-8 shrink-0 rounded-lg border border-line bg-surface-2 px-1.5 text-[12.5px]"
                          >
                            {ORDER.filter((a) => a !== "move" || i.folderId).map((a) => (
                              <option key={a} value={a}>
                                {t(META[a].key)}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <p className="text-[12.5px] text-subtle">{t("ai.triage.note")}</p>
          <div className="flex shrink-0 gap-2">
            <Button variant="ghost" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" icon={<Check className="size-4" />} loading={applying} disabled={busy || !chosen.length} onClick={() => void apply()}>
              {t("ai.triage.apply", { n: chosen.length })}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
