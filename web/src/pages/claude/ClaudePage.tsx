import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Archive, ArrowUp, CalendarDays, Check, FolderInput, Mail, MailOpen, PenSquare, Plus, Search, Settings, ShieldAlert, Sparkles, Square, Star, Trash2, Undo2, X, FileText, FileStack,
} from "lucide-react";
import { api } from "@/lib/api";
import { aiStream, textToParagraphs, useAiReady, type StreamEvent } from "@/lib/ai";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { invalidateMail, listDate, undo as undoAction, useAccounts, type MessageBody } from "@/lib/mail";
import { openCompose, replyFrom, signatureHtml } from "@/lib/compose";
import { contextMenu, copyText } from "@/components/Menu";
import { toast } from "@/components/Toast";
import { Button, Spinner, cn } from "@/components/ui";
import { SenderAvatar } from "@/components/mail/MessageList";
import { PaperlessProposal, type PaperlessItem, type PaperlessPart } from "@/components/ai/PaperlessProposal";

interface MailRef {
  id: number;
  subject: string;
  fromName: string;
  from: string;
  date: number;
  seen: boolean;
  folder: string;
  preview: string;
}
type Part =
  | { kind: "text"; text: string }
  | { kind: "mails"; title: string; mails: MailRef[] }
  | { kind: "proposal"; title: string; actions: { action: string; ids: number[]; folderId?: number }[]; mails: MailRef[]; state: "open" | "applied" | "dismissed"; undo?: string[] }
  | PaperlessPart
  | { kind: "draft"; to: string[]; cc: string[]; subject: string; body: string; replyToId: number | null };
type Item = { role: "user"; text: string } | { role: "assistant"; parts: Part[]; status?: { status: string; detail?: string } | null; error?: unknown; streaming?: boolean };

/** The conversation survives switching pages (not a reload). */
let saved: { items: Item[]; messageId: number | null } = { items: [], messageId: null };

const ACTION_KEY: Record<string, MessageKey> = {
  archive: "ai.triage.archive",
  delete: "ai.triage.delete",
  seen: "ai.triage.seen",
  unseen: "ai.act.unseen",
  flag: "ai.triage.flag",
  unflag: "ai.act.unflag",
  move: "ai.triage.move",
  spam: "ai.triage.spam",
};
const ACTION_ICON: Record<string, ReactNode> = {
  archive: <Archive />,
  delete: <Trash2 />,
  seen: <MailOpen />,
  unseen: <Mail />,
  flag: <Star />,
  unflag: <Star />,
  move: <FolderInput />,
  spam: <ShieldAlert />,
};

