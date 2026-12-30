import { dateText } from "@/lib/intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { openExternal } from "@/lib/links";
import { useQueryClient } from "@tanstack/react-query";
import {
  Archive, BellOff, Bell, ChevronLeft, ChevronDown, ChevronUp, Code2, CornerUpLeft, CornerUpRight, Download, Eye, FileText, FolderInput, Image as ImageIcon,
  Mail, MailOpen, MoreHorizontal, Printer, Clock, AlarmClockOff, Reply, ReplyAll, ShieldAlert, ShieldOff, Star, Trash2, Undo2, UserX, MailX, Copy, PenSquare, CalendarPlus, ListTodo, Info, FileDown, Cloud, FileStack,
  Sparkles, MessageCircle, Square, ArrowUpDown, Languages,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { aiWrite, useAiReady } from "@/lib/ai";
import { detectLanguage, languageName, saveLanguage, savedLanguage, useTranslation, type Language } from "@/lib/translate";
import { SummaryCard } from "@/components/ai/SummaryCard";
import { TranslateBar, languageItems } from "@/components/ai/TranslateBar";
import { api } from "@/lib/api";
import { useT, errorMessage, type T } from "@/lib/i18n";
import {
  accountName, boxPath, invalidateMail, undo as undoAction, useAccounts, useMailAction, useMessageBody, useOverview, useThread, displayName,
  type Action, type MessageBody, type MessageSummary,
  mergeRoles,
} from "@/lib/mail";
import { draftFrom, forwardFrom, openCompose, replyFrom, textToHtml, signatureHtml } from "@/lib/compose";
import { formatBytes } from "@/lib/format";
import { contextMenu, copyText, useMenu, type MenuItem } from "@/components/Menu";
import { openDialog } from "@/lib/dialogs";
import { InviteCard } from "./InviteCard";
import { showSenderCard } from "./SenderCard";
import { CloudPicker } from "@/components/CloudPicker";
import { openPaperless } from "@/lib/paperless";
import { download, needsShareSheet } from "@/lib/download";
import { viewAttachment, viewMailPdf } from "@/lib/viewer";
import { toast } from "@/components/Toast";
import { Button, Spinner, cn } from "@/components/ui";
import { MailFrame, TextBody } from "./MailFrame";
import { usePref } from "@/lib/prefs";
import { SenderAvatar } from "./MessageList";
import { folderName } from "./MailboxNav";

function useIsDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

/** Runs an action and offers "Undo" in a toast. */
export function useActionWithUndo() {
  const { t } = useT();
  const qc = useQueryClient();
  const action = useMailAction();
  return async (ids: number[], a: Action, label: string, target?: number) => {
    try {
      const r = await action.mutateAsync({ ids, action: a, target });
      toast({
        text: label,
        action: r.undo
          ? {
              label: t("mail.undo"),
              run: async () => {
                await undoAction(r.undo!).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }));
                void invalidateMail(qc);
              },
            }
          : undefined,
      });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
}

/** Opens "send to Paperless" for a mail: the given attachments (and/or the mail as PDF) ticked. */
export function paperlessFor(b: MessageBody, parts: string[], pdf: boolean) {
  openPaperless({
    messageId: b.message.id,
    subject: b.message.subject,
    date: b.message.date,
    attachments: b.attachments.filter((a) => !a.inline).map(({ part, name, type, size }) => ({ part, name, type, size })),
    parts,
    pdf,
  });
}

function Attachments({ body }: { body: MessageBody }) {
  const { t, locale } = useT();
  const menu = useMenu();
  const [cloudParts, setCloudParts] = useState<string[] | null>(null);
  const files = body.attachments.filter((a) => !a.inline);
  if (!body.attachments.length) return null;
  const id = body.message.id;
  const url = (a: MessageBody["attachments"][number]) => `/api/mail/messages/${id}/parts/${encodeURIComponent(a.part)}`;
  // In an installed iPhone/iPad app a file link opens iOS' preview without a way back: use Photon's viewer there.
  const save = (a: MessageBody["attachments"][number]) => (needsShareSheet() ? viewAttachment(id, a) : download({ url: url(a), name: a.name }));
  const items = (a: MessageBody["attachments"][number]): MenuItem[] => [
    { label: t("menu.openAttachment"), icon: <Eye />, onClick: () => viewAttachment(id, a) },
    { label: needsShareSheet() ? t("viewer.share") : t("menu.saveAttachment"), icon: <Download />, onClick: () => save(a) },
    { label: t("cloud.storeOne"), icon: <Cloud />, separator: true, onClick: () => setCloudParts([a.part]) },
    { label: t("paperless.sendOne"), icon: <FileStack />, onClick: () => paperlessFor(body, [a.part], false) },
    { label: t("common.copy"), icon: <Copy />, separator: true, onClick: () => void copyText(a.name, () => toast({ text: t("common.copied") })) },
  ];
  return (
    <div className="mt-4 space-y-2">
      <div className="flex flex-wrap gap-2">
        {body.attachments.map((a) => (
          <div key={a.part} className="flex max-w-full items-center rounded-2xl border border-line bg-surface-2 py-1 pr-1 pl-1" {...contextMenu(() => items(a))}>
            <button onClick={() => viewAttachment(id, a)} className="flex min-w-0 items-center gap-2.5 rounded-xl py-1 pr-1.5 pl-2 text-left hover:bg-surface">
              {a.type.startsWith("image/") ? <ImageIcon className="size-4 shrink-0 text-accent" /> : <FileText className="size-4 shrink-0 text-accent" />}
              <span className="min-w-0">
                <span className="block max-w-[200px] truncate text-[13.5px] font-semibold">{a.name}</span>
                <span className="block text-[12px] text-subtle">{formatBytes(a.size, locale)}</span>
              </span>
            </button>
            <button onClick={() => save(a)} title={needsShareSheet() ? t("viewer.share") : t("menu.saveAttachment")} className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-fg">
              <Download className="size-4" />
            </button>
            <button onClick={(e) => menu.openAt(e.currentTarget, items(a))} title={t("common.more")} className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-fg">
              <MoreHorizontal className="size-4" />
            </button>
          </div>
        ))}
      </div>
      {files.length > 1 && (
        <div className="flex flex-wrap gap-1">
          <button onClick={() => setCloudParts(files.map((a) => a.part))} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-semibold text-accent hover:bg-accent-soft">
            <Cloud className="size-3.5" /> {t("cloud.storeAll", { n: files.length })}
          </button>
          <button onClick={() => paperlessFor(body, files.map((a) => a.part), false)} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-semibold text-accent hover:bg-accent-soft">
            <FileStack className="size-3.5" /> {t("paperless.sendAll", { n: files.length })}
          </button>
        </div>
      )}
      {menu.node}
      {cloudParts && (
        <CloudPicker
          mode="folder"
          title={t("cloud.storeOne")}
          confirm={t("cloud.storeHereOne")}
          remember="store"
          onPick={async (sid, x) => {
            try {
              const r = await api<{ saved: string[] }>(`/mail/messages/${id}/cloud`, { body: { sourceId: sid, folder: x.path, pdf: false, attachments: true, parts: cloudParts } });
              toast({ text: t("cloud.stored", { n: r.saved.length }) });
            } catch (e) {
              toast({ text: errorMessage(t, e), tone: "danger" });
            }
          }}
          onClose={() => setCloudParts(null)}
        />
      )}
    </div>
  );
}

