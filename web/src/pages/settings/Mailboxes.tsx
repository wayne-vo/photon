import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, AppWindow, AtSign, Check, ChevronRight, Copy, ExternalLink, PenLine, Plus, Trash2, Wifi } from "lucide-react";
import { SignatureEditor } from "@/components/mail/SignatureEditor";
import { toast } from "@/components/Toast";
import { api, ApiError } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { accountName, invalidateMail, useAccounts, type Account, type Area } from "@/lib/mail";
import { openWebmail, useWebmail } from "@/lib/webmail";
import { Badge, Button, Card, Field, Input, Modal, Notice, PageHeader, Segmented, Spinner, Toggle, cn } from "@/components/ui";

interface Detected {
  provider: string;
  name: string;
  color: string;
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpTls: boolean;
  username: string;
  savesSent: 0 | 1 | null;
  oauth: "microsoft" | null;
  appPassword: boolean;
  aliases: boolean;
  source: string;
}

const TILES = [
  { key: "icloud", name: "iCloud", color: "#3b82f6", domain: "icloud.com" },
  { key: "gmail", name: "Gmail", color: "#ea4335", domain: "gmail.com" },
  { key: "outlook", name: "Outlook · Microsoft 365", color: "#0a64d6", domain: "outlook.com" },
  { key: "outlookweb", name: "", color: "#0f6cbd", domain: "outlook.com" },
  { key: "imap", name: "", color: "#5b6b8c", domain: "" },
  { key: "disposable", name: "", color: "#8e8e93", domain: "" },
] as const;

const STEPS: Record<string, { steps: MessageKey[]; link?: string }> = {
  icloud: { steps: ["mailboxes.steps.icloud.1", "mailboxes.steps.icloud.2", "mailboxes.steps.icloud.3"], link: "https://account.apple.com/account/manage/section/security" },
  gmail: { steps: ["mailboxes.steps.gmail.1", "mailboxes.steps.gmail.2"], link: "https://myaccount.google.com/apppasswords" },
  yahoo: { steps: ["mailboxes.steps.yahoo.1"], link: "https://login.yahoo.com/account/security/app-passwords" },
  gmx: { steps: ["mailboxes.steps.gmx.1"] },
  webde: { steps: ["mailboxes.steps.gmx.1"] },
  tonline: { steps: ["mailboxes.steps.tonline.1"] },
};

const COLORS = ["#2563eb", "#0ea5e9", "#7048e8", "#0d9488", "#ea4335", "#f59e0b", "#18a058", "#db2777", "#64748b"];

function StatusDot({ a }: { a: Account }) {
  const { t } = useT();
  if (!a.enabled) return <Badge>{t("mailboxes.off")}</Badge>;
  if (a.state === "error") return <Badge tone="danger"><AlertTriangle className="size-3" /> {t("mailboxes.problem")}</Badge>;
  if (a.state === "ready") return <Badge tone="success"><Wifi className="size-3" /> {a.push ? t("mailboxes.live") : t("mailboxes.ready")}</Badge>;
  return <Badge>{t("mailboxes.connecting")}</Badge>;
}


function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {COLORS.map((c) => (
        <button key={c} type="button" onClick={() => onChange(c)} className={cn("size-8 rounded-full ring-offset-2 ring-offset-surface", value === c && "ring-2 ring-fg")} style={{ background: c }} />
      ))}
    </div>
  );
}

