import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, FileText, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { contextMenu } from "@/components/Menu";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { usePref } from "@/lib/prefs";
import { isMac, linkBrowsers, useLinkBrowser } from "@/lib/links";
import { currentSubscription, disablePush, enablePush, needsHomeScreen, pushSupported } from "@/lib/push";
import { toast } from "@/components/Toast";
import { Button, Card, Field, Input, Modal, Notice, PageHeader, Section, Segmented, Toggle } from "@/components/ui";

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-[15px] font-semibold">{title}</div>
        {hint && <div className="mt-0.5 text-[13px] text-subtle">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** Senders without scam warnings (trusted from a mail's warning, or added here). */
function TrustedSenders() {
  const { t } = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mail", "trusted"], queryFn: () => api<{ value: string; createdAt: number }[]>("/mail/trusted") });
  const [value, setValue] = useState("");
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["mail", "trusted"] });
    void qc.invalidateQueries({ queryKey: ["mail", "message"] });
  };
  const add = async () => {
    try {
      await api("/mail/trusted", { body: { value } });
      setValue("");
      refresh();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const remove = async (v: string) => {
    await api(`/mail/trusted?value=${encodeURIComponent(v)}`, { method: "DELETE" }).catch(() => undefined);
    refresh();
  };
  return (
    <Section title={t("trust.title")} description={t("trust.intro")}>
      <Card className="divide-y divide-line">
        {q.data?.length ? (
          q.data.map((x) => (
            <div key={x.value} className="flex items-center gap-3 px-4 py-3" {...contextMenu(() => [{ label: t("trust.remove"), icon: <Trash2 />, danger: true, onClick: () => void remove(x.value) }])}>
              <ShieldCheck className="size-4 shrink-0 text-success" />
              <div className="min-w-0 flex-1 truncate text-[15px] font-semibold">
                {x.value.startsWith("@") ? x.value.slice(1) : x.value}
                {x.value.startsWith("@") && <span className="ml-2 text-[12.5px] font-normal text-subtle">{t("trust.whole")}</span>}
              </div>
              <button onClick={() => void remove(x.value)} title={t("trust.remove")} className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-danger">
                <Trash2 className="size-4" />
              </button>
            </div>
          ))
        ) : (
          <p className="px-4 py-3.5 text-[14px] text-subtle">{t("trust.none")}</p>
        )}
        <form
          className="flex gap-2 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) void add();
          }}
        >
          <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={t("trust.add")} autoCapitalize="none" className="flex-1" />
          <Button type="submit" variant="secondary" icon={<Plus className="size-4" />} disabled={!value.trim()}>
            {t("common.add")}
          </Button>
        </form>
      </Card>
    </Section>
  );
}

function Notifications() {
  const { t } = useT();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [vipOnly, setVipOnly] = usePref<boolean>("push.vipOnly", false);
  const [newsletters, setNewsletters] = usePref<boolean>("push.newsletters", false);
  const [knownOnly, setKnownOnly] = usePref<boolean>("push.knownOnly", false);
  const [quiet, setQuiet] = usePref<{ on: boolean; from: string; to: string }>("push.quiet", { on: false, from: "22:00", to: "07:00" });
  const [quietVip, setQuietVip] = usePref<boolean>("push.quietVip", true);
  useEffect(() => {
    void currentSubscription().then((s) => setOn(!!s && Notification.permission === "granted"));
  }, []);
  const supported = pushSupported();
  const home = needsHomeScreen();
  return (
    <Section title={t("mailprefs.push")} description={t("mailprefs.pushIntro")}>
      <Card className="divide-y divide-line">
        {home ? (
          <div className="p-4">
            <Notice>{t("mailprefs.pushHomeScreen")}</Notice>
          </div>
        ) : !supported ? (
          <div className="p-4">
            <Notice>{t("mailprefs.pushUnsupported")}</Notice>
          </div>
        ) : (
          <Row title={t("mailprefs.pushDevice")} hint={on ? t("mailprefs.pushOn") : t("mailprefs.pushOff")}>
            <Toggle
              checked={!!on}
              disabled={busy || on === null}
              onChange={async (v) => {
                setBusy(true);
                try {
                  if (v) await enablePush();
                  else await disablePush();
                  setOn(v);
                } catch (e) {
                  toast({ text: (e as Error).message === "denied" ? t("mailprefs.pushDenied") : errorMessage(t, e), tone: "danger" });
                } finally {
                  setBusy(false);
                }
              }}
            />
          </Row>
        )}
        <Row title={t("mailprefs.pushVipOnly")}>
          <Toggle checked={vipOnly} onChange={setVipOnly} />
        </Row>
        <Row title={t("mailprefs.pushNewsletters")}>
          <Toggle checked={newsletters} onChange={setNewsletters} />
        </Row>
        <Row title={t("mailprefs.pushKnownOnly")} hint={t("mailprefs.pushKnownOnlyHint")}>
          <Toggle checked={knownOnly} onChange={setKnownOnly} />
        </Row>
        <Row title={t("mailprefs.quiet")} hint={t("mailprefs.quietHint")}>
          <Toggle checked={quiet.on} onChange={(on) => setQuiet({ ...quiet, on })} />
        </Row>
        {quiet.on && (
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-[14px]">
            {t("mailprefs.quietFrom")}
            <Input type="time" value={quiet.from} onChange={(e) => setQuiet({ ...quiet, from: e.target.value })} className="w-[110px]" />
            {t("mailprefs.quietTo")}
            <Input type="time" value={quiet.to} onChange={(e) => setQuiet({ ...quiet, to: e.target.value })} className="w-[110px]" />
            <label className="ml-auto flex items-center gap-2 text-muted">
              <Toggle checked={quietVip} onChange={setQuietVip} /> {t("mailprefs.quietVip")}
            </label>
          </div>
        )}
        {on && (
          <div className="px-4 py-3">
            <Button size="sm" icon={<Bell className="size-3.5" />} onClick={() => void api("/mail/push/test", { method: "POST" })}>
              {t("mailprefs.pushTest")}
            </Button>
          </div>
        )}
      </Card>
    </Section>
  );
}

