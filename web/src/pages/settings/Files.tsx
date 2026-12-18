import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileStack, Plug, Server, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { invalidateDav, useDavSources } from "@/lib/dav";
import { usePaperless, usePaperlessMeta, type PaperlessConfig, type PaperlessSettings } from "@/lib/paperless";
import { contextMenu } from "@/components/Menu";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Card, Field, Input, Notice, PageHeader, Section, Spinner, Toggle, cn } from "@/components/ui";
import { AddDialog } from "./Dav";

const selectCls = "h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px] outline-none focus:border-accent";

/** Nextcloud as file storage: which connected Nextcloud serves attachments, with a test. */
function NextcloudFiles() {
  const { t } = useT();
  const qc = useQueryClient();
  const q = useDavSources();
  const [adding, setAdding] = useState(false);
  const [testing, setTesting] = useState<number | null>(null);
  const [result, setResult] = useState<Record<number, { ok: boolean; text: string }>>({});
  const list = (q.data?.sources ?? []).filter((s) => s.filesCapable);
  const others = (q.data?.sources ?? []).filter((s) => !s.filesCapable && s.kind === "dav");
  const test = async (id: number) => {
    setTesting(id);
    try {
      const r = await api<{ entries: number; url: string }>(`/files/${id}/test`, { body: {} });
      setResult((o) => ({ ...o, [id]: { ok: true, text: t("files.testOk", { n: r.entries }) } }));
    } catch (e) {
      setResult((o) => ({ ...o, [id]: { ok: false, text: errorMessage(t, e) } }));
    } finally {
      setTesting(null);
    }
  };
  const patch = async (id: number, files: boolean) => {
    try {
      await api(`/dav/sources/${id}`, { method: "PATCH", body: { files } });
      void invalidateDav(qc);
      if (files) void test(id);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  return (
    <Section title={t("files.nextcloud")} description={t("files.nextcloudHint")}>
      <div className="space-y-3">
        {q.isLoading ? (
          <div className="flex justify-center py-4"><Spinner /></div>
        ) : list.length ? (
          <Card className="divide-y divide-line overflow-hidden">
            {list.map((s) => (
              <div key={s.id} className="space-y-2 px-4 py-3.5">
                <div className="flex items-center gap-3">
                  <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent"><Server className="size-5" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{s.label}</div>
                    <div className="truncate text-[12.5px] text-subtle">
                      {s.username} · {[s.contacts && t("nav.contacts"), s.calendars && t("nav.calendar")].filter(Boolean).join(", ") || t("files.onlyFiles")}
                    </div>
                  </div>
                  <Toggle checked={s.files} label={t("files.nextcloudFiles")} onChange={(v) => void patch(s.id, v)} />
                </div>
                {s.files && (
                  <div className="flex flex-wrap items-center gap-2 pl-[52px]">
                    <Button size="sm" variant="secondary" loading={testing === s.id} icon={<Plug className="size-3.5" />} onClick={() => void test(s.id)}>
                      {t("files.test")}
                    </Button>
                    {result[s.id] && (
                      <span className={cn("text-[13px]", result[s.id].ok ? "text-success" : "text-danger")}>{result[s.id].text}</span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </Card>
        ) : (
          <Notice>{t("files.noNextcloud")}</Notice>
        )}
        {!!others.length && <p className="text-[13px] text-subtle">{t("files.otherDav")}</p>}
        <Button variant="secondary" icon={<Server className="size-4" />} onClick={() => setAdding(true)}>
          {t("files.addNextcloud")}
        </Button>
      </div>
      {adding && <AddDialog kind="nextcloud" filesOnly onClose={() => setAdding(false)} />}
    </Section>
  );
}

function PaperlessForm({ s }: { s: PaperlessSettings }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [url, setUrl] = useState(s.url);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test" | "remove">("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setUrl(s.url), [s.url]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["paperless"] });
  const save = async () => {
    setBusy("save");
    setStatus(null);
    try {
      const r = await api<PaperlessSettings>("/paperless/settings", { method: "PUT", body: { url, ...(token ? { token } : {}) } });
      setToken("");
      setUrl(r.url);
      void refresh();
      setStatus({ ok: true, text: t("paperless.connected") });
    } catch (e) {
      setStatus({ ok: false, text: errorMessage(t, e) });
    } finally {
      setBusy("");
    }
  };
  const test = async () => {
    setBusy("test");
    setStatus(null);
    try {
      const r = await api<{ documents: number }>("/paperless/test", { body: token ? { url, token } : {} });
      setStatus({ ok: true, text: t("paperless.testOk", { n: r.documents }) });
      void refresh();
    } catch (e) {
      setStatus({ ok: false, text: errorMessage(t, e) });
    } finally {
      setBusy("");
    }
  };
  const remove = async () => {
    if (!(await askConfirm({ title: t("paperless.remove"), text: t("paperless.removeText"), confirm: t("common.remove"), danger: true }))) return;
    setBusy("remove");
    await api("/paperless/settings", { method: "DELETE" }).catch(() => undefined);
    setBusy("");
    setUrl("");
    setStatus(null);
    void refresh();
  };
  return (
    <Card className="space-y-4 p-4">
      <div className="flex items-center gap-3" {...contextMenu(() => (s.configured ? [{ label: t("paperless.remove"), icon: <Trash2 />, danger: true, onClick: () => void remove() }] : []))}>
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent"><FileStack className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold">Paperless-ngx</div>
          <div className="truncate text-[12.5px] text-subtle">{s.configured ? `${s.url} · ${t("paperless.token")} ${s.tokenHint}` : t("paperless.notSetUp")}</div>
        </div>
        {s.configured && <CheckCircle2 className="size-5 text-success" />}
      </div>
      <Field label={t("paperless.url")} hint={t("paperless.urlHint")}>
        {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://paperless.example.com" inputMode="url" autoCapitalize="none" />}
      </Field>
      <Field label={t("paperless.token")} hint={t("paperless.tokenHint")} optional={s.configured ? t("paperless.keepToken") : undefined}>
        {(id) => <Input id={id} type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder={s.configured ? "••••••••" : ""} />}
      </Field>
      {status && <Notice tone={status.ok ? "success" : "danger"}>{status.text}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">
        {s.configured && (
          <Button variant="danger" loading={busy === "remove"} onClick={() => void remove()} className="mr-auto">{t("common.remove")}</Button>
        )}
        <Button variant="secondary" loading={busy === "test"} disabled={!s.configured && !(url && token)} onClick={() => void test()}>{t("files.test")}</Button>
        <Button variant="primary" loading={busy === "save"} disabled={!url || (!s.configured && !token) || (s.configured && url === s.url && !token)} onClick={() => void save()}>
          {s.configured ? t("common.save") : t("common.connect")}
        </Button>
      </div>
    </Card>
  );
}

/** What new documents get by default. */
function PaperlessDefaults({ s }: { s: PaperlessSettings }) {
  const { t } = useT();
  const qc = useQueryClient();
  const meta = usePaperlessMeta(true);
  const set = async (patch: Partial<PaperlessConfig>) => {
    try {
      await api("/paperless/settings", { method: "PUT", body: { config: patch } });
      void qc.invalidateQueries({ queryKey: ["paperless", "settings"] });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const c = s.config;
  return (
    <Section title={t("paperless.defaults")} description={t("paperless.defaultsHint")}>
      <Card className="space-y-4 p-4">
        {meta.isLoading ? (
          <div className="flex justify-center py-3"><Spinner /></div>
        ) : meta.isError ? (
          <Notice tone="danger">{errorMessage(t, meta.error)}</Notice>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("paperless.correspondent")}>
                {(id) => (
                  <select id={id} className={selectCls} value={c.correspondent ?? ""} onChange={(e) => void set({ correspondent: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">{t("paperless.auto")}</option>
                    {meta.data?.correspondents.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                )}
              </Field>
              <Field label={t("paperless.documentType")}>
                {(id) => (
                  <select id={id} className={selectCls} value={c.documentType ?? ""} onChange={(e) => void set({ documentType: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">{t("paperless.auto")}</option>
                    {meta.data?.documentTypes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                )}
              </Field>
            </div>
            {!!meta.data?.tags.length && (
              <div className="space-y-1.5">
                <div className="text-[13px] font-medium text-muted">{t("paperless.tags")}</div>
                <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                  {meta.data.tags.map((x) => {
                    const on = c.tags.includes(x.id);
                    return (
                      <button
                        key={x.id}
                        type="button"
                        onClick={() => void set({ tags: on ? c.tags.filter((i) => i !== x.id) : [...c.tags, x.id] })}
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
          </>
        )}
        <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
          <span>
            {t("paperless.mailDate")}
            <span className="block text-[12.5px] font-normal text-subtle">{t("paperless.mailDateHint")}</span>
          </span>
          <Toggle checked={c.mailDate} onChange={(mailDate) => void set({ mailDate })} />
        </label>
      </Card>
    </Section>
  );
}

export function FilesPage() {
  const { t } = useT();
  const s = usePaperless();
  return (
    <div className="space-y-8">
      <PageHeader title={t("settings.files")} subtitle={t("files.intro")} />
      <NextcloudFiles />
      <Section title="Paperless-ngx" description={t("paperless.intro")}>
        {s.isLoading || !s.data ? <div className="flex justify-center py-4"><Spinner /></div> : <PaperlessForm s={s.data} />}
      </Section>
      {s.data?.configured && <PaperlessDefaults s={s.data} />}
    </div>
  );
}
