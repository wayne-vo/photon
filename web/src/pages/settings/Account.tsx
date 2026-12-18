import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Code2, Laptop, Moon, Smartphone, Sun } from "lucide-react";
import { api, useMe, type Locale, type Theme } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { describeUserAgent, formatRelative } from "@/lib/format";
import { Badge, Button, Card, Field, Input, Notice, PageHeader, Segmented, Spinner } from "@/components/ui";
import { TwoFactorCard } from "./TwoFactor";
import { PasskeysCard } from "./Passkeys";
import { AvatarEditor } from "@/components/AvatarEditor";

export function ProfilePage() {
  const { t } = useT();
  const { user } = useMe();
  const qc = useQueryClient();
  const [name, setName] = useState(user.displayName);
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: () => api("/me", { method: "PATCH", body: { displayName: name } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["status"] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    },
  });
  return (
    <div>
      <PageHeader title={t("settings.profile")} />
      <Card className="mb-4 p-5">
        <AvatarEditor />
      </Card>
      <Card className="p-5">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label={t("field.displayName")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} required />}</Field>
          <Field label={t("field.username")}>{(id) => <Input id={id} value={user.username} disabled />}</Field>
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary" loading={save.isPending} disabled={name.trim() === user.displayName}>
              {t("common.save")}
            </Button>
            {saved && <span className="text-[13.5px] font-medium text-success">{t("common.saved")}</span>}
            {save.error && <span className="text-[13.5px] text-danger">{errorMessage(t, save.error)}</span>}
          </div>
        </form>
      </Card>
    </div>
  );
}

export function AppearancePage() {
  const { t } = useT();
  const { user } = useMe();
  const qc = useQueryClient();
  const update = useMutation({
    mutationFn: (body: { theme?: Theme; locale?: Locale }) => api("/me", { method: "PATCH", body }),
    onMutate: (body) => {
      // Optimistic: apply immediately.
      qc.setQueryData(["status"], (old: { user: typeof user } | undefined) => (old ? { ...old, user: { ...old.user, ...body } } : old));
      if (body.locale) localStorage.setItem("photon.locale", body.locale);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["status"] }),
  });
  return (
    <div>
      <PageHeader title={t("settings.appearance")} />
      <Card className="space-y-6 p-5">
        <div className="space-y-2.5">
          <div className="text-[13px] font-medium text-muted">{t("appearance.theme")}</div>
          <Segmented<Theme>
            className="w-full"
            value={user.theme}
            onChange={(theme) => update.mutate({ theme })}
            options={[
              { value: "system", label: t("appearance.system"), icon: <Laptop className="size-4" /> },
              { value: "light", label: t("appearance.light"), icon: <Sun className="size-4" /> },
              { value: "dark", label: t("appearance.dark"), icon: <Moon className="size-4" /> },
            ]}
          />
        </div>
        <div className="space-y-2.5">
          <div className="text-[13px] font-medium text-muted">{t("appearance.language")}</div>
          <Segmented<Locale>
            className="w-full"
            value={user.locale}
            onChange={(locale) => update.mutate({ locale })}
            options={[
              { value: "de", label: "Deutsch" },
              { value: "en", label: "English" },
            ]}
          />
        </div>
      </Card>
    </div>
  );
}

interface SessionInfo {
  id: string;
  userAgent: string | null;
  createdAt: number;
  lastSeenAt: number;
  current: boolean;
}

export function SecurityPage() {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const [form, setForm] = useState({ current: "", next: "" });
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sessions = useQuery({ queryKey: ["sessions"], queryFn: () => api<SessionInfo[]>("/me/sessions") });
  const signOutOthers = useMutation({
    mutationFn: () => api("/me/sessions/others", { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sessions"] }),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await api("/me/password", { body: form });
      setForm({ current: "", next: "" });
      setMsg({ tone: "success", text: t("security.passwordChanged") });
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    } catch (err) {
      setMsg({ tone: "danger", text: errorMessage(t, err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader title={t("settings.security")} />
      <PasskeysCard />
      <TwoFactorCard />
      <Card className="p-5">
        <h2 className="mb-4 font-display text-[17px] font-bold">{t("security.password")}</h2>
        <form onSubmit={submit} className="space-y-4">
          <Field label={t("field.passwordCurrent")}>
            {(id) => (
              <Input id={id} type="password" autoComplete="current-password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} required />
            )}
          </Field>
          <Field label={t("field.passwordNew")} hint={t("field.passwordHint")}>
            {(id) => (
              <Input id={id} type="password" minLength={10} autoComplete="new-password" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} required />
            )}
          </Field>
          {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
          <Button type="submit" variant="primary" loading={busy}>
            {t("common.save")}
          </Button>
        </form>
      </Card>

      <Card className="p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="font-display text-[17px] font-bold">{t("security.sessions")}</h2>
          {(sessions.data?.length ?? 0) > 1 && (
            <Button size="sm" variant="ghost" loading={signOutOthers.isPending} onClick={() => signOutOthers.mutate()}>
              {t("security.signOutOthers")}
            </Button>
          )}
        </div>
        {sessions.isLoading ? (
          <Spinner />
        ) : (
          <ul className="divide-y divide-line">
            {sessions.data?.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-3">
                <span className="inline-flex size-9 items-center justify-center rounded-xl bg-surface-2 text-muted">
                  {/iPhone|Android/.test(s.userAgent ?? "") ? <Smartphone className="size-4" /> : <Laptop className="size-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14.5px] font-semibold">{describeUserAgent(s.userAgent)}</div>
                  <div className="text-[12.5px] text-subtle">{t("security.lastSeen", { when: formatRelative(s.lastSeenAt, locale) })}</div>
                </div>
                {s.current && <Badge tone="accent">{t("security.thisDevice")}</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

export function AboutPage() {
  const { t } = useT();
  const { version } = useMe();
  return (
    <div>
      <PageHeader title={t("settings.about")} subtitle={t("app.tagline")} />
      <Card className="divide-y divide-line">
        <Row label={t("about.version")} value={version} />
        <Row label={t("about.license")} value="MIT" />
        <a href="https://github.com/wayne-vo/photon" target="_blank" rel="noreferrer" className="flex items-center justify-between px-5 py-4 hover:bg-surface-2">
          <span className="text-[14.5px] text-muted">{t("about.source")}</span>
          <span className="flex items-center gap-1.5 text-[14.5px] font-semibold text-accent">
            <Code2 className="size-4" /> wayne-vo/photon
          </span>
        </a>
      </Card>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between px-5 py-4">
      <span className="text-[14.5px] text-muted">{label}</span>
      <span className="text-[14.5px] font-semibold">{value}</span>
    </div>
  );
}
