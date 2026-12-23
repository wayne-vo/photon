import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, Filter, Pencil, Play, Plus, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { mergeRoles, accountName, invalidateMail, useAccounts, useOverview } from "@/lib/mail";
import { folderName } from "@/components/mail/MailboxNav";
import { usePaperless } from "@/lib/paperless";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Card, Field, Input, Modal, PageHeader, Segmented, Toggle, cn } from "@/components/ui";

type FieldName = "from" | "to" | "subject" | "text" | "any" | "list" | "ai";
type Op = "contains" | "is" | "endsWith" | "startsWith" | "notContains";
interface Condition {
  field: FieldName;
  op: Op;
  value: string;
}
interface Actions {
  move?: number | null;
  archive?: boolean;
  read?: boolean;
  flag?: boolean;
  delete?: boolean;
  silent?: boolean;
  stop?: boolean;
  paperless?: boolean;
}
export interface Rule {
  id: number;
  name: string;
  enabled: boolean;
  accountId: number | null;
  match: "all" | "any";
  conditions: Condition[];
  actions: Actions;
  hits: number;
}
export type RuleDraft = Omit<Rule, "id" | "hits"> & { id?: number };

const FIELDS: { v: FieldName; k: MessageKey }[] = [
  { v: "from", k: "rules.field.from" },
  { v: "to", k: "rules.field.to" },
  { v: "subject", k: "rules.field.subject" },
  { v: "text", k: "rules.field.text" },
  { v: "any", k: "rules.field.any" },
  { v: "list", k: "rules.field.list" },
  { v: "ai", k: "rules.field.ai" },
];
const OPS: { v: Op; k: MessageKey }[] = [
  { v: "contains", k: "rules.op.contains" },
  { v: "notContains", k: "rules.op.notContains" },
  { v: "is", k: "rules.op.is" },
  { v: "startsWith", k: "rules.op.startsWith" },
  { v: "endsWith", k: "rules.op.endsWith" },
];

export const emptyRule = (): RuleDraft => ({ name: "", enabled: true, accountId: null, match: "all", conditions: [{ field: "from", op: "contains", value: "" }], actions: { read: false } });

function useRules() {
  return useQuery({ queryKey: ["mail", "rules"], queryFn: () => api<Rule[]>("/mail/rules") });
}

function summary(t: ReturnType<typeof useT>["t"], r: RuleDraft, folders: Map<number, string>) {
  const cond = r.conditions
    .map((c) => (c.field === "list" ? t("rules.field.list") : c.field === "ai" ? `✨ „${c.value}“` : `${t(FIELDS.find((f) => f.v === c.field)!.k)} ${t(OPS.find((o) => o.v === c.op)!.k)} „${c.value}“`))
    .join(r.match === "all" ? ` ${t("rules.and")} ` : ` ${t("rules.or")} `);
  const a = r.actions;
  const acts = [
    a.read && t("rules.act.read"),
    a.flag && t("rules.act.flag"),
    a.move && `${t("rules.act.moveTo")} ${folders.get(a.move) ?? "?"}`,
    a.archive && t("rules.act.archive"),
    a.delete && t("rules.act.delete"),
    a.paperless && t("rules.act.paperless"),
    a.silent && t("rules.act.silent"),
  ].filter(Boolean);
  return `${cond} → ${acts.join(", ")}`;
}

