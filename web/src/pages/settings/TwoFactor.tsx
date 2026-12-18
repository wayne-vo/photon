import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, ShieldAlert, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { needsShareSheet, shareFiles } from "@/lib/download";
import { errorMessage, useT } from "@/lib/i18n";
import { Badge, Button, Card, Field, Input, Modal, Notice } from "@/components/ui";

interface TwoFactorStatus {
  enabled: boolean;
  recoveryCodesLeft: number;
}

interface SetupData {
  secret: string;
  uri: string;
  qr: string;
}

function CodeInput({ value, onChange, allowRecovery }: { value: string; onChange: (v: string) => void; allowRecovery?: boolean }) {
  const { t } = useT();
  return (
    <Field label={t("login.code")}>
      {(id) => (
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(allowRecovery ? e.target.value : e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode={allowRecovery ? "text" : "numeric"}
          autoComplete="one-time-code"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={allowRecovery ? "123456 / xxxxx-xxxxx" : "123456"}
          className="font-mono tracking-wider"
          required
        />
      )}
    </Field>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const text = codes.join("\n");
  return (
    <div className="space-y-4">
      <Notice tone="info">{t("twofa.codesIntro")}</Notice>
      <ul className="grid grid-cols-2 gap-2 rounded-2xl border border-line bg-surface-2 p-4 font-mono text-[15px] tracking-wider">
        {codes.map((c) => (
          <li key={c} className="text-center select-all">
            {c}
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          onClick={async () => {
            await navigator.clipboard?.writeText(text).catch(() => undefined);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          {copied ? t("twofa.copied") : t("twofa.copy")}
        </Button>
        <Button
          type="button"
          onClick={() => {
            const blob = new Blob([`Photon – ${t("twofa.codesTitle")}\n\n${text}\n`], { type: "text/plain" });
            // Installed app on iPhone/iPad: a file link would strand the user in the file preview.
            if (needsShareSheet() && typeof navigator.share === "function") {
              void shareFiles([new File([blob], "photon-recovery-codes.txt", { type: "text/plain" })]);
              return;
            }
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "photon-recovery-codes.txt";
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }}
        >
          <Download className="size-4" />
          {t("twofa.download")}
        </Button>
      </div>
      <Button type="button" variant="primary" size="lg" className="w-full" onClick={onDone}>
        {t("twofa.done")}
      </Button>
    </div>
  );
}

function SetupModal({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<SetupData | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(e: FormEvent, fn: () => Promise<void>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  const finish = () => {
    void qc.invalidateQueries({ queryKey: ["2fa"] });
    void qc.invalidateQueries({ queryKey: ["status"] });
    void qc.invalidateQueries({ queryKey: ["sessions"] });
    onClose();
  };

  return (
    <Modal open onClose={codes ? finish : onClose} title={codes ? t("twofa.codesTitle") : t("twofa.title")}>
      {codes ? (
        <RecoveryCodes codes={codes} onDone={finish} />
      ) : !setup ? (
        <form
          className="space-y-4"
          onSubmit={(e) => run(e, async () => setSetup(await api<SetupData>("/me/2fa/setup", { body: { password } })))}
        >
          <p className="text-[14.5px] text-muted">{t("twofa.step1")}</p>
          <Field label={t("field.passwordCurrent")}>
            {(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <Button type="submit" variant="primary" className="w-full" size="lg" loading={busy}>
            {t("twofa.continue")}
          </Button>
        </form>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) =>
            run(e, async () => {
              const res = await api<{ recoveryCodes: string[] }>("/me/2fa/enable", { body: { code } });
              setCodes(res.recoveryCodes);
            })
          }
        >
          <p className="text-[14.5px] text-muted">{t("twofa.step2")}</p>
          <div className="flex justify-center">
            <img
              src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qr)}`}
              alt="QR"
              className="size-52 rounded-2xl bg-white p-2"
            />
          </div>
          <a href={setup.uri} className="block text-center text-[13.5px] font-medium text-accent hover:underline sm:hidden">
            {t("twofa.openApp")}
          </a>
          <div className="space-y-1">
            <div className="text-[12.5px] text-subtle">{t("twofa.manual")}</div>
            <code className="block rounded-xl bg-surface-2 px-3 py-2 text-center font-mono text-[13px] tracking-wider break-all select-all">
              {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
            </code>
          </div>
          <CodeInput value={code} onChange={setCode} />
          {error && <Notice tone="danger">{error}</Notice>}
          <Button type="submit" variant="primary" className="w-full" size="lg" loading={busy} disabled={code.length !== 6}>
            {t("twofa.activate")}
          </Button>
        </form>
      )}
    </Modal>
  );
}

function ConfirmModal({ mode, onClose }: { mode: "disable" | "codes"; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const finish = () => {
    void qc.invalidateQueries({ queryKey: ["2fa"] });
    void qc.invalidateQueries({ queryKey: ["status"] });
    onClose();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "disable") {
        await api("/me/2fa/disable", { body: { password, code } });
        finish();
      } else {
        const res = await api<{ recoveryCodes: string[] }>("/me/2fa/recovery-codes", { body: { password, code } });
        setCodes(res.recoveryCodes);
      }
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={codes ? finish : onClose} title={mode === "disable" ? t("twofa.disable") : t("twofa.newCodes")}>
      {codes ? (
        <RecoveryCodes codes={codes} onDone={finish} />
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <p className="text-[14.5px] text-muted">
            {t("twofa.disableHint")} {mode === "codes" && t("twofa.newCodesHint")}
          </p>
          <Field label={t("field.passwordCurrent")}>
            {(id) => <Input id={id} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />}
          </Field>
          <CodeInput value={code} onChange={setCode} allowRecovery />
          {error && <Notice tone="danger">{error}</Notice>}
          <Button type="submit" variant={mode === "disable" ? "danger" : "primary"} className="w-full" size="lg" loading={busy}>
            {mode === "disable" ? t("twofa.disable") : t("twofa.newCodes")}
          </Button>
        </form>
      )}
    </Modal>
  );
}

export function TwoFactorCard() {
  const { t } = useT();
  const status = useQuery({ queryKey: ["2fa"], queryFn: () => api<TwoFactorStatus>("/me/2fa") });
  const [dialog, setDialog] = useState<"setup" | "disable" | "codes" | null>(null);
  const enabled = status.data?.enabled ?? false;

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-display text-[17px] font-bold">
          {enabled ? <ShieldCheck className="size-5 text-success" /> : <ShieldAlert className="size-5 text-warning" />}
          {t("twofa.title")}
        </h2>
        {status.data && <Badge tone={enabled ? "success" : "warning"}>{enabled ? t("twofa.on") : t("twofa.off")}</Badge>}
      </div>
      <p className="text-[14px] text-muted">{t("twofa.intro")}</p>
      {status.data && !enabled && (
        <>
          <div className="mt-3">
            <Notice tone="info">{t("twofa.recommend")}</Notice>
          </div>
          <Button variant="primary" className="mt-4" onClick={() => setDialog("setup")}>
            {t("twofa.setup")}
          </Button>
        </>
      )}
      {status.data && enabled && (
        <>
          <p className="mt-3 text-[13.5px] font-medium">{t("twofa.codesLeft", { n: status.data.recoveryCodesLeft })}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setDialog("codes")}>
              {t("twofa.newCodes")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog("disable")}>
              {t("twofa.disable")}
            </Button>
          </div>
        </>
      )}
      {dialog === "setup" && <SetupModal onClose={() => setDialog(null)} />}
      {(dialog === "disable" || dialog === "codes") && <ConfirmModal mode={dialog} onClose={() => setDialog(null)} />}
    </Card>
  );
}
