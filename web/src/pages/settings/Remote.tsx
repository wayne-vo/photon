import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Pencil, Plug, Plus, Trash2, X } from "lucide-react";
import { api, useMe } from "@/lib/api";
import { formatShortDateTime } from "@/lib/format";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { contextMenu, copyText } from "@/components/Menu";
import { askConfirm, askText } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Badge, Button, Card, Field, Input, Modal, Notice, PageHeader, Section, Spinner, Toggle, cn } from "@/components/ui";

export type Scope = "read" | "organize" | "paperless" | "send";
export const SCOPES: Scope[] = ["read", "organize", "paperless", "send"];
interface Grant {
  id: number;
  kind: "oauth" | "key";
  name: string;
  scopes: Scope[];
  createdAt: number;
  lastUsedAt: number | null;
}
interface LogEntry {
  id: number;
  grantId: number | null;
  grant: string;
  tool: string;
  detail: string;
  ok: boolean;
  at: number;
}
interface Remote {
  url: string;
  grants: Grant[];
  log: LogEntry[];
}

const KEY = ["mcp"];

/** Permission switches; "read" is always on. Shared with the consent page. */
export function ScopeList({ value, onChange, disabled }: { value: Scope[]; onChange: (v: Scope[]) => void; disabled?: boolean }) {
  const { t } = useT();
  return (
    <div className="divide-y divide-line">
      {SCOPES.map((s) => {
        const on = s === "read" || value.includes(s);
        return (
          <label key={s} className="flex items-start gap-3 py-3 first:pt-1 last:pb-1">
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-semibold">{t(`remote.scope.${s}` as MessageKey)}</div>
              <div className="text-[12.5px] leading-snug text-muted">{t(`remote.scope.${s}Hint` as MessageKey)}</div>
            </div>
            <Toggle
              checked={on}
              disabled={disabled || s === "read"}
              label={t(`remote.scope.${s}` as MessageKey)}
              onChange={(v) => onChange(v ? [...new Set([...value, s])] : value.filter((x) => x !== s))}
            />
          </label>
        );
      })}
    </div>
  );
}

