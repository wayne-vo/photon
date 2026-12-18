import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus, Shield } from "lucide-react";
import { api, useMe, type User } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { Avatar } from "@/components/Shell";
import { Badge, Button, Card, Field, Input, Modal, Notice, PageHeader, Spinner, Toggle } from "@/components/ui";

export function UsersPage() {
  const { t } = useT();
  const { user: me } = useMe();
  const users = useQuery({ queryKey: ["admin", "users"], queryFn: () => api<User[]>("/admin/users") });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);

  return (
    <div>
      <PageHeader title={t("settings.users")} />
      <div className="mb-4 flex justify-end">
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
          {t("users.add")}
        </Button>
      </div>
      <Card className="divide-y divide-line">
        {users.isLoading && (
          <div className="p-5">
            <Spinner />
          </div>
        )}
        {users.data?.map((u) => (
          <div key={u.id} className="flex items-center gap-3 px-4 py-3.5">
            <Avatar name={u.displayName} userId={u.id} version={u.avatar} className={u.disabled ? "opacity-40" : ""} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[15px] font-semibold">{u.displayName}</span>
                {u.id === me.id && <Badge>{t("users.you")}</Badge>}
                {u.role === "admin" && (
                  <Badge tone="accent">
                    <Shield className="size-3" />
                    {t("users.admin")}
                  </Badge>
                )}
                {u.disabled && <Badge tone="danger">{t("users.disabledBadge")}</Badge>}
                {u.twoFactor && <Badge tone="success">{t("twofa.badge")}</Badge>}
              </div>
              <div className="truncate text-[12.5px] text-subtle">@{u.username}</div>
            </div>
            <button onClick={() => setEditing(u)} className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg" aria-label={t("common.edit")}>
              <MoreHorizontal className="size-5" />
            </button>
          </div>
        ))}
      </Card>
      <AddUserModal open={adding} onClose={() => setAdding(false)} />
      {editing && <EditUserModal user={editing} isSelf={editing.id === me.id} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AddUserModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [form, setForm] = useState({ displayName: "", username: "", password: "", admin: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/admin/users", {
        body: { displayName: form.displayName, username: form.username, password: form.password, role: form.admin ? "admin" : "user" },
      });
      await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      setForm({ displayName: "", username: "", password: "", admin: false });
      onClose();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t("users.add")}>
      <form onSubmit={submit} className="space-y-4">
        <Field label={t("field.displayName")}>
          {(id) => <Input id={id} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required />}
        </Field>
        <Field label={t("field.username")}>
          {(id) => (
            <Input
              id={id}
              autoCapitalize="none"
              autoCorrect="off"
              pattern="[a-zA-Z0-9._\-]{2,40}"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              required
            />
          )}
        </Field>
        <Field label={t("field.password")} hint={t("field.passwordHint")}>
          {(id) => (
            <Input id={id} type="password" minLength={10} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          )}
        </Field>
        <label className="flex items-center justify-between gap-3 text-[14.5px]">
          <span>{t("users.admin")}</span>
          <Toggle checked={form.admin} onChange={(admin) => setForm({ ...form, admin })} />
        </label>
        {error && <Notice tone="danger">{error}</Notice>}
        <Button type="submit" variant="primary" className="w-full" size="lg" loading={busy}>
          {t("users.add")}
        </Button>
      </form>
    </Modal>
  );
}

function EditUserModal({ user, isSelf, onClose }: { user: User; isSelf: boolean; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["admin", "users"] });
      if (isSelf) await qc.invalidateQueries({ queryKey: ["status"] });
      onClose();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(null);
    }
  }
  const patch = (body: object) => api(`/admin/users/${user.id}`, { method: "PATCH", body });

  return (
    <Modal open onClose={onClose} title={user.displayName}>
      <div className="space-y-5">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run("password", () => patch({ password }));
          }}
        >
          <Field label={t("users.resetPassword")} hint={t("field.passwordHint")}>
            {(id) => <Input id={id} type="password" minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </Field>
          <Button type="submit" size="sm" loading={busy === "password"}>
            {t("common.save")}
          </Button>
        </form>
        <div className="grid gap-2 border-t border-line pt-4">
          <Button
            loading={busy === "role"}
            onClick={() => run("role", () => patch({ role: user.role === "admin" ? "user" : "admin" }))}
          >
            {user.role === "admin" ? t("users.makeUser") : t("users.makeAdmin")}
          </Button>
          {user.twoFactor && (
            <Button
              loading={busy === "2fa"}
              onClick={() => {
                if (confirm(t("twofa.adminResetConfirm", { name: user.displayName }))) {
                  void run("2fa", () => api(`/admin/users/${user.id}/reset-2fa`, { method: "POST" }));
                }
              }}
            >
              {t("twofa.adminReset")}
            </Button>
          )}
          {!isSelf && (
            <Button loading={busy === "disable"} onClick={() => run("disable", () => patch({ disabled: !user.disabled }))}>
              {user.disabled ? t("users.enable") : t("users.disable")}
            </Button>
          )}
          {!isSelf && (
            <Button
              variant="danger"
              loading={busy === "delete"}
              onClick={() => {
                if (confirm(t("users.deleteConfirm", { name: user.displayName }))) {
                  void run("delete", () => api(`/admin/users/${user.id}`, { method: "DELETE" }));
                }
              }}
            >
              {t("common.delete")}
            </Button>
          )}
        </div>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  );
}