function ServerFields({ d, set }: { d: Detected; set: (p: Partial<Detected>) => void }) {
  const { t } = useT();
  const row = (label: string, host: keyof Detected, port: keyof Detected, tls: keyof Detected) => (
    <div className="grid grid-cols-[1fr_90px] gap-2">
      <Field label={label}>{(id) => <Input id={id} value={String(d[host])} onChange={(e) => set({ [host]: e.target.value })} />}</Field>
      <Field label={t("mailboxes.port")}>{(id) => <Input id={id} inputMode="numeric" value={String(d[port])} onChange={(e) => set({ [port]: Number(e.target.value) || 0 })} />}</Field>
      <label className="col-span-2 -mt-1 flex items-center gap-2 text-[13px] text-muted">
        <Toggle checked={!!d[tls]} onChange={(v) => set({ [tls]: v })} /> {t("mailboxes.ssl")}
      </label>
    </div>
  );
  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface-2 p-3">
      {row(t("mailboxes.imapServer"), "imapHost", "imapPort", "imapTls")}
      {row(t("mailboxes.smtpServer"), "smtpHost", "smtpPort", "smtpTls")}
      <Field label={t("mailboxes.username")}>{(id) => <Input id={id} value={d.username} onChange={(e) => set({ username: e.target.value })} autoCapitalize="none" />}</Field>
    </div>
  );
}

/** The Microsoft device code: open the page, enter the code, Photon waits. */
function MicrosoftSignIn({ email, extra, onDone, onCancel }: { email: string; extra: Record<string, unknown>; onDone: () => void; onCancel: () => void }) {
  const { t } = useT();
  const [code, setCode] = useState<{ id: string; code: string; url: string; interval: number } | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [sendError, setSendError] = useState("");
  const stop = useRef(false);
  useEffect(() => {
    stop.current = false;
    let timer: number;
    (async () => {
      try {
        const c = await api<{ id: string; code: string; url: string; interval: number }>("/mail/accounts/microsoft/start", { body: { email } });
        setCode(c);
        const poll = async () => {
          if (stop.current) return;
          try {
            const r = await api<{ waiting: boolean; sendError?: string }>("/mail/accounts/microsoft/poll", { body: { id: c.id, email, ...extra } });
            if (!r.waiting) return r.sendError ? setSendError(r.sendError) : onDone();
            timer = window.setTimeout(poll, c.interval * 1000);
          } catch (e) {
            setErr(errorMessage(t, e));
          }
        };
        timer = window.setTimeout(poll, c.interval * 1000);
      } catch (e) {
        setErr(errorMessage(t, e));
      }
    })();
    return () => {
      stop.current = true;
      window.clearTimeout(timer);
    };
  }, [email]); // eslint-disable-line react-hooks/exhaustive-deps
  if (sendError)
    return (
      <div className="space-y-4">
        <Notice tone="danger">
          {t("mailboxes.ms.sendProblem")} {errorMessage(t, { code: sendError })}
        </Notice>
        <Button variant="primary" className="w-full" onClick={onDone}>
          {t("common.ok")}
        </Button>
      </div>
    );
  return (
    <div className="space-y-4">
      {err ? (
        <Notice tone="danger">{err}</Notice>
      ) : !code ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : (
        <>
          <Notice>{t("mailboxes.ms.imapHint")}</Notice>
          <p className="text-[14.5px] text-muted">{t("mailboxes.ms.intro")}</p>
          <div className="flex items-center justify-center gap-3 rounded-2xl bg-surface-2 py-5">
            <span className="font-mono text-[28px] font-bold tracking-[0.2em]">{code.code}</span>
            <button
              onClick={() => {
                void navigator.clipboard?.writeText(code.code);
                setCopied(true);
              }}
              className="rounded-lg p-2 text-muted hover:text-fg"
            >
              {copied ? <Check className="size-5 text-success" /> : <Copy className="size-5" />}
            </button>
          </div>
          <a href={code.url} target="_blank" rel="noopener" className="block">
            <Button variant="primary" className="w-full" icon={<ExternalLink className="size-4" />}>
              {t("mailboxes.ms.open")}
            </Button>
          </a>
          <p className="flex items-center justify-center gap-2 text-[13px] text-subtle">
            <Spinner className="size-4" /> {t("mailboxes.ms.waiting")}
          </p>
        </>
      )}
      <Button variant="ghost" className="w-full" onClick={onCancel}>
        {t("common.cancel")}
      </Button>
    </div>
  );
}