/** Light formatting for Claude's text: paragraphs, "- " lists, **bold**. */
function Rich({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") && p.endsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : p));
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <div className="space-y-2.5 text-[15px] leading-relaxed">
      {blocks.map((b, i) => {
        const lines = b.split("\n");
        if (lines.every((l) => /^\s*([-•*]|\d+\.)\s+/.test(l)))
          return (
            <ul key={i} className="space-y-1">
              {lines.map((l, j) => (
                <li key={j} className="flex gap-2">
                  <span className="mt-[9px] size-1.5 shrink-0 rounded-full bg-accent" />
                  <span>{inline(l.replace(/^\s*([-•*]|\d+\.)\s+/, ""))}</span>
                </li>
              ))}
            </ul>
          );
        return (
          <p key={i} className="whitespace-pre-wrap">
            {inline(b.replace(/^#+\s*/gm, ""))}
          </p>
        );
      })}
    </div>
  );
}

function MailList({ mails, max = 8 }: { mails: MailRef[]; max?: number }) {
  const { locale } = useT();
  const [all, setAll] = useState(false);
  const shown = all ? mails : mails.slice(0, max);
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      {shown.map((m, i) => (
        <Link
          key={m.id}
          to={`/m/inbox/${m.id}`}
          className={cn("flex items-center gap-3 px-3 py-2.5 hover:bg-surface-2", i > 0 && "border-t border-line")}
          {...contextMenu(() => [{ label: m.from, onClick: () => void copyText(m.from, () => undefined) }])}
        >
          <SenderAvatar name={m.fromName} address={m.from} className="size-8 text-[12px]" />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className={cn("min-w-0 flex-1 truncate text-[14px]", m.seen ? "font-semibold" : "font-bold")}>{m.fromName || m.from}</span>
              <span className="shrink-0 text-[12px] text-subtle">{listDate(m.date, locale)}</span>
            </div>
            <div className="truncate text-[13.5px] text-muted">{m.subject}</div>
          </div>
        </Link>
      ))}
      {mails.length > max && !all && (
        <button onClick={() => setAll(true)} className="w-full border-t border-line py-2 text-[13px] font-semibold text-accent">
          +{mails.length - max}
        </button>
      )}
    </div>
  );
}

function ProposalCard({ p, onChange }: { p: Extract<Part, { kind: "proposal" }>; onChange: (p: Part) => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const count = new Set(p.actions.flatMap((a) => a.ids)).size;
  const apply = async () => {
    setBusy(true);
    const tokens: string[] = [];
    try {
      for (const a of p.actions) {
        const r = await api<{ undo: string | null }>("/mail/actions", { body: { ids: a.ids, action: a.action, target: a.folderId } });
        if (r.undo) tokens.push(r.undo);
      }
      onChange({ ...p, state: "applied", undo: tokens });
      toast({ text: t("ai.triage.done", { n: count }) });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
      void invalidateMail(qc);
    }
  };
  const revert = async () => {
    for (const tk of [...(p.undo ?? [])].reverse()) await undoAction(tk).catch(() => undefined);
    onChange({ ...p, state: "open", undo: [] });
    void invalidateMail(qc);
  };
  return (
    <div className={cn("rounded-3xl border bg-surface p-3.5 shadow-card", p.state === "applied" ? "border-success/40" : "border-accent/30")}>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-[14.5px] font-bold">{p.title || t("ai.proposal")}</span>
      </div>
      <div className="mb-2.5 flex flex-wrap gap-1.5">
        {p.actions.map((a, i) => (
          <span key={i} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-[12.5px] font-semibold [&_svg]:size-3.5">
            {ACTION_ICON[a.action]} {t(ACTION_KEY[a.action] ?? "ai.proposal")} · {a.ids.length}
          </span>
        ))}
      </div>
      <MailList mails={p.mails} max={5} />
      <div className="mt-3 flex items-center justify-end gap-2">
        {p.state === "open" && (
          <>
            <Button size="sm" variant="ghost" onClick={() => onChange({ ...p, state: "dismissed" })}>
              {t("ai.dismiss")}
            </Button>
            <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy} onClick={() => void apply()}>
              {t("ai.triage.apply", { n: count })}
            </Button>
          </>
        )}
        {p.state === "applied" && (
          <>
            <span className="mr-auto inline-flex items-center gap-1 text-[13px] font-semibold text-success">
              <Check className="size-4" /> {t("ai.applied")}
            </span>
            {!!p.undo?.length && (
              <Button size="sm" icon={<Undo2 className="size-3.5" />} onClick={() => void revert()}>
                {t("mail.undo")}
              </Button>
            )}
          </>
        )}
        {p.state === "dismissed" && <span className="text-[13px] text-subtle">{t("ai.dismissed")}</span>}
      </div>
    </div>
  );
}

function DraftCard({ d }: { d: Extract<Part, { kind: "draft" }> }) {
  const { t, locale } = useT();
  const accounts = useAccounts();
  const parse = (s: string) => {
    const m = /^(.*)<([^>]+)>$/.exec(s.trim());
    return { name: m ? m[1].trim().replace(/^"|"$/g, "") : "", address: (m ? m[2] : s).trim() };
  };
  const open = async () => {
    const html = textToParagraphs(d.body);
    if (d.replyToId && accounts.data) {
      const b = await api<MessageBody>(`/mail/messages/${d.replyToId}`).catch(() => null);
      if (b) {
        const r = replyFrom(b, accounts.data, false, t, locale);
        return openCompose({ ...r, ...(d.to.length ? { to: d.to.map(parse) } : {}), html: `${html}${r.html ?? ""}` });
      }
    }
    const a = accounts.data?.find((x) => x.enabled && x.provider !== "disposable");
    openCompose({ to: d.to.map(parse), cc: d.cc.map(parse), subject: d.subject, html: `${html}${signatureHtml(a)}`, accountId: a?.id });
  };
  return (
    <div className="rounded-3xl border border-line bg-surface p-3.5 shadow-card">
      <div className="space-y-0.5 text-[13px] text-muted">
        {d.to.length > 0 && (
          <div>
            <b className="text-fg">{t("mail.field.to")}:</b> {d.to.join(", ")}
          </div>
        )}
        <div>
          <b className="text-fg">{t("mail.field.subject")}:</b> {d.subject}
        </div>
      </div>
      <div className="mt-2 line-clamp-[10] rounded-2xl bg-surface-2 p-3 text-[14px] whitespace-pre-wrap">{d.body}</div>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => void copyText(d.body, () => toast({ text: t("common.copied") }))}>
          {t("common.copy")}
        </Button>
        <Button size="sm" variant="primary" icon={<PenSquare className="size-3.5" />} onClick={() => void open()}>
          {t("ai.openDraft")}
        </Button>
      </div>
    </div>
  );
}

function Status({ s }: { s: { status: string; detail?: string } }) {
  const { t } = useT();
  const icon = s.status === "search" ? <Search /> : s.status === "calendar" ? <CalendarDays /> : s.status === "pdfs" ? <FileStack /> : <FileText />;
  const label =
    s.status === "search" ? t("ai.status.search") : s.status === "calendar" ? t("ai.status.calendar") : s.status === "pdfs" ? t("ai.status.pdfs", { days: s.detail ?? "30" }) : t("ai.status.read");
  return (
    <div className="flex items-center gap-2 text-[13px] text-subtle [&_svg]:size-3.5">
      {icon}
      <span>
        {label}
        {s.detail ? ` „${s.detail}“` : ""} …
      </span>
    </div>
  );
}

/** What Claude remembers of its own turn: text plus a note of what the app showed. */
function historyOf(items: Item[]) {
  return items.map((i) => {
    if (i.role === "user") return { role: "user" as const, content: i.text };
    const notes = i.parts.map((p) =>
      p.kind === "text"
        ? p.text
        : p.kind === "mails"
          ? `[showed mails ${p.mails.map((m) => m.id).join(", ")}]`
          : p.kind === "proposal"
            ? `[proposal "${p.title}" (${p.actions.map((a) => `${a.action} ${a.ids.join(",")}`).join("; ")}): ${p.state === "applied" ? "the user applied it" : p.state === "dismissed" ? "the user dismissed it" : "not confirmed yet"}]`
            : p.kind === "paperless"
              ? `[Paperless proposal "${p.title}" with ${p.items.length} PDFs (${p.items.map((x) => `mail ${x.mailId} part ${x.part}`).join(", ")}): ${p.state === "applied" ? `the user sent ${p.items.length - (p.off?.length ?? 0)} of them` : p.state === "dismissed" ? "the user dismissed it" : "not confirmed yet"}]`
              : `[draft "${p.subject}" prepared]`,
    );
    return { role: "assistant" as const, content: notes.join("\n").trim() || "…" };
  });
}

export function ClaudePage() {
  const { t } = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const { ready, settings } = useAiReady();
  const [items, setItems] = useState<Item[]>(saved.items);
  const [messageId, setMessageId] = useState<number | null>(() => (location.state as { messageId?: number } | null)?.messageId ?? saved.messageId);
  const [context, setContext] = useState<{ subject: string; from: string } | null>(null);
  const [text, setText] = useState("");
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = items.at(-1)?.role === "assistant" && !!(items.at(-1) as { streaming?: boolean }).streaming;

  useEffect(() => {
    saved = { items: items.map((i) => (i.role === "assistant" ? { ...i, streaming: false, status: null } : i)), messageId };
  }, [items, messageId]);
  // Opened from a mail ("Ask Claude"): start fresh with that mail as context.
  useEffect(() => {
    const mid = (location.state as { messageId?: number } | null)?.messageId;
    if (mid && mid !== saved.messageId) {
      setItems([]);
      setMessageId(mid);
    }
    if (mid) navigate(location.pathname, { replace: true, state: null });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!messageId) return setContext(null);
    void api<MessageBody>(`/mail/messages/${messageId}`)
      .then((b) => setContext({ subject: b.message.subject, from: b.message.fromName || b.message.from }))
      .catch(() => setMessageId(null));
  }, [messageId]);
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [items]);
  useEffect(() => () => abort.current?.abort(), []);

  const patchLast = (fn: (a: Extract<Item, { role: "assistant" }>) => Extract<Item, { role: "assistant" }>) =>
    setItems((xs) => {
      const last = xs.at(-1);
      if (!last || last.role !== "assistant") return xs;
      return [...xs.slice(0, -1), fn(last)];
    });

  const send = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    const next: Item[] = [...items, { role: "user", text: question }];
    setItems([...next, { role: "assistant", parts: [], streaming: true }]);
    setText("");
    const ac = new AbortController();
    abort.current = ac;
    const onEvent = (e: StreamEvent) => {
      if (e.type === "text") {
        patchLast((a) => {
          const parts = [...a.parts];
          const last = parts.at(-1);
          if (last?.kind === "text") parts[parts.length - 1] = { ...last, text: last.text + String(e.text ?? "") };
          else parts.push({ kind: "text", text: String(e.text ?? "") });
          return { ...a, parts, status: null };
        });
      } else if (e.type === "status") patchLast((a) => ({ ...a, status: { status: String(e.status), detail: e.detail ? String(e.detail) : undefined } }));
      else if (e.type === "mails") patchLast((a) => ({ ...a, status: null, parts: [...a.parts, { kind: "mails", title: String(e.title ?? ""), mails: e.mails as MailRef[] }] }));
      else if (e.type === "proposal")
        patchLast((a) => ({ ...a, status: null, parts: [...a.parts, { kind: "proposal", title: String(e.title ?? ""), actions: e.actions as never, mails: e.mails as MailRef[], state: "open" }] }));
      else if (e.type === "paperless")
        patchLast((a) => ({ ...a, status: null, parts: [...a.parts, { kind: "paperless", title: String(e.title ?? ""), items: e.items as PaperlessItem[], state: "open" }] }));
      else if (e.type === "draft")
        patchLast((a) => ({
          ...a,
          status: null,
          parts: [...a.parts, { kind: "draft", to: (e.to as string[]) ?? [], cc: (e.cc as string[]) ?? [], subject: String(e.subject ?? ""), body: String(e.body ?? ""), replyToId: (e.replyToId as number | null) ?? null }],
        }));
    };
    try {
      await aiStream("/ai/chat", { messages: historyOf(next), messageId }, onEvent, ac.signal);
    } catch (e) {
      if ((e as Error).name !== "AbortError") patchLast((a) => ({ ...a, error: e }));
    } finally {
      patchLast((a) => ({ ...a, streaming: false, status: null }));
      abort.current = null;
    }
  };

  const suggestions: string[] = context
    ? [t("ai.chat.s.summarize"), t("ai.chat.s.reply"), t("ai.chat.s.related")]
    : [t("ai.chat.s.today"), t("ai.chat.s.waiting"), t("ai.chat.s.newsletters"), t("ai.chat.s.week"), t("ai.chat.s.invoice")];

  return (
    <div className="mail-root flex flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3 md:px-6">
        <span className="inline-flex size-9 items-center justify-center rounded-xl bg-accent-gradient text-white shadow-[0_8px_24px_-10px_var(--accent)]">
          <Sparkles className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[20px] leading-tight font-extrabold tracking-tight">Claude</h1>
          <div className="truncate text-[12.5px] text-subtle">{ready ? settings?.config.smart : t("ai.notSetUp")}</div>
        </div>
        {items.length > 0 && (
          <Button
            size="sm"
            icon={<Plus className="size-3.5" />}
            onClick={() => {
              abort.current?.abort();
              setItems([]);
              setMessageId(null);
              input.current?.focus();
            }}
          >
            {t("ai.chat.new")}
          </Button>
        )}
        <Link to="/settings/claude" className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg" title={t("settings.claude")}>
          <Settings className="size-5" />
        </Link>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6">
        <div className="mx-auto max-w-[760px] space-y-5">
          {!ready ? (
            <div className="flex flex-col items-center gap-4 py-16 text-center">
              <span className="inline-flex size-16 items-center justify-center rounded-3xl bg-accent-gradient text-white shadow-float">
                <Sparkles className="size-8" />
              </span>
              <div>
                <h2 className="font-display text-[22px] font-extrabold">{t("ai.welcome.title")}</h2>
                <p className="mx-auto mt-1 max-w-md text-[14.5px] text-muted">{t("ai.welcome.text")}</p>
              </div>
              <Link to="/settings/claude">
                <Button variant="primary" size="lg">
                  {t("ai.setup")}
                </Button>
              </Link>
            </div>
          ) : !items.length ? (
            <div className="flex flex-col items-center gap-5 py-10 text-center">
              <span className="inline-flex size-14 items-center justify-center rounded-3xl bg-accent-gradient text-white shadow-float">
                <Sparkles className="size-7" />
              </span>
              <div>
                <h2 className="font-display text-[22px] font-extrabold">{t("ai.chat.hello")}</h2>
                <p className="mx-auto mt-1 max-w-md text-[14.5px] text-muted">{t("ai.chat.intro")}</p>
              </div>
              <div className="flex max-w-xl flex-wrap justify-center gap-2">
                {suggestions.map((s) => (
                  <button key={s} onClick={() => void send(s)} className="rounded-full border border-line bg-surface px-3.5 py-2 text-[13.5px] font-semibold text-muted shadow-card hover:border-accent hover:text-fg">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            items.map((it, i) =>
              it.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-accent-gradient px-4 py-2.5 text-[15px] whitespace-pre-wrap text-white">{it.text}</div>
                </div>
              ) : (
                <div key={i} className="flex gap-3">
                  <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                    <Sparkles className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1 space-y-3">
                    {it.parts.map((p, j) =>
                      p.kind === "text" ? (
                        <Rich key={j} text={p.text} />
                      ) : p.kind === "mails" ? (
                        <div key={j} className="space-y-1.5">
                          {p.title && <div className="text-[12.5px] font-bold tracking-wide text-subtle uppercase">{p.title}</div>}
                          <MailList mails={p.mails} />
                        </div>
                      ) : p.kind === "proposal" ? (
                        <ProposalCard
                          key={j}
                          p={p}
                          onChange={(np) => setItems((xs) => xs.map((x, k) => (k === i && x.role === "assistant" ? { ...x, parts: x.parts.map((y, l) => (l === j ? np : y)) } : x)))}
                        />
                      ) : p.kind === "paperless" ? (
                        <PaperlessProposal
                          key={j}
                          p={p}
                          onChange={(np) => setItems((xs) => xs.map((x, k) => (k === i && x.role === "assistant" ? { ...x, parts: x.parts.map((y, l) => (l === j ? np : y)) } : x)))}
                        />
                      ) : (
                        <DraftCard key={j} d={p} />
                      ),
                    )}
                    {it.status && <Status s={it.status} />}
                    {it.streaming && !it.status && !it.parts.length && (
                      <div className="flex items-center gap-2 text-[13px] text-subtle">
                        <Spinner className="size-3.5" /> {t("ai.thinking")}
                      </div>
                    )}
                    {!!it.error && <p className="text-[14px] text-danger">{errorMessage(t, it.error)}</p>}
                  </div>
                </div>
              ),
            )
          )}
        </div>
      </div>

      {ready && (
        <div className="shrink-0 border-t border-line bg-surface/70 px-3 pt-2.5 pb-3 md:px-6">
          <div className="mx-auto max-w-[760px]">
            {context && (
              <div className="mb-2 inline-flex max-w-full items-center gap-1.5 rounded-full bg-accent-soft py-1 pr-1 pl-2.5 text-[12.5px] font-semibold text-accent">
                <Mail className="size-3.5 shrink-0" />
                <span className="truncate">
                  {context.from}: {context.subject}
                </span>
                <button onClick={() => setMessageId(null)} className="rounded-full p-0.5 hover:bg-accent-soft">
                  <X className="size-3.5" />
                </button>
              </div>
            )}
            <div className="flex items-end gap-2 rounded-2xl border border-line bg-surface p-1.5 pl-3.5 shadow-card focus-within:border-accent focus-within:ring-4 focus-within:ring-accent-soft">
              <textarea
                ref={input}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(text);
                  }
                }}
                rows={Math.min(6, Math.max(1, text.split("\n").length))}
                placeholder={t("ai.chat.placeholder")}
                className="max-h-40 min-w-0 flex-1 resize-none bg-transparent py-2 text-[15px] outline-none placeholder:text-subtle"
              />
              {busy ? (
                <button onClick={() => abort.current?.abort()} title={t("ai.stop")} className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg">
                  <Square className="size-3.5 fill-current" />
                </button>
              ) : (
                <button
                  onClick={() => void send(text)}
                  disabled={!text.trim()}
                  title={t("ai.send")}
                  className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-gradient text-white disabled:opacity-40"
                >
                  <ArrowUp className="size-4" />
                </button>
              )}
            </div>
            <p className="mt-1.5 text-center text-[11.5px] text-subtle">{t("ai.chat.footer")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
