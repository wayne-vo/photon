import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BookUser, CalendarDays, Cloud, Pencil, RefreshCw, Server, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { invalidateDav, useDavSources, type Source } from "@/lib/dav";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { askConfirm, askText } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Card, Field, Input, Modal, Notice, PageHeader, Section, Spinner, Toggle, cn } from "@/components/ui";

type Kind = Source["kind"];

export function AddDialog({ kind, filesOnly, onClose }: { kind: Kind; filesOnly?: boolean; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [f, setF] = useState({ url: "", username: "", password: "", contacts: !filesOnly, calendars: !filesOnly, files: true, label: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const title = kind === "nextcloud" ? "Nextcloud" : kind === "icloud" ? "iCloud" : t("dav.otherServer");
  return (
    <Modal open onClose={onClose} title={t("dav.addTitle", { name: title })}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr("");
          try {
            const r = await api<{ found: { books: number; calendars: number } }>("/dav/sources", { body: { kind, ...f } });
            void invalidateDav(qc);
            toast({ text: f.contacts || f.calendars ? t("dav.added", { books: r.found.books, calendars: r.found.calendars }) : t("files.addedFiles") });
            onClose();
          } catch (x) {
            setErr(errorMessage(t, x));
          } finally {
            setBusy(false);
          }
        }}
      >
        {kind !== "icloud" && (
          <Field label={kind === "nextcloud" ? t("dav.nextcloudUrl") : t("dav.serverUrl")} hint={kind === "nextcloud" ? t("dav.nextcloudUrlHint") : t("dav.serverUrlHint")}>
            {(id) => <Input id={id} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder={kind === "nextcloud" ? "https://cloud.example.com" : "https://dav.example.com/"} inputMode="url" autoCapitalize="none" required />}
          </Field>
        )}
        <Field label={kind === "icloud" ? t("dav.appleId") : t("mailboxes.username")}>
          {(id) => <Input id={id} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoCapitalize="none" autoComplete="username" required />}
        </Field>
        <Field label={t("mailboxes.appPassword")} hint={kind === "nextcloud" ? t("dav.nextcloudPasswordHint") : kind === "icloud" ? t("dav.icloudPasswordHint") : undefined}>
          {(id) => <Input id={id} type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" required />}
        </Field>
        <div className="space-y-2 rounded-2xl border border-line p-3">
          <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
            {t("nav.contacts")}
            <Toggle checked={f.contacts} onChange={(contacts) => setF({ ...f, contacts })} />
          </label>
          <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
            {t("nav.calendar")}
            <Toggle checked={f.calendars} onChange={(calendars) => setF({ ...f, calendars })} />
          </label>
          {kind === "nextcloud" && (
            <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
              {t("files.nextcloudFiles")}
              <Toggle checked={f.files} onChange={(files) => setF({ ...f, files })} />
            </label>
          )}
        </div>
        {err && <Notice tone="danger">{err}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!f.contacts && !f.calendars && !(kind === "nextcloud" && f.files)}>{t("common.connect")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function SourceCard({ s }: { s: Source }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    setSyncing(true);
    await api("/dav/sync", { body: { sourceId: s.id } }).catch(() => undefined);
    setSyncing(false);
    void invalidateDav(qc);
  };
  const patch = async (body: object) => {
    try {
      await api(`/dav/sources/${s.id}`, { method: "PATCH", body });
      void invalidateDav(qc);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const rename = async () => {
    const v = await askText({ title: t("common.rename"), label: t("mailboxes.label"), value: s.label });
    if (v) await patch({ label: v });
  };
  const newPassword = async () => {
    const v = await askText({ title: t("dav.newPassword"), label: t("mailboxes.appPassword"), value: "" });
    if (v) await patch({ password: v });
  };
  const remove = async () => {
    if (!(await askConfirm({ title: t("dav.remove"), text: t("dav.removeText", { name: s.label }), confirm: t("common.remove"), danger: true }))) return;
    await api(`/dav/sources/${s.id}`, { method: "DELETE" }).catch(() => undefined);
    void invalidateDav(qc);
  };
  const menu = (): MenuItem[] => [
    { label: t("dav.syncNow"), icon: <RefreshCw />, onClick: () => void sync() },
    { label: t("common.rename"), icon: <Pencil />, onClick: () => void rename() },
    ...(s.accountId ? [] : [{ label: t("dav.newPassword"), icon: <Pencil />, onClick: () => void newPassword() }]),
    { label: t("dav.remove"), icon: <Trash2 />, danger: true, separator: true, onClick: () => void remove() },
  ];
  const Icon = s.kind === "icloud" ? Cloud : Server;
  const group = (type: "contacts" | "calendar") => {
    const list = s.collections.filter((c) => c.type === type);
    if (!list.length) return null;
    return (
      <div className="px-4 py-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-bold text-subtle">
          {type === "contacts" ? <BookUser className="size-3.5" /> : <CalendarDays className="size-3.5" />}
          {type === "contacts" ? t("dav.books") : t("dav.calendars")}
        </div>
        {list.map((c) => (
          <label key={c.id} className="flex items-center gap-3 py-1.5 text-[14.5px]">
            <span className="size-3 shrink-0 rounded-full" style={{ background: c.color }} />
            <span className={cn("min-w-0 flex-1 truncate", !c.enabled && "text-subtle")}>{c.name}</span>
            {c.enabled && <span className="text-[12px] text-subtle tabular-nums">{c.count}</span>}
            {c.readOnly && <span className="text-[11.5px] text-subtle">{t("cal.readOnly")}</span>}
            <Toggle
              checked={c.enabled}
              onChange={async (enabled) => {
                await api(`/dav/collections/${c.id}`, { method: "PATCH", body: { enabled } });
                void invalidateDav(qc);
              }}
            />
          </label>
        ))}
      </div>
    );
  };
  return (
    <Card className="divide-y divide-line overflow-hidden">
      <div className="flex items-center gap-3 px-4 py-3" {...contextMenu(menu)}>
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{s.label}</div>
          <div className="truncate text-[12.5px] text-subtle">
            {s.username}
            {s.syncedAt ? ` · ${t("dav.synced", { when: new Date(s.syncedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })}` : ""}
          </div>
        </div>
        <button onClick={() => void sync()} title={t("dav.syncNow")} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg">
          <RefreshCw className={cn("size-[18px]", syncing && "animate-spin")} />
        </button>
        <button onClick={() => void remove()} title={t("dav.remove")} className="rounded-xl p-2 text-muted hover:bg-danger-soft hover:text-danger">
          <Trash2 className="size-[18px]" />
        </button>
      </div>
      {s.state === "error" && (
        <div className="flex items-start gap-2 px-4 py-3 text-[13.5px] text-warning">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{errorMessage(t, { code: s.error })}</span>
        </div>
      )}
      {!s.accountId && (
        <div className="space-y-2 px-4 py-3">
          <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
            {t("nav.contacts")}
            <Toggle checked={s.contacts} onChange={(contacts) => void patch({ contacts })} />
          </label>
          <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
            {t("nav.calendar")}
            <Toggle checked={s.calendars} onChange={(calendars) => void patch({ calendars })} />
          </label>
          {s.filesCapable && (
            <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
              {t("files.nextcloudFiles")}
              <Toggle checked={s.files} onChange={(files) => void patch({ files })} />
            </label>
          )}
        </div>
      )}
      {s.state === "" && !s.collections.length && (
        <div className="flex justify-center py-4"><Spinner /></div>
      )}
      {group("contacts")}
      {group("calendar")}
    </Card>
  );
}

export function DavPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const q = useDavSources();
  const [adding, setAdding] = useState<Kind | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const sources = q.data?.sources ?? [];
  const setIcloud = async (accountId: number, contacts: boolean, calendars: boolean) => {
    setBusy(accountId);
    try {
      await api(`/dav/icloud/${accountId}`, { method: "PUT", body: { contacts, calendars } });
      void invalidateDav(qc);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-8">
      <PageHeader title={t("settings.dav")} subtitle={t("dav.intro")} />
      {q.isLoading && <div className="flex justify-center py-8"><Spinner /></div>}

      {!!q.data?.icloud.length && (
        <Section title={t("dav.icloudMailboxes")} description={t("dav.icloudMailboxesHint")}>
          <Card className="divide-y divide-line">
            {q.data.icloud.map((a) => {
              const src = sources.find((s) => s.id === a.sourceId);
              return (
                <div key={a.accountId} className="space-y-2 px-4 py-3.5">
                  <div className="flex items-center gap-2">
                    <Cloud className="size-4 text-accent" />
                    <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{a.label || "iCloud"}</span>
                    <span className="truncate text-[12.5px] text-subtle">{a.email}</span>
                    {busy === a.accountId && <Spinner className="size-4" />}
                  </div>
                  {a.usable ? (
                    <>
                      <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
                        {t("dav.icloudContacts")}
                        <Toggle checked={!!src?.contacts} disabled={busy === a.accountId} onChange={(v) => void setIcloud(a.accountId, v, !!src?.calendars)} />
                      </label>
                      <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
                        {t("dav.icloudCalendars")}
                        <Toggle checked={!!src?.calendars} disabled={busy === a.accountId} onChange={(v) => void setIcloud(a.accountId, !!src?.contacts, v)} />
                      </label>
                    </>
                  ) : (
                    <p className="text-[13px] text-subtle">{t("dav.icloudNoPassword")}</p>
                  )}
                </div>
              );
            })}
          </Card>
        </Section>
      )}

      {!!sources.length && (
        <Section title={t("dav.connected")}>
          <div className="space-y-4">
            {sources.map((s) => <SourceCard key={s.id} s={s} />)}
          </div>
        </Section>
      )}

      <Section title={t("dav.add")} description={t("dav.addHint")}>
        <Card className="divide-y divide-line overflow-hidden">
          {([
            ["nextcloud", "Nextcloud", t("dav.nextcloudHint"), Server],
            ["icloud", t("dav.icloudSeparate"), t("dav.icloudSeparateHint"), Cloud],
            ["dav", t("dav.otherServer"), t("dav.otherServerHint"), Server],
          ] as const).map(([kind, title, hint, Icon]) => (
            <button key={kind} onClick={() => setAdding(kind)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-surface-2">
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted"><Icon className="size-5" /></span>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">{title}</div>
                <div className="text-[13px] text-subtle">{hint}</div>
              </div>
            </button>
          ))}
        </Card>
      </Section>
      {adding && <AddDialog kind={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}