/** "As event" / "As task" for a mail (right click on the mail, the list row, the "…" menu). */
export function mailToItems(tr: T, m: MessageSummary, b?: MessageBody | null): MenuItem[] {
  const text = `${tr("mail.fromMail", { name: m.fromName || m.from })}\n${(b?.text || m.preview || "").slice(0, 1500)}`;
  const url = `${window.location.origin}${boxPath("inbox", m.id)}`;
  return [
    {
      label: tr("mail.asEvent"),
      icon: <CalendarPlus />,
      separator: true,
      onClick: () => {
        const d = new Date();
        d.setHours(d.getHours() + 1, 0, 0, 0);
        openDialog({ kind: "event", target: { mode: "new", start: d.getTime(), summary: m.subject, description: `${text}\n\n${url}` } });
      },
    },
    { label: tr("mail.asTask"), icon: <ListTodo />, onClick: () => openDialog({ kind: "task", target: { summary: m.subject, description: text, url } }) },
  ];
}

/** A translated mail as plain text, for the clipboard. */
function plainText(r: { subject: string; html: string | null; text: string }) {
  if (!r.html) return `${r.subject}\n\n${r.text}`;
  const doc = new DOMParser().parseFromString(r.html, "text/html");
  doc.querySelectorAll("br").forEach((e) => e.replaceWith("\n"));
  doc.querySelectorAll("p,div,tr,li,h1,h2,h3,h4,blockquote").forEach((e) => e.append("\n"));
  return `${r.subject}\n\n${(doc.body.textContent ?? "").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()}`;
}

/** Extra entries for a person's right-click menu (contacts hook in here). */
export let personExtras: (p: { name: string; address: string }) => MenuItem[] = () => [];
export function setPersonExtras(fn: typeof personExtras) {
  personExtras = fn;
}