function Editor({ initial, onClose }: { initial: RuleDraft; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const accounts = useAccounts();
  const overview = useOverview();
  const [r, setR] = useState<RuleDraft>(initial);
  const [runNow, setRunNow] = useState(!initial.id);
  const [busy, setBusy] = useState(false);
  // One entry per role; a rule saved with another folder of that role keeps showing it.
  const merged = new Set(mergeRoles(overview.data?.folders ?? []).map((f) => f.id));
  const folders = (overview.data?.folders ?? []).filter((f) => (merged.has(f.id) || f.id === r.actions.move) && f.selectable && !["all", "flagged", "important", "drafts", "sent"].includes(f.role) && (!r.accountId || f.accountId === r.accountId));
  const set = (p: Partial<RuleDraft>) => setR((o) => ({ ...o, ...p }));
  const paperlessOn = !!usePaperless().data?.configured || !!r.actions.paperless;
  const setA = (p: Partial<Actions>) => setR((o) => ({ ...o, actions: { ...o.actions, ...p } }));
  const cond = (i: number, p: Partial<Condition>) => set({ conditions: r.conditions.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const valid = r.conditions.length && r.conditions.every((c) => c.field === "list" || c.value.trim()) && (r.actions.read || r.actions.flag || r.actions.move || r.actions.archive || r.actions.delete || r.actions.silent || r.actions.paperless);
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...r, name: r.name.trim() || r.conditions[0]?.value || t("rules.unnamed") };
      const saved = r.id ? await api<Rule>(`/mail/rules/${r.id}`, { method: "PUT", body }) : await api<Rule>("/mail/rules", { body });
      if (runNow) {
        const x = await api<{ count: number }>(`/mail/rules/${saved.id}/run`, { method: "POST" });
        toast({ text: t("rules.applied", { n: x.count }) });
        void invalidateMail(qc);
      } else toast({ text: t("common.saved") });
      void qc.invalidateQueries({ queryKey: ["mail", "rules"] });
      onClose();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const check = (label: string, on: boolean | undefined, change: (v: boolean) => void) => (
    <label className="flex items-center justify-between gap-3 py-1 text-[14.5px] font-medium">
      {label}
      <Toggle checked={!!on} onChange={change} />
    </label>
  );
  const accountList = (accounts.data ?? []).filter((a) => a.provider !== "disposable");
  return (
    <Modal open onClose={onClose} title={initial.id ? t("rules.edit") : t("rules.new")}>
      <form
        className="max-h-[72vh] space-y-4 overflow-y-auto pr-1"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label={t("rules.name")} optional={t("common.optional")}>{(id) => <Input id={id} value={r.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("rules.namePlaceholder")} />}</Field>
        {accountList.length > 1 && (
          <Field label={t("rules.mailbox")}>
            {(id) => (
              <select id={id} value={r.accountId ?? ""} onChange={(e) => set({ accountId: e.target.value ? Number(e.target.value) : null, actions: { ...r.actions, move: null } })} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
                <option value="">{t("rules.allMailboxes")}</option>
                {accountList.map((a) => <option key={a.id} value={a.id}>{accountName(a, accounts.data)}</option>)}
              </select>
            )}
          </Field>
        )}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13.5px] font-semibold text-muted">{t("rules.when")}</span>
            {r.conditions.length > 1 && (
              <Segmented value={r.match} onChange={(match) => set({ match })} options={[{ value: "all", label: t("rules.matchAll") }, { value: "any", label: t("rules.matchAny") }]} />
            )}
          </div>
          {r.conditions.map((c, i) => (
            <div key={i} className="flex flex-wrap gap-2 rounded-2xl border border-line p-2">
              <select value={c.field} onChange={(e) => cond(i, { field: e.target.value as FieldName })} className="h-10 rounded-xl border border-line bg-surface-2 px-2 text-[14px]">
                {FIELDS.map((f) => <option key={f.v} value={f.v}>{t(f.k)}</option>)}
              </select>
              {c.field === "ai" && (
                <div className="min-w-[200px] flex-1">
                  <Input value={c.value} onChange={(e) => cond(i, { value: e.target.value })} className="h-10 w-full" placeholder={t("rules.aiPlaceholder")} />
                  <p className="mt-1 px-1 text-[12px] text-subtle">{t("rules.aiHint")}</p>
                </div>
              )}
              {c.field !== "list" && c.field !== "ai" && (
                <>
                  <select value={c.op} onChange={(e) => cond(i, { op: e.target.value as Op })} className="h-10 rounded-xl border border-line bg-surface-2 px-2 text-[14px]">
                    {OPS.map((o) => <option key={o.v} value={o.v}>{t(o.k)}</option>)}
                  </select>
                  <Input value={c.value} onChange={(e) => cond(i, { value: e.target.value })} className="h-10 min-w-[140px] flex-1" placeholder={c.field === "from" ? "newsletter@shop.de" : ""} />
                </>
              )}
              {c.field === "list" && <span className="flex-1" />}
              <button type="button" disabled={r.conditions.length < 2} onClick={() => set({ conditions: r.conditions.filter((_, j) => j !== i) })} className="px-1.5 text-subtle hover:text-danger disabled:opacity-30">
                <X className="size-4" />
              </button>
            </div>
          ))}
          <button type="button" onClick={() => set({ conditions: [...r.conditions, { field: "subject", op: "contains", value: "" }] })} className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-accent">
            <Plus className="size-4" /> {t("rules.addCondition")}
          </button>
        </div>
        <div className="rounded-2xl border border-line px-3 py-2">
          <div className="pb-1 text-[13.5px] font-semibold text-muted">{t("rules.then")}</div>
          {check(t("rules.act.read"), r.actions.read, (read) => setA({ read }))}
          {check(t("rules.act.flag"), r.actions.flag, (flag) => setA({ flag }))}
          <div className="flex items-center justify-between gap-3 py-1 text-[14.5px] font-medium">
            {t("rules.act.moveTo")}
            <select
              value={r.actions.move ?? ""}
              onChange={(e) => setA({ move: e.target.value ? Number(e.target.value) : null, archive: false, delete: false })}
              className="h-10 max-w-[60%] rounded-xl border border-line bg-surface-2 px-2 text-[14px]"
            >
              <option value="">–</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {accountList.length > 1 && !r.accountId ? `${accountName(accountList.find((a) => a.id === f.accountId)!, accounts.data)}: ` : ""}
                  {folderName(f, t)}
                </option>
              ))}
            </select>
          </div>
          {check(t("rules.act.archive"), r.actions.archive, (archive) => setA({ archive, move: archive ? null : r.actions.move, delete: false }))}
          {check(t("rules.act.delete"), r.actions.delete, (del) => setA({ delete: del, archive: false, move: null }))}
          {paperlessOn && check(t("rules.act.paperless"), r.actions.paperless, (paperless) => setA({ paperless }))}
          {paperlessOn && r.actions.paperless && <p className="pb-1 text-[12.5px] leading-snug text-subtle">{t("rules.act.paperlessHint")}</p>}
          {check(t("rules.act.silent"), r.actions.silent, (silent) => setA({ silent }))}
          {check(t("rules.act.stop"), r.actions.stop, (stop) => setA({ stop }))}
          {r.actions.move && !r.accountId && accountList.length > 1 && <p className="pt-1 text-[12.5px] text-subtle">{t("rules.moveHint")}</p>}
        </div>
        <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
          {t("rules.runNow")}
          <Toggle checked={runNow} onChange={setRunNow} />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!valid}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function RulesPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const rules = useRules();
  const overview = useOverview();
  const loc = useLocation();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<RuleDraft | null>(null);
  // "Rule for this sender" from a mail's menu.
  useEffect(() => {
    const st = loc.state as { prefill?: Partial<RuleDraft> } | null;
    if (st?.prefill) {
      setEditing({ ...emptyRule(), ...st.prefill });
      navigate(".", { replace: true, state: null });
    }
  }, [loc.state, navigate]);
  const folders = new Map((overview.data?.folders ?? []).map((f) => [f.id, folderName(f, t)]));
  const refresh = () => void qc.invalidateQueries({ queryKey: ["mail", "rules"] });
  const list = rules.data ?? [];
  const move = async (i: number, d: number) => {
    const ids = list.map((r) => r.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + d, 0, x);
    await api("/mail/rules/order", { method: "PUT", body: { ids } });
    refresh();
  };
  const runRule = async (r: Rule) => {
    const x = await api<{ count: number }>(`/mail/rules/${r.id}/run`, { method: "POST" }).catch((e) => (toast({ text: errorMessage(t, e), tone: "danger" }), null));
    if (x) toast({ text: t("rules.applied", { n: x.count }) });
    void invalidateMail(qc);
    refresh();
  };
  const remove = async (r: Rule) => {
    if (!(await askConfirm({ title: t("rules.delete"), text: t("rules.deleteText", { name: r.name }), confirm: t("common.delete"), danger: true }))) return;
    await api(`/mail/rules/${r.id}`, { method: "DELETE" });
    refresh();
  };
  const menu = (r: Rule, i: number): MenuItem[] => [
    { label: t("common.edit"), icon: <Pencil />, onClick: () => setEditing(r) },
    { label: t("rules.runOnInbox"), icon: <Play />, onClick: () => void runRule(r) },
    { label: t("rules.duplicate"), icon: <Copy />, onClick: () => setEditing({ ...r, id: undefined, name: `${r.name} (2)` }) },
    { label: t("rules.up"), icon: <ArrowUp />, separator: true, disabled: i === 0, onClick: () => void move(i, -1) },
    { label: t("rules.down"), icon: <ArrowDown />, disabled: i === list.length - 1, onClick: () => void move(i, 1) },
    { label: t("common.delete"), icon: <Trash2 />, danger: true, separator: true, onClick: () => void remove(r) },
  ];
  return (
    <div className="space-y-6">
      <PageHeader title={t("settings.rules")} subtitle={t("rules.intro")} />
      <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing(emptyRule())}>
        {t("rules.new")}
      </Button>
      {list.length ? (
        <Card className="divide-y divide-line overflow-hidden">
          {list.map((r, i) => (
            <div key={r.id} className="flex items-center gap-3 px-4 py-3" {...contextMenu(() => menu(r, i))}>
              <button onClick={() => setEditing(r)} className="min-w-0 flex-1 text-left">
                <div className={cn("truncate text-[15px] font-semibold", !r.enabled && "text-subtle")}>{r.name}</div>
                <div className="line-clamp-2 text-[12.5px] text-subtle">{summary(t, r, folders)}</div>
                {r.hits > 0 && <div className="text-[11.5px] text-subtle">{t("rules.hits", { n: r.hits })}</div>}
              </button>
              <Toggle
                checked={r.enabled}
                onChange={async (enabled) => {
                  await api(`/mail/rules/${r.id}`, { method: "PATCH", body: { enabled } });
                  refresh();
                }}
              />
            </div>
          ))}
        </Card>
      ) : (
        !rules.isLoading && (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-muted">
            <Filter className="size-10 opacity-40" />
            <p className="max-w-sm text-[14px]">{t("rules.none")}</p>
          </div>
        )
      )}
      {editing && <Editor key={editing.id ?? "new"} initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
