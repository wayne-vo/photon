import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { openExternal } from "@/lib/links";
import { Check, FileText, Mail, Search, Settings, Sparkles } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { formatBytes } from "@/lib/format";
import { useAiReady } from "@/lib/ai";
import {
  openPaperless, usePaperless, usePaperlessMeta, usePaperlessRequest, waitForTasks,
  type PaperlessDoc, type PaperlessRequest, type TaskState,
} from "@/lib/paperless";
import { toast } from "./Toast";
import { Button, Field, Input, Modal, Notice, Spinner, cn } from "./ui";

const day = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const stem = (n: string) => n.replace(/\.[a-z0-9]{1,6}$/i, "");

const selectCls = "h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px] outline-none focus:border-accent";

/** "Not set up yet" with a way to the settings. */
function NotConnected({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const navigate = useNavigate();
  return (
    <div className="space-y-4">
      <p className="text-[14.5px] text-muted">{t("paperless.notConnected")}</p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          icon={<Settings className="size-4" />}
          onClick={() => {
            onClose();
            navigate("/settings/files");
          }}
        >
          {t("paperless.setUp")}
        </Button>
      </div>
    </div>
  );
}

/** After sending: wait for Paperless and say how it went. */
function follow(t: ReturnType<typeof useT>["t"], tasks: { name: string; task: string }[]) {
  void waitForTasks(tasks.map((x) => x.task), (results: TaskState[]) => {
    const failed = results.map((r, i) => ({ r, name: tasks[i].name })).filter((x) => x.r.state === "failed");
    const done = results.filter((r): r is Extract<TaskState, { state: "done" }> => r.state === "done");
    if (failed.length) {
      const f = failed[0].r as Extract<TaskState, { state: "failed" }>;
      toast({ text: t("paperless.failed", { name: failed[0].name, reason: f.message }), tone: "danger", ms: 9000 });
    } else if (done.length) {
      const url = done.length === 1 ? done[0].url : null;
      toast({ text: t("paperless.done", { n: done.length }), action: url ? { label: t("paperless.open"), run: () => openExternal(url) } : undefined, ms: 8000 });
    } else toast({ text: t("paperless.stillWorking") });
  });
}

function SendDialog({ req, onClose }: { req: PaperlessRequest; onClose: () => void }) {
  const { t, locale } = useT();
  const settings = usePaperless();
  const connected = !!settings.data?.configured;
  const meta = usePaperlessMeta(connected);
  const ai = useAiReady();
  const files = req.attachments.filter((a) => a.name);
  const [pdf, setPdf] = useState(req.pdf);
  const [parts, setParts] = useState<string[]>(req.parts);
  const [title, setTitle] = useState("");
  const [created, setCreated] = useState("");
  const [tags, setTags] = useState<number[]>([]);
  const [correspondent, setCorrespondent] = useState<number | null>(null);
  const [documentType, setDocumentType] = useState<number | null>(null);
  const [tagFilter, setTagFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [defaultsSet, setDefaultsSet] = useState(false);
  // Start from the defaults chosen in the settings.
  useEffect(() => {
    if (defaultsSet || !settings.data?.configured) return;
    const c = settings.data.config;
    setTags(c.tags);
    setCorrespondent(c.correspondent);
    setDocumentType(c.documentType);
    if (c.mailDate) setCreated(day(req.date));
    setDefaultsSet(true);
  }, [settings.data, defaultsSet, req.date]);
  const count = parts.length + (pdf ? 1 : 0);
  const single = count === 1 ? (pdf ? `${req.subject}.pdf` : files.find((f) => f.part === parts[0])?.name ?? "") : "";
  const placeholder = pdf && count === 1 ? req.subject : single ? stem(single) : "";

  const suggest = async () => {
    setThinking(true);
    try {
      const s = await api<{ title: string; tags: number[]; correspondent: number | null; documentType: number | null; created: string | null }>(
        `/mail/messages/${req.messageId}/paperless/suggest`,
        { body: { file: single || files.map((f) => f.name).join(", ") || `${req.subject}.pdf` } },
      );
      if (s.title && count === 1) setTitle(s.title);
      if (s.tags.length) setTags((old) => [...new Set([...old, ...s.tags])]);
      if (s.correspondent) setCorrespondent(s.correspondent);
      if (s.documentType) setDocumentType(s.documentType);
      if (s.created) setCreated(s.created);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setThinking(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api<{ tasks: { name: string; task: string }[] }>(`/mail/messages/${req.messageId}/paperless`, {
        body: { pdf, parts, title, created: created || null, tags, correspondent, documentType },
      });
      toast({ text: t("paperless.sent", { n: r.tasks.length }) });
      onClose();
      follow(t, r.tasks);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const tagList = useMemo(() => {
    const all = meta.data?.tags ?? [];
    const f = tagFilter.trim().toLowerCase();
    // Chosen ones first, then the filter.
    return [...all.filter((x) => tags.includes(x.id)), ...all.filter((x) => !tags.includes(x.id) && (!f || x.name.toLowerCase().includes(f)))].slice(0, f ? 60 : 40);
  }, [meta.data, tags, tagFilter]);

  const row = (on: boolean, toggle: () => void, icon: ReactNode, label: string, sub?: string) => (
    <button type="button" onClick={toggle} className={cn("flex w-full items-center gap-3 px-3 py-2.5 text-left", on ? "bg-accent-soft" : "hover:bg-surface-2")}>
      <span className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-md border", on ? "border-accent bg-accent text-white" : "border-line-strong")}>
        {on && <Check className="size-3.5" strokeWidth={3} />}
      </span>
      {icon}
      <span className="min-w-0 flex-1 truncate text-[14.5px]">{label}</span>
      {sub && <span className="shrink-0 text-[12px] text-subtle">{sub}</span>}
    </button>
  );

  return (
    <Modal open onClose={onClose} title={t("paperless.sendTitle")}>
      {settings.isLoading ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : !connected ? (
        <NotConnected onClose={onClose} />
      ) : (
        <div className="space-y-4">
          <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {row(pdf, () => setPdf(!pdf), <Mail className="size-4 shrink-0 text-accent" />, t("paperless.mailAsPdf"))}
            {files.map((f) =>
              row(
                parts.includes(f.part),
                () => setParts(parts.includes(f.part) ? parts.filter((p) => p !== f.part) : [...parts, f.part]),
                <FileText className="size-4 shrink-0 text-accent" />,
                f.name,
                formatBytes(f.size, locale),
              ),
            )}
          </div>

          {ai.ready && (
            <Button variant="secondary" size="sm" loading={thinking} icon={<Sparkles className="size-4 text-accent" />} onClick={() => void suggest()} disabled={!count}>
              {t("paperless.suggest")}
            </Button>
          )}

          {count === 1 && (
            <Field label={t("paperless.docTitle")} optional={t("common.optional")}>
              {(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={placeholder} maxLength={128} />}
            </Field>
          )}

          {meta.isLoading ? (
            <div className="flex justify-center py-3"><Spinner /></div>
          ) : meta.isError ? (
            <Notice tone="danger">{errorMessage(t, meta.error)}</Notice>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("paperless.correspondent")}>
                  {(id) => (
                    <select id={id} className={selectCls} value={correspondent ?? ""} onChange={(e) => setCorrespondent(e.target.value ? Number(e.target.value) : null)}>
                      <option value="">{t("paperless.auto")}</option>
                      {meta.data?.correspondents.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  )}
                </Field>
                <Field label={t("paperless.documentType")}>
                  {(id) => (
                    <select id={id} className={selectCls} value={documentType ?? ""} onChange={(e) => setDocumentType(e.target.value ? Number(e.target.value) : null)}>
                      <option value="">{t("paperless.auto")}</option>
                      {meta.data?.documentTypes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  )}
                </Field>
              </div>
              {!!meta.data?.tags.length && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="flex-1 text-[13px] font-medium text-muted">{t("paperless.tags")}</span>
                    {(meta.data.tags.length > 12) && (
                      <input
                        value={tagFilter}
                        onChange={(e) => setTagFilter(e.target.value)}
                        placeholder={t("common.search")}
                        className="h-8 w-36 rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] outline-none focus:border-accent"
                      />
                    )}
                  </div>
                  <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                    {tagList.map((x) => {
                      const on = tags.includes(x.id);
                      return (
                        <button
                          key={x.id}
                          type="button"
                          onClick={() => setTags(on ? tags.filter((i) => i !== x.id) : [...tags, x.id])}
                          className={cn("press inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-medium", on ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:bg-surface-2")}
                        >
                          <span className="size-2 rounded-full" style={{ background: x.color || "var(--line-strong)" }} />
                          {x.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <Field label={t("paperless.created")} hint={t("paperless.createdHint")}>
                {(id) => (
                  <div className="flex gap-2">
                    <Input id={id} type="date" value={created} onChange={(e) => setCreated(e.target.value)} className="flex-1" />
                    <Button type="button" variant="ghost" size="sm" className="h-11" onClick={() => setCreated(created ? "" : day(req.date))}>
                      {created ? t("paperless.dateAuto") : t("paperless.dateMail")}
                    </Button>
                  </div>
                )}
              </Field>
            </>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={busy} disabled={!count} onClick={() => void submit()}>
              {t("paperless.send", { n: count })}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Draws the send dialog when something opened it (openPaperless). */
export function PaperlessHost() {
  const req = usePaperlessRequest();
  if (!req) return null;
  return <SendDialog key={`${req.messageId}:${req.parts.join(",")}:${req.pdf}`} req={req} onClose={() => openPaperless(null)} />;
}

/** Pick archived documents to attach to a mail. */
export function PaperlessPicker({ onPick, onClose }: { onPick: (docs: PaperlessDoc[]) => void | Promise<void>; onClose: () => void }) {
  const { t, locale } = useT();
  const settings = usePaperless();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState<PaperlessDoc[]>([]);
  useEffect(() => {
    const h = setTimeout(() => setQuery(q), 350);
    return () => clearTimeout(h);
  }, [q]);
  const docs = useQuery({
    queryKey: ["paperless", "documents", query],
    queryFn: () => api<PaperlessDoc[]>(`/paperless/documents?q=${encodeURIComponent(query)}`),
    enabled: !!settings.data?.configured,
    retry: false,
  });
  return (
    <Modal open onClose={onClose} title={t("paperless.attach")}>
      {settings.isLoading ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : !settings.data?.configured ? (
        <NotConnected onClose={onClose} />
      ) : (
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("paperless.searchPlaceholder")} className="pl-9" autoFocus />
          </div>
          <div className="h-[46vh] overflow-y-auto rounded-2xl border border-line">
            {docs.isLoading ? (
              <div className="flex justify-center py-10"><Spinner /></div>
            ) : docs.isError ? (
              <p className="p-4 text-[14px] text-subtle">{errorMessage(t, docs.error)}</p>
            ) : !docs.data?.length ? (
              <p className="p-4 text-[14px] text-subtle">{t("paperless.noDocs")}</p>
            ) : (
              docs.data.map((d) => {
                const on = sel.some((x) => x.id === d.id);
                return (
                  <button
                    key={d.id}
                    onClick={() => setSel(on ? sel.filter((x) => x.id !== d.id) : [...sel, d])}
                    className={cn("flex w-full items-center gap-3 border-b border-line px-3 py-2.5 text-left last:border-0", on ? "bg-accent-soft" : "hover:bg-surface-2")}
                  >
                    <FileText className={cn("size-5 shrink-0", on ? "text-accent" : "text-subtle")} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-medium">{d.title}</span>
                      <span className="block truncate text-[12px] text-subtle">{d.fileName}</span>
                    </span>
                    {d.created && <span className="shrink-0 text-[12px] text-subtle tabular-nums">{new Date(d.created).toLocaleDateString(locale)}</span>}
                  </button>
                );
              })
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            {sel.length > 0 && <span className="mr-auto text-[13px] text-muted">{t("cloud.selected", { n: sel.length })}</span>}
            <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={!sel.length}
              onClick={() => {
                void onPick(sel);
                onClose();
              }}
            >
              {t("cloud.attachConfirm")}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