function MessageCard({ summary, expanded, translate, onToggle, onReply }: { summary: MessageSummary; expanded: boolean; /** Asked for from the toolbar or a menu; every new number is a new request. */ translate: number; onToggle: () => void; onReply: (b: MessageBody, kind: "reply" | "all" | "forward") => void }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const [images, setImages] = useState(false);
  const [original, setOriginal] = useState(false);
  const [details, setDetails] = useState(false);
  const [store, setStore] = useState(false);
  const fileMenu = useMenu();
  /** Trust this sender (or "@domain"): the warning goes, for this and all later mails. */
  const trust = async (value: string) => {
    try {
      const r = await api<{ value: string }>("/mail/trusted", { body: { value } });
      await qc.invalidateQueries({ queryKey: ["mail", "message"] });
      void qc.invalidateQueries({ queryKey: ["mail", "trusted"] });
      toast({
        text: t("trust.done", { who: r.value.startsWith("@") ? r.value.slice(1) : r.value }),
        action: {
          label: t("mail.undo"),
          run: async () => {
            await api(`/mail/trusted?value=${encodeURIComponent(r.value)}`, { method: "DELETE" });
            void qc.invalidateQueries({ queryKey: ["mail", "message"] });
            void qc.invalidateQueries({ queryKey: ["mail", "trusted"] });
          },
        },
      });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const body = useMessageBody(summary.id, images);
  const dark = useIsDark();
  const accounts = useAccounts();
  const b = body.data;
  const m = b?.message ?? summary;
  const own = accounts.data?.some((a) => a.email === m.from || a.identities.some((i) => i.email === m.from));
  // Claude's translation: the target language while one is wanted, and whether the original is shown instead.
  const { ready: aiReady } = useAiReady();
  const [target, setTarget] = useState<Language | null>(null);
  const [untranslated, setUntranslated] = useState(false);
  const language = useMemo(() => (b ? detectLanguage(`${b.message.subject}\n${b.text}`) : null), [b]);
  const tr = useTranslation(expanded ? b : undefined, target);
  /** Without a choice: the usual language – or, for a mail already written in it, the other of German and English. */
  const startTranslation = (to?: Language) => {
    if (to) saveLanguage(to);
    const usual = savedLanguage(locale);
    setTarget(to ?? (usual !== language ? usual : usual === "de" ? "en" : "de"));
    setUntranslated(false);
  };
  const startRef = useRef(startTranslation);
  startRef.current = startTranslation;
  const loaded = !!b;
  useEffect(() => {
    if (translate && loaded) startRef.current();
  }, [translate, loaded]);
  const shown = untranslated ? null : tr.result;
  // Opening marks as read (the server too) – once. Marking it unread afterwards must stick.
  const autoRead = useRef(false);
  useEffect(() => {
    if (!expanded || summary.seen || autoRead.current) return;
    autoRead.current = true;
    void api("/mail/actions", { body: { ids: [summary.id], action: "seen" } }).then(() => invalidateMail(qc)).catch(() => undefined);
  }, [expanded, summary.id, summary.seen, qc]);
  useEffect(() => {
    // Expanded while already read (or read elsewhere): nothing left to do automatically.
    if (expanded && summary.seen) autoRead.current = true;
  }, [expanded, summary.seen]);

  if (!expanded) {
    return (
      <button onClick={onToggle} className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-left shadow-card hover:bg-surface-2">
        <SenderAvatar name={m.fromName} address={m.from} className="size-8 text-[12px]" />
        <span className="w-40 shrink-0 truncate text-[14px] font-semibold">{own ? t("mail.me") : m.fromName || m.from}</span>
        <span className="min-w-0 flex-1 truncate text-[13.5px] text-muted">{m.preview}</span>
        <span className="shrink-0 text-[12.5px] text-subtle">{dateText(new Date(m.date), locale, { day: "numeric", month: "short" })}</span>
      </button>
    );
  }
  const offer = aiReady && !own && !target && !!language && language !== savedLanguage(locale);
  const people = (l: { name: string; address: string }[]) => l.map((p) => displayName(p)).join(", ");
  const personMenu = (p: { name: string; address: string }): MenuItem[] => [
    { label: t("sender.info"), icon: <Info />, onClick: () => showSenderCard(window.innerWidth / 2 - 160, 120, p) },
    { label: `${t("menu.newMailTo")} ${p.name || p.address}`, icon: <PenSquare />, onClick: () => openCompose({ to: [{ name: p.name, address: p.address }] }) },
    { label: t("common.copyAddress"), icon: <Copy />, onClick: () => void copyText(p.address, () => toast({ text: t("common.copied") })) },
    ...personExtras(p),
  ];
  const cardMenu = (): MenuItem[] =>
    b
      ? [
          { label: t("mail.reply"), icon: <Reply />, onClick: () => onReply(b, "reply") },
          { label: t("mail.replyAll"), icon: <ReplyAll />, onClick: () => onReply(b, "all") },
          { label: t("mail.forward"), icon: <CornerUpRight />, onClick: () => onReply(b, "forward") },
          {
            label: m.seen ? t("mail.markUnread") : t("mail.markRead"),
            icon: m.seen ? <Mail /> : <MailOpen />,
            separator: true,
            onClick: async () => {
              await api("/mail/actions", { body: { ids: [m.id], action: m.seen ? "unseen" : "seen" } }).catch(() => undefined);
              void invalidateMail(qc);
            },
          },
          ...(aiReady
            ? [
                { label: t("ai.tr.translateTo"), icon: <Languages />, separator: true, items: languageItems(locale, startTranslation, tr.result ? target : null) },
                ...(tr.result
                  ? [{ label: t("ai.tr.copy"), icon: <Copy />, onClick: () => void copyText(plainText(tr.result!), () => toast({ text: t("common.copied") })) }]
                  : []),
              ]
            : []),
          { label: t("menu.copySubject"), icon: <Copy />, onClick: () => void copyText(m.subject, () => toast({ text: t("common.copied") })) },
          { label: t("mail.source"), icon: <Code2 />, onClick: () => window.open(`/api/mail/messages/${m.id}/source`, "_blank") },
          ...mailToItems(t, m, b),
        ]
      : [];
  return (
    <article className="rounded-3xl border border-line bg-surface p-4 shadow-card md:p-6" {...contextMenu(cardMenu)}>
      <header className="flex items-start gap-3">
        <button onClick={(e) => showSenderCard(e.clientX, e.clientY, { name: m.fromName, address: m.from })} title={t("sender.info")} className="shrink-0 rounded-full">
          <SenderAvatar name={m.fromName} address={m.from} className="size-10" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <button onClick={onToggle} {...contextMenu(() => personMenu({ name: m.fromName, address: m.from }))} className="min-w-0 truncate text-left text-[15.5px] font-bold">
              {m.vip && <Star className="mr-1 mb-0.5 inline size-3.5 fill-[#eab308] text-[#eab308]" />}
              {m.fromName || m.from}
            </button>
            <span className="ml-auto shrink-0 text-[12.5px] text-subtle">
              {dateText(new Date(m.date), locale, { dateStyle: "medium", timeStyle: "short" })}
            </span>
          </div>
          <button onClick={() => setDetails(!details)} className="flex max-w-full items-center gap-1 text-left text-[13px] text-muted">
            <span className="truncate">
              {t("mail.to")} {people(m.to) || "–"}
              {m.cc.length ? `, ${t("mail.field.cc")}: ${people(m.cc)}` : ""}
            </span>
            {details ? <ChevronUp className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
          </button>
          {details && (
            <div className="mt-2 space-y-0.5 rounded-xl bg-surface-2 p-3 text-[12.5px] text-muted">
              <div>
                <b>{t("mail.field.from")}:</b> {m.fromName} &lt;{m.from}&gt;
              </div>
              {m.replyTo && (
                <div>
                  <b>{t("mail.field.replyTo")}:</b> {m.replyTo}
                </div>
              )}
              <div>
                <b>{t("mail.field.to")}:</b> {m.to.map((p) => p.address).join(", ")}
              </div>
              {!!m.cc.length && (
                <div>
                  <b>{t("mail.field.cc")}:</b> {m.cc.map((p) => p.address).join(", ")}
                </div>
              )}
              {b?.mailer && (
                <div>
                  <b>{t("mail.mailer")}:</b> {b.mailer}
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {b?.invite && <InviteCard messageId={m.id} invite={b.invite} />}

      {b && b.warnings?.length > 0 && !own && (
        <div className="mt-3 rounded-2xl border border-danger/30 bg-danger-soft p-3 text-[13.5px]">
          <div className="flex items-center gap-2 font-bold text-danger">
            <ShieldAlert className="size-4" /> {t("phish.title")}
          </div>
          <ul className="mt-1.5 space-y-1 text-fg/90">
            {b.warnings.map((w, i) => (
              <li key={i}>
                {t(`phish.${w.kind}` as "phish.links")} <span className="break-all text-muted">({w.detail})</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[12.5px] text-muted">{t("phish.advice")}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button onClick={() => void trust(m.from)} className="press rounded-xl border border-line bg-surface px-3 py-1.5 text-[13px] font-semibold text-fg hover:bg-surface-2">
              {t("trust.sender")}
            </button>
            {b.senderDomain && (
              <button onClick={() => void trust(`@${b.senderDomain}`)} className="press rounded-xl border border-line bg-surface px-3 py-1.5 text-[13px] font-semibold text-fg hover:bg-surface-2">
                {t("trust.domain", { domain: b.senderDomain })}
              </button>
            )}
          </div>
        </div>
      )}

      {b && target && (
        <TranslateBar tr={tr} to={target} from={language} original={untranslated} onOriginal={setUntranslated} onLanguage={startTranslation} onClose={() => setTarget(null)} />
      )}

      {b && (b.trackers > 0 || b.blockedImages > 0 || offer) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
          {offer && (
            <button onClick={() => startTranslation()} className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 font-semibold text-accent">
              <Languages className="size-3.5" /> {t("ai.tr.offer", { from: languageName(language!, locale) })}
            </button>
          )}
          {b.trackers > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 font-semibold text-success">
              <ShieldOff className="size-3.5" /> {t("mail.trackersBlocked", { n: b.trackers })}
            </span>
          )}
          {b.blockedImages > 0 && (
            <button onClick={() => setImages(true)} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 font-semibold hover:text-fg">
              <ImageIcon className="size-3.5" /> {t("mail.loadImages")}
            </button>
          )}
        </div>
      )}

      <div className="mt-4">
        {shown && shown.subject !== m.subject && <p className="mb-3 text-[16px] font-bold">{shown.subject}</p>}
        {body.isLoading ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : body.isError ? (
          <p className="py-6 text-center text-[14px] text-danger">{errorMessage(t, body.error)}</p>
        ) : b?.html ? (
          <>
            <MailFrame html={shown?.html ?? b.html} styles={b.styles} darken={dark && !original} />
            {dark && (
              <button onClick={() => setOriginal(!original)} className="mt-2 text-[12.5px] font-semibold text-subtle hover:text-fg">
                {original ? t("mail.showDarkened") : t("mail.showOriginal")}
              </button>
            )}
          </>
        ) : (
          <TextBody text={shown?.text ?? b?.text ?? ""} />
        )}
      </div>

      {b && <Attachments body={b} />}
      {fileMenu.node}
      {store && (
        <CloudPicker
          mode="folder"
          title={t("cloud.store")}
          confirm={t("cloud.storeHere")}
          remember="store"
          onPick={async (sid, x) => {
            try {
              const r = await api<{ saved: string[] }>(`/mail/messages/${m.id}/cloud`, { body: { sourceId: sid, folder: x.path, pdf: true, attachments: true } });
              toast({ text: t("cloud.stored", { n: r.saved.length }) });
            } catch (e) {
              toast({ text: errorMessage(t, e), tone: "danger" });
            }
          }}
          onClose={() => setStore(false)}
        />
      )}

      {b && (
        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" icon={<Reply className="size-3.5" />} onClick={() => onReply(b, "reply")}>
            {t("mail.reply")}
          </Button>
          {m.to.length + m.cc.length > 1 && (
            <Button size="sm" icon={<ReplyAll className="size-3.5" />} onClick={() => onReply(b, "all")}>
              {t("mail.replyAll")}
            </Button>
          )}
          <Button size="sm" icon={<CornerUpRight className="size-3.5" />} onClick={() => onReply(b, "forward")}>
            {t("mail.forward")}
          </Button>
          <Button
            size="sm"
            icon={<Archive className="size-3.5" />}
            onClick={(e) => {
              const files = b.attachments.filter((a) => !a.inline);
              fileMenu.openAt(e.currentTarget, [
                { label: needsShareSheet() ? t("mail.pdfView") : t("mail.pdf"), icon: <FileDown />, onClick: () => (needsShareSheet() ? viewMailPdf(m.id, m.subject) : download({ url: `/api/mail/messages/${m.id}/pdf` })) },
                { label: t("cloud.store"), icon: <Cloud />, onClick: () => setStore(true) },
                { label: t("paperless.sendMail"), icon: <FileStack />, onClick: () => paperlessFor(b, files.map((a) => a.part), !files.length) },
              ]);
            }}
          >
            {t("mail.file")}
          </Button>
          {m.role === "drafts" && (
            <Button size="sm" variant="primary" onClick={() => openCompose(draftFrom(b))}>
              {t("mail.continueDraft")}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

function QuickReply({ last, onOpenFull }: { last: MessageSummary; onOpenFull: (text: string) => void }) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { ready: aiReady } = useAiReady();
  const [writing, setWriting] = useState<AbortController | null>(null);
  /** Claude turns what's typed (an instruction or rough notes) into the reply – or writes one from scratch. */
  const claude = async () => {
    if (writing) return writing.abort();
    const ac = new AbortController();
    setWriting(ac);
    const before = text;
    try {
      // The quick reply goes out with the mailbox's signature: Claude shouldn't repeat its greeting.
      let signature = "";
      if (body.data && accounts.data) {
        const box = document.createElement("div");
        box.innerHTML = replyFrom(body.data, accounts.data, false, t, navigator.language).html ?? "";
        signature = box.querySelector(".photon-signature")?.textContent ?? "";
      }
      await aiWrite({ op: "draft", messageId: last.id, instruction: before.trim() || undefined, signature }, (all) => setText(all), ac.signal);
    } catch (e) {
      setText(before);
      if ((e as Error).name !== "AbortError") toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setWriting(null);
    }
  };
  const body = useMessageBody(last.id);
  const accounts = useAccounts();
  const qc = useQueryClient();
  const send = async () => {
    if (!body.data || !accounts.data || !text.trim()) return;
    setBusy(true);
    const r = replyFrom(body.data, accounts.data, false, t, navigator.language);
    const html = `<div>${textToHtml(text.trim())}</div>${r.html ?? ""}`;
    try {
      const res = await api<{ id: number }>("/mail/send", {
        body: { mail: { accountId: r.accountId, from: r.from, to: r.to, cc: r.cc, subject: r.subject, html, replyToId: r.replyToId, kind: "reply" }, undoSeconds: 10 },
      });
      setText("");
      toast({
        text: t("mail.sending"),
        ms: 10000,
        action: { label: t("mail.undo"), run: async () => { await api(`/mail/outbox/${res.id}/undo`, { method: "POST" }).catch(() => undefined); setText(text); } },
      });
      window.setTimeout(() => void invalidateMail(qc), 13000);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-3xl border border-line bg-surface p-3 shadow-card">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void send();
          }
        }}
        rows={text.split("\n").length > 2 ? 6 : 2}
        readOnly={!!writing}
        placeholder={aiReady ? t("ai.quick.placeholder", { name: last.fromName || last.from }) : t("mail.quickReplyPlaceholder", { name: last.fromName || last.from })}
        className="w-full resize-none bg-transparent px-1.5 py-1 text-[15px] outline-none placeholder:text-subtle"
      />
      <div className="flex items-center justify-end gap-2">
        {aiReady && (
          <button
            onClick={() => void claude()}
            title={text.trim() ? t("ai.quick.fromNotes") : t("ai.quick.write")}
            className="mr-auto inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[13px] font-semibold text-accent hover:bg-accent-soft"
          >
            {writing ? <Square className="size-3.5 fill-current" /> : <Sparkles className="size-4" />}
            <span className="whitespace-nowrap max-sm:hidden">{writing ? t("ai.stop") : text.trim() ? t("ai.quick.fromNotes") : t("ai.quick.write")}</span>
            <span className="sm:hidden">{writing ? t("ai.stop") : "Claude"}</span>
          </button>
        )}
        <Button size="sm" variant="ghost" onClick={() => onOpenFull(text)}>
          {t("mail.openFull")}
        </Button>
        <Button size="sm" variant="primary" loading={busy} disabled={!text.trim()} icon={<CornerUpLeft className="size-3.5" />} onClick={() => void send()}>
          {t("mail.send")}
        </Button>
      </div>
    </div>
  );
}

export function Reader({
  id, onBack, onDone, onPrev, onNext, position,
}: {
  id: number;
  onBack?: () => void;
  onDone: () => void;
  /** Previous / next mail of the list; undefined at the ends. */
  onPrev?: () => void;
  onNext?: () => void;
  position?: { index: number; total: number };
}) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const thread = useThread(id);
  const accounts = useAccounts();
  const overview = useOverview();
  const act = useActionWithUndo();
  const menu = useMenu();
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [cloudFor, setCloudFor] = useState<number | null>(null);
  // Always oldest first; the setting only turns the display around.
  const list = thread.data?.messages ?? [];
  const [newestFirst, setNewestFirst] = usePref<boolean>("mail.newestFirst", false);
  const last = list[list.length - 1];
  const clicked = list.find((m) => m.id === id) ?? last;
  const scroller = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const { ready: aiReady, settings: ai } = useAiReady();
  // Claude's summary: null = decided by the setting, true/false = the user's choice for this mail.
  const [summary, setSummary] = useState<boolean | null>(null);
  useEffect(() => setSummary((location.state as { summarize?: boolean } | null)?.summarize ? true : null), [id, location.state]);
  // Translate the opened mail: every click counts up, a new mail starts at none.
  const [translate, setTranslate] = useState(0);
  useEffect(() => setTranslate((location.state as { translate?: boolean } | null)?.translate ? 1 : 0), [id, location.state]);
  const askTranslation = () => {
    if (!aiReady) return void navigate("/settings/claude");
    setOpen((o) => new Set(o).add(clicked!.id));
    setTranslate((n) => n + 1);
  };
  const focusBody = useMessageBody(id);

  // Open the newest mail and every unread one.
  useEffect(() => {
    if (!list.length) return;
    setOpen(new Set([list[list.length - 1].id, id, ...list.filter((m) => !m.seen).map((m) => m.id)]));
    scroller.current?.scrollTo({ top: 0 });
  }, [thread.data?.thread, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const ids = useMemo(() => list.filter((m) => !["sent", "drafts"].includes(m.role) || list.length === 1).map((m) => m.id), [list]);
  const allIds = ids.length ? ids : list.map((m) => m.id);

  const reply = (b: MessageBody, kind: "reply" | "all" | "forward") => {
    if (!accounts.data) return;
    openCompose(kind === "forward" ? forwardFrom(b, accounts.data, t, locale) : replyFrom(b, accounts.data, kind === "all", t, locale));
  };

  /** Reply to the newest mail of the conversation that isn't my own. */
  const replyTarget = list.filter((m) => m.role !== "sent" && m.role !== "drafts").at(-1) ?? last;
  const answer = async (kind: "reply" | "all" | "forward") => {
    if (!replyTarget || !accounts.data) return;
    const b = await api<MessageBody>(`/mail/messages/${replyTarget.id}`).catch(() => null);
    if (b) reply(b, kind);
  };
  /** Reply written by Claude, following one of its reply ideas. */
  const draftReply = async (instruction: string) => {
    if (!replyTarget || !accounts.data) return;
    const b = await api<MessageBody>(`/mail/messages/${replyTarget.id}`).catch(() => null);
    if (b) openCompose({ ...replyFrom(b, accounts.data, false, t, locale), ai: { instruction } });
  };
  const answerRef = useRef(answer);
  answerRef.current = answer;
  useEffect(() => {
    const on = (e: Event) => void answerRef.current((e as CustomEvent<"reply" | "all" | "forward">).detail);
    window.addEventListener("photon:reply", on);
    return () => window.removeEventListener("photon:reply", on);
  }, []);

  const done = (fn: () => Promise<void>) => async () => {
    onDone();
    await fn();
  };

  if (thread.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!clicked) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-muted">
        <Mail className="size-10 opacity-40" />
        <p>{thread.isError ? errorMessage(t, thread.error) : t("mail.notFound")}</p>
        {onBack && <Button onClick={onBack}>{t("common.back")}</Button>}
      </div>
    );
  }

  const account = accounts.data?.find((a) => a.id === clicked.accountId);
  const folders = mergeRoles(overview.data?.folders ?? []).filter((f) => f.accountId === clicked.accountId && f.selectable && !["all", "flagged", "important"].includes(f.role) && f.id !== clicked.folderId && (!f.role || f.role !== clicked.role));
  const anyUnread = list.some((m) => !m.seen);
  const flagged = list.some((m) => m.flagged);
  const inTrash = clicked.role === "trash";
  const inJunk = clicked.role === "junk";
  const muted = !!thread.data?.muted;
  const ownMail = clicked.role === "sent" || clicked.role === "drafts";
  const auto = ai?.config.autoSummary ?? "off";
  const longMail = list.length > 1 || (focusBody.data?.text.length ?? 0) > 1200;
  const showSummary = aiReady && (summary ?? (!ownMail && (auto === "always" || (auto === "long" && longMail))));

  const snooze = async (until: number) => {
    onDone();
    await api("/mail/snooze", { body: { id: clicked.id, until } });
    void invalidateMail(qc);
    toast({
      text: t("mail.done.snoozed", { when: dateText(new Date(until), locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }) }),
      action: { label: t("mail.undo"), run: async () => { await api(`/mail/snooze/${clicked.id}`, { method: "DELETE" }); void invalidateMail(qc); } },
    });
  };
  const at = (days: number, hour: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const nextWeekday = (wd: number, hour: number) => {
    const d = new Date();
    d.setDate(d.getDate() + (((wd - d.getDay() + 7) % 7) || 7));
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const snoozeItems: MenuItem[] = [
    ...(new Date().getHours() < 17 ? [{ label: t("mail.snooze.evening"), onClick: () => void snooze(at(0, 18)) }] : []),
    { label: t("mail.snooze.tomorrow"), onClick: () => void snooze(at(1, 8)) },
    { label: t("mail.snooze.weekend"), onClick: () => void snooze(nextWeekday(6, 9)) },
    { label: t("mail.snooze.nextWeek"), onClick: () => void snooze(nextWeekday(1, 8)) },
    { label: t("mail.snooze.inMonth"), onClick: () => void snooze(at(30, 8)) },
  ];

  const orderItem: MenuItem = {
    label: t(newestFirst ? "mail.order.oldest" : "mail.order.newest"),
    icon: <ArrowUpDown />,
    onClick: () => {
      setNewestFirst(!newestFirst);
      scroller.current?.scrollTo({ top: 0 });
    },
  };
  const more: MenuItem[] = [
    clicked.snoozedUntil
      ? { label: t("mail.unsnooze"), icon: <AlarmClockOff />, onClick: async () => { await api(`/mail/snooze/${clicked.id}`, { method: "DELETE" }); void invalidateMail(qc); toast({ text: t("mail.done.unsnoozed") }); } }
      : { label: t("mail.snooze"), icon: <Clock />, items: snoozeItems },
    { label: flagged ? t("mail.unflag") : t("mail.flag"), icon: <Star />, onClick: () => void act(allIds, flagged ? "unflag" : "flag", flagged ? t("mail.done.unflagged") : t("mail.done.flagged")) },
    {
      label: t("mail.moveTo"),
      icon: <FolderInput />,
      items: folders.map((f) => ({ label: folderName(f, t), onClick: done(() => act(allIds, "move", t("mail.done.moved"), f.id)) })),
      disabled: !folders.length,
    },
    inJunk
      ? { label: t("mail.notSpam"), icon: <ShieldAlert />, onClick: done(() => act(allIds, "notSpam", t("mail.done.notSpam"))) }
      : { label: t("mail.spam"), icon: <ShieldAlert />, onClick: done(() => act(allIds, "spam", t("mail.done.spam"))) },
    { label: muted ? t("mail.unmute") : t("mail.mute"), icon: muted ? <Bell /> : <BellOff />, onClick: () => void act(allIds, muted ? "unmute" : "mute", muted ? t("mail.done.unmuted") : t("mail.done.muted")) },
    {
      label: clicked.vip ? t("mail.vipRemove") : t("mail.vipAdd"),
      icon: <Star />,
      separator: true,
      onClick: async () => {
        await api("/mail/contacts", { method: "PATCH", body: { address: clicked.from, name: clicked.fromName, vip: !clicked.vip } });
        void invalidateMail(qc);
        toast({ text: clicked.vip ? t("mail.done.vipRemoved") : t("mail.done.vipAdded") });
      },
    },
    {
      label: t("mail.block"),
      icon: <UserX />,
      danger: true,
      onClick: async () => {
        if (!window.confirm(t("mail.blockConfirm", { who: clicked.from }))) return;
        onDone();
        await api("/mail/contacts", { method: "PATCH", body: { address: clicked.from, name: clicked.fromName, blocked: true } });
        toast({ text: t("mail.done.blocked") });
        void invalidateMail(qc);
      },
    },
    ...(clicked.list
      ? [
          {
            label: t("mail.unsubscribe"),
            icon: <MailX />,
            onClick: async () => {
              try {
                const r = await api<{ ok: boolean; url?: string }>(`/mail/messages/${clicked.id}/unsubscribe`, { method: "POST" });
                if (r.url) openExternal(r.url);
                toast({ text: r.ok ? t("mail.done.unsubscribed") : t("mail.unsubscribeOpened") });
              } catch (e) {
                toast({ text: errorMessage(t, e), tone: "danger" });
              }
            },
          } as MenuItem,
        ]
      : []),
    ...(list.length > 1 ? [{ ...orderItem, separator: true }] : []),
    { label: t("ai.tr.translate"), icon: <Languages />, separator: true, onClick: askTranslation },
    { label: t("ai.askAbout"), icon: <MessageCircle />, onClick: () => navigate("/claude", { state: { messageId: clicked.id } }) },
    { label: t("mail.print"), icon: <Printer />, separator: true, onClick: () => window.print() },
    {
      label: t("mail.pdf"),
      icon: <FileDown />,
      onClick: () => (needsShareSheet() ? viewMailPdf(clicked.id, clicked.subject) : download({ url: `/api/mail/messages/${clicked.id}/pdf` })),
    },
    { label: t("cloud.store"), icon: <Cloud />, onClick: () => setCloudFor(clicked.id) },
    {
      label: t("paperless.sendMail"),
      icon: <FileStack />,
      onClick: async () => {
        try {
          const b = await api<MessageBody>(`/mail/messages/${clicked.id}`);
          const files = b.attachments.filter((a) => !a.inline);
          // Attachments are usually the document; without any, the mail itself as PDF.
          paperlessFor(b, files.map((a) => a.part), !files.length);
        } catch (e) {
          toast({ text: errorMessage(t, e), tone: "danger" });
        }
      },
    },
    { label: t("mail.source"), icon: <Code2 />, onClick: () => window.open(`/api/mail/messages/${clicked.id}/source`, "_blank") },
  ];

  const quickReply = last && last.role !== "drafts" && accounts.data && (
    <QuickReply
      key="quick-reply"
      last={list.filter((m) => m.role !== "sent").at(-1) ?? last}
      onOpenFull={async (text) => {
        const target = list.filter((m) => m.role !== "sent").at(-1) ?? last;
        const b = await api<MessageBody>(`/mail/messages/${target.id}`);
        const r = replyFrom(b, accounts.data!, false, t, locale);
        openCompose({ ...r, html: `<div>${textToHtml(text)}</div>${r.html ?? signatureHtml(account)}` });
      }}
    />
  );

  const toolbarBtn = (icon: React.ReactNode, label: string, onClick: (e: React.MouseEvent<HTMLButtonElement>) => void, cls?: string, showLabel = true) => (
    <button onClick={onClick} title={label} className={cn("inline-flex items-center gap-1.5 rounded-xl px-2 py-2 text-[13.5px] font-semibold text-muted hover:bg-surface-2 hover:text-fg md:px-2.5", cls)}>
      {icon}
      {showLabel && <span className="hidden whitespace-nowrap @[720px]:inline">{label}</span>}
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="@container flex shrink-0 items-center gap-0.5 overflow-hidden border-b border-line px-2 py-1.5 md:px-3">
        {onBack && (
          <button onClick={onBack} className="-ml-1 flex items-center rounded-xl py-2 pr-2 text-[15px] font-semibold text-accent">
            <ChevronLeft className="size-5" />
            {t("common.back")}
          </button>
        )}
        {/* On the phone the answer buttons sit under the mail and in the quick reply: the bar keeps room for the arrows. */}
        {toolbarBtn(<Reply className="size-[18px]" />, t("mail.reply"), () => void answer("reply"), onBack ? "max-[440px]:hidden" : undefined)}
        {toolbarBtn(<ReplyAll className="size-[18px]" />, t("mail.replyAll"), () => void answer("all"), onBack ? "max-[520px]:hidden" : undefined)}
        {toolbarBtn(<CornerUpRight className="size-[18px]" />, t("mail.forward"), () => void answer("forward"), onBack ? "max-[520px]:hidden" : undefined)}
        <div className="flex-1" />
        {toolbarBtn(
          <Sparkles className="size-[18px]" />,
          t("ai.summarize"),
          () => (aiReady ? setSummary(!showSummary) : navigate("/settings/claude")),
          showSummary ? "text-accent" : "text-accent/80 hover:text-accent",
          false,
        )}
        {toolbarBtn(<Languages className="size-[18px]" />, t("ai.tr.translate"), askTranslation, cn("text-accent/80 hover:text-accent", onBack && "max-[520px]:hidden"), false)}
        {inTrash
          ? toolbarBtn(<Undo2 className="size-[18px]" />, t("mail.restore"), done(() => act(allIds, "inbox", t("mail.done.restored"))))
          : toolbarBtn(<Archive className="size-[18px]" />, t("mail.archive"), done(() => act(allIds, "archive", t("mail.done.archived"))))}
        {toolbarBtn(<Trash2 className="size-[18px]" />, inTrash ? t("mail.deleteForever") : t("mail.delete"), done(async () => {
          if (inTrash && !window.confirm(t("mail.deleteForeverConfirm"))) return;
          await act(allIds, inTrash ? "purge" : "delete", inTrash ? t("mail.done.deletedForever") : t("mail.done.deleted"));
        }), "hover:text-danger")}
        {toolbarBtn(anyUnread ? <MailOpen className="size-[18px]" /> : <Mail className="size-[18px]" />, anyUnread ? t("mail.markRead") : t("mail.markUnread"), () =>
          void act(list.map((m) => m.id), anyUnread ? "seen" : "unseen", anyUnread ? t("mail.done.read") : t("mail.done.unread")),
        undefined, false)}
        {toolbarBtn(<MoreHorizontal className="size-[18px]" />, t("common.more"), (e) => menu.openAt(e.currentTarget, more), undefined, false)}
        {(onPrev || onNext) && (
          <div className="ml-0.5 flex items-center border-l border-line pl-0.5">
            {position && <span className="hidden px-1 text-[12px] text-subtle tabular-nums @[720px]:inline">{t("mail.position", { n: position.index + 1, total: position.total })}</span>}
            <button onClick={onPrev} disabled={!onPrev} title={`${t("mail.prev")} (k)`} className="rounded-xl p-1.5 text-muted md:p-2 hover:bg-surface-2 hover:text-fg disabled:opacity-30">
              <ChevronUp className="size-[18px]" />
            </button>
            <button onClick={onNext} disabled={!onNext} title={`${t("mail.next")} (j)`} className="rounded-xl p-1.5 text-muted md:p-2 hover:bg-surface-2 hover:text-fg disabled:opacity-30">
              <ChevronDown className="size-[18px]" />
            </button>
          </div>
        )}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-6 md:py-6">
        <div className="mx-auto max-w-[860px] space-y-3">
          <div className="mb-4 px-1">
            <h1 className="font-display text-[22px] leading-tight font-extrabold tracking-tight md:text-[26px]">{clicked.subject || t("mail.noSubject")}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-subtle">
              {account && (
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <span className="size-2 rounded-full" style={{ background: account.color }} />
                  {accountName(account, accounts.data)}
                </span>
              )}
              {list.length > 1 && (
                <span {...contextMenu(() => [orderItem])}>
                  · {t("mail.inThread", { n: list.length })}
                </span>
              )}
              {muted && (
                <span className="inline-flex items-center gap-1">
                  · <BellOff className="size-3" /> {t("mail.muted")}
                </span>
              )}
            </div>
          </div>
          {showSummary && (
            <SummaryCard key={clicked.id} id={clicked.id} onReply={(instruction) => void draftReply(instruction)} onClose={() => setSummary(false)} showReplies={ai?.config.replyIdeas !== false} />
          )}
          {(newestFirst ? [...list].reverse() : list).flatMap((m) => {
            const card = (
              <MessageCard
                key={m.id}
                summary={m}
                expanded={open.has(m.id)}
                translate={m.id === clicked.id ? translate : 0}
                onToggle={() => setOpen((o) => {
                  const n = new Set(o);
                  if (n.has(m.id)) n.delete(m.id);
                  else n.add(m.id);
                  return n;
                })}
                onReply={reply}
              />
            );
            // The quick reply sits right under the newest mail, whichever end that is.
            return m === last && quickReply ? [card, quickReply] : [card];
          })}
        </div>
      </div>
      {menu.node}
      {cloudFor && (
        <CloudPicker
          mode="folder"
          title={t("cloud.store")}
          confirm={t("cloud.storeHere")}
          remember="store"
          onPick={async (sid, x) => {
            try {
              const r = await api<{ saved: string[] }>(`/mail/messages/${cloudFor}/cloud`, { body: { sourceId: sid, folder: x.path, pdf: true, attachments: true } });
              toast({ text: t("cloud.stored", { n: r.saved.length }) });
            } catch (e) {
              toast({ text: errorMessage(t, e), tone: "danger" });
            }
          }}
          onClose={() => setCloudFor(null)}
        />
      )}
    </div>
  );
}