function GrantRow({ g }: { g: Grant }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const Icon = g.kind === "key" ? KeyRound : Plug;
  const save = async (p: { scopes?: Scope[]; name?: string }) => {
    setBusy(true);
    try {
      await api(`/mcp/grants/${g.id}`, { method: "PATCH", body: p });
      await qc.invalidateQueries({ queryKey: KEY });
      if (p.scopes) toast({ text: t("remote.saved"), });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const rename = async () => {
    const name = await askText({ title: t("remote.rename"), label: t("remote.keyName"), value: g.name });
    if (name?.trim()) await save({ name: name.trim() });
  };
  const remove = async () => {
    if (!(await askConfirm({ title: t("remote.disconnectTitle", { name: g.name }), text: t("remote.disconnectText"), confirm: t("remote.disconnect"), danger: true }))) return;
    try {
      await api(`/mcp/grants/${g.id}`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: KEY });
      toast({ text: t("remote.disconnected") });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const menu = contextMenu(() => [
    { label: t("remote.permissions"), icon: <Check className="size-4" />, onClick: () => setOpen(true) },
    { label: t("remote.rename"), icon: <Pencil className="size-4" />, onClick: () => void rename() },
    { label: t("remote.disconnect"), icon: <Trash2 className="size-4" />, danger: true, onClick: () => void remove() },
  ]);
  return (
    <div {...menu}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Icon className="size-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[15px] font-semibold">{g.name}</span>
            <Badge>{t(`remote.kind.${g.kind}` as MessageKey)}</Badge>
          </span>
          <span className="block truncate text-[12.5px] text-muted">
            {g.scopes.map((s) => t(`remote.scope.${s}` as MessageKey)).join(" · ")} ·{" "}
            {g.lastUsedAt ? t("remote.lastUsed", { when: formatShortDateTime(g.lastUsedAt, locale) }) : t("remote.neverUsed")}
          </span>
        </span>
      </button>
      {open && (
        <div className="space-y-3 px-4 pb-4">
          <div className="rounded-2xl border border-line bg-surface-2/50 px-3">
            <ScopeList value={g.scopes} disabled={busy} onChange={(scopes) => void save({ scopes })} />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-subtle">{t("remote.since", { when: formatShortDateTime(g.createdAt, locale) })}</span>
            <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={remove}>
              {t("remote.disconnect")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function NewKey({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(["read", "organize"]);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ key: string }>("/mcp/keys", { body: { name: name.trim(), scopes } });
      setKey(r.key);
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={key ? t("remote.keyCreated") : t("remote.newKey")}>
      {key ? (
        <div className="space-y-4">
          <Notice tone="danger">{t("remote.keyOnce")}</Notice>
          <div className="rounded-2xl border border-line bg-surface-2 p-3 font-mono text-[12.5px] break-all select-all">{key}</div>
          <div className="flex justify-end gap-2">
            <Button icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={() => void copyText(key, () => setCopied(true))}>
              {t("remote.copy")}
            </Button>
            <Button variant="primary" onClick={onClose}>
              {t("viewer.done")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <Field label={t("remote.keyName")}>
            {(id) => <Input id={id} value={name} autoFocus placeholder={t("remote.keyNamePlaceholder")} onChange={(e) => setName(e.target.value)} maxLength={80} />}
          </Field>
          <div className="rounded-2xl border border-line px-3">
            <ScopeList value={scopes} onChange={setScopes} />
          </div>
          <div className="flex justify-end">
            <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={create}>
              {t("remote.create")}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function RemotePage() {
  const { t, locale } = useT();
  useMe();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<Remote>("/mcp"), refetchInterval: 30_000 });
  const [newKey, setNewKey] = useState(false);
  const [copied, setCopied] = useState(false);
  const d = q.data;
  const oauth = d?.grants.filter((g) => g.kind === "oauth") ?? [];
  const keys = d?.grants.filter((g) => g.kind === "key") ?? [];
  return (
    <div className="space-y-8">
      <PageHeader title={t("settings.remote")} subtitle={t("remote.intro")} accent="#c2410c" />
      {!d ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : (
        <>
          <Section title={t("remote.url")} description={t("remote.urlHint")}>
            <Card className="space-y-3 p-4">
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-xl border border-line bg-surface-2 px-3 py-2.5 font-mono text-[13.5px] select-all">{d.url}</code>
                <Button
                  icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                  onClick={() =>
                    void copyText(d.url, () => {
                      setCopied(true);
                      toast({ text: t("remote.copied") });
                    })
                  }
                >
                  {t("remote.copy")}
                </Button>
              </div>
              {!d.url.startsWith("https://") && <Notice>{t("remote.noPublicUrl")}</Notice>}
            </Card>
          </Section>

          <Section title={t("remote.connections")}>
            <Card className="divide-y divide-line overflow-hidden">
              {oauth.length ? oauth.map((g) => <GrantRow key={g.id} g={g} />) : <p className="px-4 py-5 text-[14px] text-muted">{t("remote.none")}</p>}
            </Card>
          </Section>

          <Section
            title={t("remote.keys")}
            description={t("remote.keysHint")}
            action={
              <Button size="sm" className="shrink-0 whitespace-nowrap" icon={<Plus className="size-4" />} onClick={() => setNewKey(true)}>
                {t("remote.newKey")}
              </Button>
            }
          >
            {keys.length > 0 && (
              <Card className="divide-y divide-line overflow-hidden">
                {keys.map((g) => (
                  <GrantRow key={g.id} g={g} />
                ))}
              </Card>
            )}
          </Section>

          <Section title={t("remote.log")} description={t("remote.logHint")}>
            <Card className="divide-y divide-line overflow-hidden">
              {d.log.length ? (
                d.log.map((l) => (
                  <div key={l.id} className="flex items-start gap-3 px-4 py-2.5">
                    <span className={cn("mt-1 inline-flex size-4 shrink-0 items-center justify-center rounded-full", l.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}>
                      {l.ok ? <Check className="size-3" /> : <X className="size-3" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px]">
                        <span className="font-semibold">{t(`remote.tool.${l.tool}` as MessageKey) || l.tool}</span>
                        {l.detail && <span className="text-muted"> · {l.detail === "not allowed" ? t("remote.notAllowed") : l.detail}</span>}
                      </div>
                      <div className="text-[12px] text-subtle">
                        {l.grant} · {formatShortDateTime(l.at, locale)}
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <p className="px-4 py-5 text-[14px] text-muted">{t("remote.logEmpty")}</p>
              )}
            </Card>
          </Section>
        </>
      )}
      {newKey && <NewKey onClose={() => setNewKey(false)} />}
    </div>
  );
}