type Template = { id: number; name: string; subject: string; body: string };

function Templates() {
  const { t } = useT();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["mail", "templates"], queryFn: () => api<Template[]>("/mail/templates") });
  const [edit, setEdit] = useState<Partial<Template> | null>(null);
  const save = useMutation({
    mutationFn: (x: Partial<Template>) => api<Template[]>("/mail/templates", { body: x }),
    onSuccess: (d) => {
      qc.setQueryData(["mail", "templates"], d);
      setEdit(null);
    },
  });
  return (
    <Section
      title={t("mail.templates")}
      description={t("mailprefs.templatesIntro")}
      action={
        <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setEdit({ name: "", subject: "", body: "" })}>
          {t("common.add")}
        </Button>
      }
    >
      <Card className="divide-y divide-line">
        {!list.data?.length && <p className="p-4 text-[13.5px] text-subtle">{t("mailprefs.templatesNone")}</p>}
        {list.data?.map((x) => (
          <div key={x.id} className="flex items-center gap-3 px-4 py-3">
            <FileText className="size-4 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold">{x.name}</div>
              <div className="truncate text-[13px] text-subtle">{x.subject || x.body.slice(0, 80)}</div>
            </div>
            <button onClick={() => setEdit(x)} className="rounded-lg p-1.5 text-muted hover:text-fg">
              <Pencil className="size-4" />
            </button>
            <button
              onClick={async () => {
                await api(`/mail/templates/${x.id}`, { method: "DELETE" });
                void qc.invalidateQueries({ queryKey: ["mail", "templates"] });
              }}
              className="rounded-lg p-1.5 text-muted hover:text-danger"
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
      </Card>
      {edit && (
        <Modal open onClose={() => setEdit(null)} title={edit.id ? edit.name || "" : t("mailprefs.templateNew")}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(edit);
            }}
          >
            <Field label={t("mail.folder.name")}>{(id) => <Input id={id} required value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field>
            <Field label={t("mail.field.subject")} optional={t("common.optional")}>{(id) => <Input id={id} value={edit.subject ?? ""} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} />}</Field>
            <Field label={t("mailprefs.templateText")}>
              {(id) => (
                <textarea id={id} rows={7} required value={edit.body ?? ""} onChange={(e) => setEdit({ ...edit, body: e.target.value })} className="w-full rounded-xl border border-line bg-surface-2 px-3.5 py-2.5 text-[15px] outline-none focus:border-accent" />
              )}
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setEdit(null)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" loading={save.isPending}>
                {t("common.save")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </Section>
  );
}

/** How mail behaves – stored per user, the same on every device (push is per device). */
export function MailPrefsPage() {
  const { t } = useT();
  const [threads, setThreads] = usePref<boolean>("mail.threads", true);
  const [categories, setCategories] = usePref<boolean>("mail.categories", true);
  const [images, setImages] = usePref<"always" | "ask">("mailImages", "always");
  const [undo, setUndo] = usePref<number>("mail.undoSeconds", 10);
  const [follow, setFollow] = usePref<number>("mail.followUpDays", 3);
  const [start, setStart] = usePref<"mail" | "today">("startPage", "mail");
  const [swipeLeft, setSwipeLeft] = usePref<string>("mail.swipeLeft", "delete");
  const [swipeRight, setSwipeRight] = usePref<string>("mail.swipeRight", "read");
  const swipeSelect = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set(e.target.value)} className="h-9 rounded-xl border border-line bg-surface-2 px-2.5 text-[14px] font-semibold outline-none focus:border-accent">
      {(["delete", "archive", "read", "flag", "none"] as const).map((k) => (
        <option key={k} value={k}>
          {t(`mailprefs.swipe.${k}`)}
        </option>
      ))}
    </select>
  );
  const [newestFirst, setNewestFirst] = usePref<boolean>("mail.newestFirst", false);
  const [senderImages, setSenderImages] = usePref<boolean>("mail.senderImages", true);
  const [linkBrowser, setLinkBrowser] = useLinkBrowser();
  return (
    <div className="space-y-8">
      <PageHeader title={t("settings.mail")} subtitle={t("mailprefs.intro")} />
      <Card className="divide-y divide-line">
        <Row title={t("mailprefs.startPage")} hint={t("mailprefs.startPageHint")}>
          <Segmented value={start} onChange={setStart} options={[{ value: "mail", label: t("nav.mail") }, { value: "today", label: t("nav.today") }]} />
        </Row>
        <Row title={t("mailprefs.senderImages")} hint={t("mailprefs.senderImagesHint")}>
          <Toggle checked={senderImages} onChange={setSenderImages} />
        </Row>
        <Row title={t("mailprefs.threads")} hint={t("mailprefs.threadsHint")}>
          <Toggle checked={threads} onChange={setThreads} />
        </Row>
        <Row title={t("mailprefs.newestFirst")} hint={t("mailprefs.newestFirstHint")}>
          <Toggle checked={newestFirst} onChange={setNewestFirst} />
        </Row>
        <Row title={t("mailprefs.categories")} hint={t("mailprefs.categoriesHint")}>
          <Toggle checked={categories} onChange={setCategories} />
        </Row>
        <Row title={t("mailprefs.images")} hint={t("mailprefs.imagesHint")}>
          <Segmented
            value={images}
            onChange={setImages}
            options={[
              { value: "always", label: t("mailprefs.images.always") },
              { value: "ask", label: t("mailprefs.images.ask") },
            ]}
          />
        </Row>
        <Row title={t("mailprefs.undo")} hint={t("mailprefs.undoHint")}>
          <Segmented
            value={String(undo)}
            onChange={(v) => setUndo(Number(v))}
            options={["0", "5", "10", "20", "30"].map((v) => ({ value: v, label: v === "0" ? t("mailprefs.off") : `${v} s` }))}
          />
        </Row>
        <Row title={t("mailprefs.followUp")} hint={t("mailprefs.followUpHint")}>
          <Segmented
            value={String(follow)}
            onChange={(v) => setFollow(Number(v))}
            options={["1", "3", "7"].map((v) => ({ value: v, label: t("mailprefs.days", { n: v }) }))}
          />
        </Row>
      </Card>
      <Section title={t("mailprefs.swipe")} description={t("mailprefs.swipeIntro")}>
        <Card className="divide-y divide-line">
          <Row title={t("mailprefs.swipeLeft")}>{swipeSelect(swipeLeft, setSwipeLeft)}</Row>
          <Row title={t("mailprefs.swipeRight")}>{swipeSelect(swipeRight, setSwipeRight)}</Row>
        </Card>
      </Section>
      {linkBrowsers().length > 0 && (
        <Section title={t("mailprefs.links")} description={t(isMac() ? "mailprefs.linksIntroMac" : "mailprefs.linksIntro")}>
          <Card className="divide-y divide-line">
            <Row title={t("mailprefs.linksBrowser")} hint={t(isMac() ? "mailprefs.linksHintMac" : "mailprefs.linksHint")}>
              <select
                value={linkBrowser}
                onChange={(e) => setLinkBrowser(e.target.value as typeof linkBrowser)}
                className="h-9 max-w-[11rem] rounded-xl border border-line bg-surface-2 px-2.5 text-[14px] font-semibold outline-none focus:border-accent"
              >
                {linkBrowsers().map((k) => (
                  <option key={k} value={k}>
                    {t(k === "app" && isMac() ? "mailprefs.links.default" : `mailprefs.links.${k}`)}
                  </option>
                ))}
              </select>
            </Row>
          </Card>
        </Section>
      )}
      <Notifications />
      <TrustedSenders />
      <Templates />
    </div>
  );
}