function AddMailbox({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [step, setStep] = useState<"pick" | "address" | "password" | "microsoft" | "disposable">("pick");
  const [tile, setTile] = useState<string>("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const area: Area = "private";
  const [d, setD] = useState<Detected | null>(null);
  const [password, setPassword] = useState("");
  const [showServer, setShowServer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [wish, setWish] = useState("");
  const [variant, setVariant] = useState<"private" | "work">("private");
  const webmail = useWebmail().data?.available;

  const finish = () => {
    void invalidateMail(qc);
    onClose();
  };

  const detect = async (e: FormEvent) => {
    e.preventDefault();
    if (tile === "outlookweb") {
      onClose();
      return openWebmail({ email, name, variant });
    }
    setErr("");
    setBusy(true);
    try {
      const r = await api<Detected>("/mail/detect", { body: { email } });
      setD(r);
      setShowServer(r.source === "guessed");
      setStep(r.oauth === "microsoft" ? "microsoft" : "password");
    } catch (x) {
      setErr(errorMessage(t, x));
    } finally {
      setBusy(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!d) return;
    setErr("");
    setBusy(true);
    try {
      await api("/mail/accounts", {
        body: {
          email, name, area, provider: d.provider, color: d.color, password: password.replace(d.appPassword ? /\s+/g : /^$/, ""),
          imapHost: d.imapHost, imapPort: d.imapPort, imapTls: d.imapTls, smtpHost: d.smtpHost, smtpPort: d.smtpPort, smtpTls: d.smtpTls,
          username: d.username, savesSent: d.savesSent,
        },
      });
      finish();
    } catch (x) {
      const stage = x instanceof ApiError ? (x as ApiError & { stage?: string }).stage : undefined;
      setErr(errorMessage(t, x) + (stage ? ` (${stage.toUpperCase()})` : ""));
      if (x instanceof ApiError && ["mail_not_found", "mail_unreachable", "mail_certificate"].includes(x.code)) setShowServer(true);
    } finally {
      setBusy(false);
    }
  };

  const providerName = d ? (d.provider === "imap" ? d.name : d.name) : "";
  const steps = d ? STEPS[d.provider] : undefined;

  return (
    <Modal open onClose={onClose} title={t("mailboxes.add")}>
      {step === "pick" && (
        <div className="grid grid-cols-2 gap-2.5">
          {TILES.filter((x) => x.key !== "outlookweb" || webmail).map((x) => (
            <button
              key={x.key}
              onClick={() => {
                setTile(x.key);
                setStep(x.key === "disposable" ? "disposable" : "address");
              }}
              className={cn("flex flex-col items-start gap-2 rounded-2xl border border-line bg-surface-2 p-3.5 text-left hover:border-accent", x.key.startsWith("outlook") && "col-span-2")}
            >
              <span className="inline-flex size-10 items-center justify-center rounded-xl text-[17px] font-bold text-white" style={{ background: x.color }}>
                {x.key === "imap" ? <AtSign className="size-5" /> : x.key === "disposable" ? <Trash2 className="size-5" /> : x.key === "outlookweb" ? <AppWindow className="size-5" /> : x.name[0]}
              </span>
              <span className="text-[14.5px] font-semibold">{x.key === "imap" ? t("mailboxes.other") : x.key === "disposable" ? t("mailboxes.disposable") : x.key === "outlookweb" ? t("webmail.tile") : x.name}</span>
              {x.key === "disposable" && <span className="-mt-1.5 text-[12px] text-subtle">{t("mailboxes.disposableHint")}</span>}
              {x.key === "outlookweb" && <span className="-mt-1.5 text-[12px] text-subtle">{t("webmail.tileHint")}</span>}
            </button>
          ))}
        </div>
      )}

      {step === "address" && (
        <form onSubmit={detect} className="space-y-4">
          {tile === "outlookweb" && (
            <>
              <Field label={t("webmail.kindLabel")}>
                {() => (
                  <div className="grid grid-cols-2 gap-2">
                    {(["private", "work"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setVariant(v)}
                        className={cn(
                          "rounded-xl border px-3 py-2.5 text-left text-[13.5px]",
                          variant === v ? "border-accent bg-accent/10 text-fg" : "border-line bg-surface-2 text-muted hover:border-accent",
                        )}
                      >
                        <span className="block font-semibold">{t(v === "private" ? "webmail.kindPrivate" : "webmail.kindWork")}</span>
                        <span className="mt-0.5 block text-[12px] text-subtle">{t(v === "private" ? "webmail.kindPrivateHint" : "webmail.kindWorkHint")}</span>
                      </button>
                    ))}
                  </div>
                )}
              </Field>
              <Notice>{t(variant === "work" ? "webmail.introWork" : "webmail.intro")}</Notice>
            </>
          )}
          <Field label={t("field.email")} hint={tile === "icloud" ? t("mailboxes.icloudAddressHint") : undefined}>
            {(id) => <Input id={id} type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} autoCapitalize="none" autoComplete="email" placeholder={`name@${TILES.find((x) => x.key === tile)?.domain || "example.com"}`} />}
          </Field>
          <Field label={t("mailboxes.senderName")} hint={t("mailboxes.senderNameHint")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />}</Field>
          {err && <Notice tone="danger">{err}</Notice>}
          <div className="flex justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setStep("pick")}>
              {t("common.back")}
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {t("common.next")}
            </Button>
          </div>
        </form>
      )}

      {step === "password" && d && (
        <form onSubmit={save} className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex size-10 items-center justify-center rounded-xl text-[17px] font-bold text-white" style={{ background: d.color }}>
              {providerName[0]?.toUpperCase()}
            </span>
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold">{email}</div>
              <div className="text-[12.5px] text-subtle">{t(`mailboxes.source.${d.source}` as MessageKey, { name: providerName })}</div>
            </div>
          </div>
          {steps && (
            <ol className="list-decimal space-y-1 rounded-2xl bg-accent-soft py-3 pr-3 pl-8 text-[13.5px]">
              {steps.steps.map((s) => (
                <li key={s}>{t(s)}</li>
              ))}
              {steps.link && (
                <li className="list-none -ml-5">
                  <a href={steps.link} target="_blank" rel="noopener" className="inline-flex items-center gap-1 font-semibold text-accent">
                    {t("mailboxes.openProvider")} <ExternalLink className="size-3.5" />
                  </a>
                </li>
              )}
            </ol>
          )}
          <Field label={d.appPassword ? t("mailboxes.appPassword") : t("field.password")}>
            {(id) => <Input id={id} type="password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" placeholder={d.appPassword ? "xxxx-xxxx-xxxx-xxxx" : ""} />}
          </Field>
          <button type="button" onClick={() => setShowServer(!showServer)} className="text-[13px] font-semibold text-accent">
            {showServer ? t("mailboxes.hideServer") : t("mailboxes.showServer")}
          </button>
          {showServer && <ServerFields d={d} set={(p) => setD({ ...d, ...p })} />}
          {err && <Notice tone="danger">{err}</Notice>}
          <div className="flex justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setStep("address")}>
              {t("common.back")}
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {busy ? t("mailboxes.testing") : t("mailboxes.connect")}
            </Button>
          </div>
        </form>
      )}

      {step === "microsoft" && <MicrosoftSignIn email={email} extra={{ name, area }} onDone={finish} onCancel={() => setStep("address")} />}

      {step === "disposable" && (
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr("");
            try {
              await api("/mail/accounts/disposable", { body: { name: wish, area } });
              finish();
            } catch (x) {
              setErr(errorMessage(t, x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="text-[14px] text-muted">{t("mailboxes.disposableIntro")}</p>
          <Field label={t("mailboxes.disposableName")} optional={t("common.optional")}>{(id) => <Input id={id} value={wish} onChange={(e) => setWish(e.target.value)} autoCapitalize="none" />}</Field>
          {err && <Notice tone="danger">{err}</Notice>}
          <div className="flex justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setStep("pick")}>
              {t("common.back")}
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {t("common.create")}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Signature of one sender address; empty = the mailbox's signature is used. */
function IdentitySignature({ id, value, onDone }: { id: number; value: string; onDone: () => void }) {
  const { t } = useT();
  const [v, setV] = useState(value);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2 px-3 pb-3">
      <SignatureEditor value={v} onChange={setV} placeholder={t("sig.identityPlaceholder")} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>{t("common.cancel")}</Button>
        <Button
          size="sm"
          variant="primary"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api(`/mail/identities/${id}`, { method: "PATCH", body: { signature: v.trim() === "<br>" ? "" : v } });
              toast({ text: t("common.saved") });
              onDone();
            } catch (e) {
              toast({ text: errorMessage(t, e), tone: "danger" });
            } finally {
              setBusy(false);
            }
          }}
        >
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

function Aliases({ a }: { a: Account }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [sigOpen, setSigOpen] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState(a.name);
  const [err, setErr] = useState("");
  const refresh = () => void qc.invalidateQueries({ queryKey: ["mail"] });
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-2xl border border-line">
        {a.identities.map((i, n) => (
          <div key={i.id} className={cn(n > 0 && "border-t border-line")}>
          <div className="flex items-center gap-3 px-3 py-2.5">
            <button
              onClick={async () => {
                await api(`/mail/identities/${i.id}`, { method: "PATCH", body: { isDefault: true } });
                refresh();
              }}
              title={t("mailboxes.alias.makeDefault")}
              className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full border-2", i.isDefault ? "border-accent bg-accent text-white" : "border-line-strong")}
            >
              {i.isDefault && <Check className="size-3.5" />}
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-semibold">{i.email}</div>
              <div className="truncate text-[12.5px] text-subtle">{i.name || a.name || "–"}{i.isDefault ? ` · ${t("mailboxes.alias.default")}` : ""}</div>
            </div>
            <button
              onClick={() => setSigOpen(sigOpen === i.id ? null : i.id)}
              title={t("mailboxes.signature")}
              className={cn("rounded-lg p-1.5 hover:text-fg", i.signature ? "text-accent" : "text-subtle")}
            >
              <PenLine className="size-4" />
            </button>
            {i.email !== a.email && (
              <button
                onClick={async () => {
                  await api(`/mail/identities/${i.id}`, { method: "DELETE" });
                  refresh();
                }}
                className="rounded-lg p-1.5 text-subtle hover:text-danger"
              >
                <Trash2 className="size-4" />
              </button>
            )}
          </div>
          {sigOpen === i.id && <IdentitySignature id={i.id} value={i.signature} onDone={() => { setSigOpen(null); refresh(); }} />}
          </div>
        ))}
      </div>
      <form
        className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={async (e) => {
          e.preventDefault();
          setErr("");
          try {
            await api(`/mail/accounts/${a.id}/identities`, { body: { email, name } });
            setEmail("");
            refresh();
          } catch (x) {
            setErr(errorMessage(t, x));
          }
        }}
      >
        <Input type="email" required placeholder={t("mailboxes.alias.address")} value={email} onChange={(e) => setEmail(e.target.value)} autoCapitalize="none" />
        <Input placeholder={t("mailboxes.senderName")} value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" icon={<Plus className="size-4" />}>
          {t("common.add")}
        </Button>
      </form>
      {err && <Notice tone="danger">{err}</Notice>}
      <p className="text-[12.5px] text-subtle">{t(a.provider === "icloud" ? "mailboxes.alias.hintIcloud" : "mailboxes.alias.hint")}</p>
    </div>
  );
}

function EditMailbox({ a, onClose }: { a: Account; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: a.name, label: a.label, color: a.color, area: a.area, signature: a.signature, notify: a.notify, enabled: a.enabled });
  const [password, setPassword] = useState("");
  const [server, setServer] = useState<Detected | null>(null);
  const [reauth, setReauth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"general" | "aliases" | "server">("general");
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      await api(`/mail/accounts/${a.id}`, {
        method: "PATCH",
        body: {
          ...f,
          password: password || undefined,
          server: server ? { imapHost: server.imapHost, imapPort: server.imapPort, imapTls: server.imapTls, smtpHost: server.smtpHost, smtpPort: server.smtpPort, smtpTls: server.smtpTls, username: server.username } : undefined,
        },
      });
      void invalidateMail(qc);
      onClose();
    } catch (x) {
      setErr(errorMessage(t, x));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(t("mailboxes.removeConfirm", { email: a.email }))) return;
    await api(`/mail/accounts/${a.id}`, { method: "DELETE" });
    void invalidateMail(qc);
    onClose();
  };
  const webmail = a.provider === "outlookweb";
  const disposable = a.provider === "disposable" || webmail;
  return (
    <Modal open onClose={onClose} title={a.email}>
      {reauth ? (
        <MicrosoftSignIn email={a.email} extra={{ accountId: a.id }} onDone={() => { void invalidateMail(qc); onClose(); }} onCancel={() => setReauth(false)} />
      ) : (
        <div className="max-h-[72vh] space-y-4 overflow-y-auto pr-1">
          {!disposable && (
            <Segmented
              value={tab}
              onChange={setTab}
              className="w-full"
              options={[
                { value: "general", label: t("mailboxes.tab.general") },
                { value: "aliases", label: t("mailboxes.tab.aliases") },
                { value: "server", label: t("mailboxes.tab.server") },
              ]}
            />
          )}
          {a.state === "error" && <Notice tone="danger">{errorMessage(t, { code: a.error })}</Notice>}
          {webmail && (
            <div className="space-y-2">
              <p className="text-[13.5px] text-muted">{t("webmail.about")}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  icon={<AppWindow className="size-4" />}
                  onClick={() => {
                    onClose();
                    openWebmail({ accountId: a.id, email: a.email });
                  }}
                >
                  {t("webmail.open")}
                </Button>
                <Button
                  variant="ghost"
                  icon={<Copy className="size-4" />}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(JSON.stringify(await api(`/mail/accounts/${a.id}/webmail-diagnosis`)));
                      toast({ text: t("webmail.diagnosisCopied") });
                    } catch (x) {
                      setErr(errorMessage(t, x));
                    }
                  }}
                >
                  {t("webmail.diagnosis")}
                </Button>
              </div>
            </div>
          )}
          {tab === "general" && (
            <>
              <Field label={t("mailboxes.senderName")}>{(id) => <Input id={id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
              <Field label={t("mailboxes.label")} hint={t("mailboxes.labelHint")}>{(id) => <Input id={id} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder={a.email} />}</Field>
              <Field label={t("mailboxes.color")}>{() => <ColorPicker value={f.color} onChange={(color) => setF({ ...f, color })} />}</Field>
              {!disposable && (
                <Field label={t("mailboxes.signature")} hint={a.identities.length > 1 ? t("sig.accountHint") : undefined}>
                  {() => <SignatureEditor value={f.signature} onChange={(signature) => setF((o) => ({ ...o, signature }))} placeholder={t("sig.placeholder")} />}
                </Field>
              )}
              <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
                {t("mailboxes.notify")} <Toggle checked={f.notify} onChange={(notify) => setF({ ...f, notify })} />
              </label>
              <label className="flex items-center justify-between gap-3 text-[14.5px] font-medium">
                {t("mailboxes.enabled")} <Toggle checked={f.enabled} onChange={(enabled) => setF({ ...f, enabled })} />
              </label>
            </>
          )}
          {tab === "aliases" && <Aliases a={a} />}
          {tab === "server" && (
            <>
              {a.auth === "microsoft" ? (
                <div className="space-y-2">
                  <p className="text-[14px] text-muted">{t("mailboxes.ms.signedIn")}</p>
                  <Button onClick={() => setReauth(true)}>{t("mailboxes.ms.renew")}</Button>
                </div>
              ) : (
                <>
                  <Field label={t("mailboxes.newPassword")} optional={t("common.optional")}>
                    {(id) => <Input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />}
                  </Field>
                  <ServerFields
                    d={server ?? { provider: a.provider, name: "", color: a.color, imapHost: a.imapHost, imapPort: a.imapPort, imapTls: a.imapTls, smtpHost: a.smtpHost, smtpPort: a.smtpPort, smtpTls: a.smtpTls, username: a.username, savesSent: null, oauth: null, appPassword: false, aliases: false, source: "" }}
                    set={(p) => setServer((o) => ({ ...(o ?? { provider: a.provider, name: "", color: a.color, imapHost: a.imapHost, imapPort: a.imapPort, imapTls: a.imapTls, smtpHost: a.smtpHost, smtpPort: a.smtpPort, smtpTls: a.smtpTls, username: a.username, savesSent: null, oauth: null, appPassword: false, aliases: false, source: "" }), ...p }))}
                  />
                </>
              )}
            </>
          )}
          {err && <Notice tone="danger">{err}</Notice>}
          <div className="flex items-center justify-between gap-2 pt-1">
            <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={() => void remove()}>
              {t("mailboxes.remove")}
            </Button>
            {tab !== "aliases" && (
              <Button variant="primary" loading={busy} onClick={() => void save()}>
                {t("common.save")}
              </Button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function MailboxesPage() {
  const { t } = useT();
  const accounts = useAccounts();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(params.get("add") === "1");
  const [editing, setEditing] = useState<number | null>(() => Number(params.get("edit")) || null);
  const editingAccount = accounts.data?.find((a) => a.id === editing);
  const list = (items: Account[]) =>
    items.length ? (
      <Card className="overflow-hidden">
        {items.map((a, i) => (
          <button key={a.id} onClick={() => setEditing(a.id)} className={cn("flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2", i > 0 && "border-t border-line")}>
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl text-[16px] font-bold text-white" style={{ background: a.color }}>
              {accountName(a, accounts.data)[0].toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold">{accountName(a, accounts.data)}</div>
              <div className="truncate text-[12.5px] text-subtle">
                {accountName(a, accounts.data) !== a.email ? a.email : a.name || a.provider}
                {a.identities.length > 1 && ` · ${t("mailboxes.aliasCount", { n: a.identities.length - 1 })}`}
              </div>
            </div>
            <StatusDot a={a} />
            <ChevronRight className="size-4 shrink-0 text-subtle" />
          </button>
        ))}
      </Card>
    ) : (
      <p className="px-3 text-[13.5px] text-subtle">{t("mailboxes.none")}</p>
    );
  return (
    <div className="space-y-6">
      <PageHeader title={t("settings.mailboxes")} subtitle={t("mailboxes.intro")} />
      <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
        {t("mailboxes.add")}
      </Button>
      {accounts.isLoading ? (
        <Spinner />
      ) : (
        <>
          {list(accounts.data ?? [])}
        </>
      )}
      {adding && (
        <AddMailbox
          onClose={() => {
            setAdding(false);
            if (params.get("add")) setParams({}, { replace: true });
          }}
        />
      )}
      {editingAccount && <EditMailbox a={editingAccount} onClose={() => setEditing(null)} />}
    </div>
  );
}
