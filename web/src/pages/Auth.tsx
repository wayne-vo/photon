import { useState, type FormEvent, type ReactNode } from "react";
import { Fingerprint } from "lucide-react";
import { isAbort, passkeysSupported, signInWithPasskey } from "@/lib/passkey";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { Logo } from "@/components/Shell";
import { Button, Field, Input, Notice } from "@/components/ui";

export function AuthFrame({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-5 py-10 pt-safe">
      <div className="w-full max-w-[400px] animate-fade-up">
        <div className="mb-8 flex items-center gap-3">
          <Logo className="size-11 rounded-[14px]" />
          <span className="font-display text-2xl font-extrabold tracking-tight">Photon</span>
        </div>
        <h1 className="font-display text-[30px] leading-tight font-extrabold tracking-tight">{title}</h1>
        <p className="mt-1.5 mb-7 text-[15px] text-muted">{subtitle}</p>
        <div className="rounded-[28px] border border-line bg-surface p-5 shadow-card sm:p-6">{children}</div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ ok: boolean; twoFactor?: boolean; challenge?: string }>("/auth/login", { body: { username, password } });
      if (res.twoFactor && res.challenge) {
        setChallenge(res.challenge);
        setCode("");
        setRecovery(false);
        return;
      }
      await qc.invalidateQueries();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  const [passkeyBusy, setPasskeyBusy] = useState(false);
  async function passkey() {
    setPasskeyBusy(true);
    setError(null);
    try {
      await signInWithPasskey();
      await qc.invalidateQueries();
    } catch (err) {
      if (!isAbort(err)) setError(errorMessage(t, err));
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/login/2fa", { body: { challenge, code } });
      setPassword("");
      await qc.invalidateQueries();
    } catch (err) {
      if (err instanceof ApiError && err.code === "challenge_expired") {
        setChallenge(null);
        setPassword("");
      }
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <AuthFrame
        title={recovery ? t("login.recoveryTitle") : t("login.codeTitle")}
        subtitle={recovery ? t("login.recoverySubtitle") : t("login.codeSubtitle")}
      >
        <form onSubmit={verify} className="space-y-4">
          <Field label={t("login.code")}>
            {(id) =>
              recovery ? (
                <Input
                  id={id}
                  key="recovery"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="xxxxx-xxxxx"
                  className="font-mono tracking-wider"
                  autoFocus
                  required
                />
              ) : (
                <Input
                  id={id}
                  key="totp"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  placeholder="123456"
                  className="text-center font-mono text-2xl tracking-[0.4em]"
                  autoFocus
                  required
                />
              )
            }
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
            {t("login.verify")}
          </Button>
          <div className="flex flex-col items-center gap-2 pt-1 text-[13.5px]">
            <button
              type="button"
              className="font-medium text-accent hover:underline"
              onClick={() => {
                setRecovery(!recovery);
                setCode("");
                setError(null);
              }}
            >
              {recovery ? t("login.useApp") : t("login.useRecovery")}
            </button>
            <button
              type="button"
              className="text-muted hover:underline"
              onClick={() => {
                setChallenge(null);
                setPassword("");
                setError(null);
              }}
            >
              {t("login.back")}
            </button>
          </div>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title={t("login.title")} subtitle={t("login.subtitle")}>
      <form onSubmit={submit} className="space-y-4">
        <Field label={t("field.username")}>
          {(id) => (
            <Input id={id} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" required />
          )}
        </Field>
        <Field label={t("field.password")}>
          {(id) => (
            <Input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          )}
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
          {t("login.submit")}
        </Button>
        {passkeysSupported() && (
          <>
            <div className="flex items-center gap-3 text-[12.5px] text-subtle">
              <span className="h-px flex-1 bg-line" />
              {t("login.or")}
              <span className="h-px flex-1 bg-line" />
            </div>
            <Button type="button" size="lg" className="w-full" icon={<Fingerprint className="size-5" />} loading={passkeyBusy} onClick={() => void passkey()}>
              {t("login.passkey")}
            </Button>
          </>
        )}
      </form>
    </AuthFrame>
  );
}

export function SetupPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const [form, setForm] = useState({ displayName: "", username: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/setup", { body: form });
      await qc.invalidateQueries();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title={t("setup.title")} subtitle={t("setup.subtitle")}>
      <form onSubmit={submit} className="space-y-4">
        <Field label={t("field.displayName")}>
          {(id) => (
            <Input id={id} value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} autoComplete="name" required />
          )}
        </Field>
        <Field label={t("field.username")}>
          {(id) => (
            <Input
              id={id}
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              pattern="[a-zA-Z0-9._\-]{2,40}"
              required
            />
          )}
        </Field>
        <Field label={t("field.password")} hint={t("field.passwordHint")}>
          {(id) => (
            <Input
              id={id}
              type="password"
              minLength={10}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              autoComplete="new-password"
              required
            />
          )}
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
          {t("setup.submit")}
        </Button>
      </form>
    </AuthFrame>
  );
}
