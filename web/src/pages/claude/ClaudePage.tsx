import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Archive, ArrowUp, CalendarClock, CalendarDays, Check, ChevronDown, CircleX, Eye, FileStack, FileText, FolderInput, FolderPlus, FolderTree, FolderX, History, Inbox, Mail, MailOpen,
  MessagesSquare, PenSquare, Pencil, Plus, RotateCw, Scissors, Search, Settings, ShieldAlert, Sparkles, Square, Star, Trash2, TriangleAlert, Undo2, WifiOff, X,
} from "lucide-react";
import { api } from "@/lib/api";
import { textToParagraphs, useAiReady } from "@/lib/ai";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import { invalidateMail, listDate, undo as undoAction, useAccounts, type MessageBody } from "@/lib/mail";
import { openCompose, replyFrom, signatureHtml } from "@/lib/compose";
import {
  deleteChat, openChat, patchPart, renameChat, sendMessage, setViewing, startChat, stopChat, useChats, useLiveChat, type ChatSummary, type Item, type Live, type Part,
} from "@/lib/chats";
import { contextMenu, copyText } from "@/components/Menu";
import { askConfirm, askText } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Spinner, cn } from "@/components/ui";
import { SenderAvatar } from "@/components/mail/MessageList";
import { PaperlessProposal, type PaperlessPart } from "@/components/ai/PaperlessProposal";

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
type ProposalAction = { action: string; ids: number[]; mids?: string[]; folderId?: number; folder?: string; newFolder?: string; accountId?: number; name?: string; count?: number };
type ProposalPart = { kind: "proposal"; id: string; title: string; actions: ProposalAction[]; total?: number; mails: MailRef[]; state: "open" | "applied" | "dismissed"; undo?: string[]; auto?: boolean; failed?: string[] };
type DraftPart = { kind: "draft"; to: string[]; cc: string[]; subject: string; body: string; replyToId: number | null };
type StepPart = { kind: "step"; id: string; step: string; state: "run" | "ok" | "fail"; detail?: string; result?: string | number; ms?: number };

const ACTION_KEY: Record<string, MessageKey> = {
  archive: "ai.triage.archive",
  delete: "ai.triage.delete",
  seen: "ai.triage.seen",
  unseen: "ai.act.unseen",
  flag: "ai.triage.flag",
  unflag: "ai.act.unflag",
  move: "ai.triage.move",
  spam: "ai.triage.spam",
  create_folder: "ai.act.createFolder",
  delete_folder: "ai.act.deleteFolder",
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
  create_folder: <FolderPlus />,
  delete_folder: <FolderX />,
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
    <div className="overflow-hidden rounded-2xl border border-line bg-surface select-none [-webkit-touch-callout:none] [-webkit-user-select:none]">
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

function DraftCard({ d }: { d: DraftPart }) {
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
    const a = accounts.data?.find((x) => x.enabled && x.provider !== "disposable" && x.provider !== "outlookweb");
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

function ProposalCard({ p, onChange }: { p: ProposalPart; onChange: (patch: Partial<ProposalPart>, persist?: boolean) => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [progress, setProgress] = useState<{ done: number; n: number } | null>(null);
  const count = p.total ?? new Set(p.actions.flatMap((a) => a.ids)).size;
  const apply = async () => {
    const steps = p.actions.reduce((n, a) => n + Math.max(1, Math.ceil(a.ids.length / 500)), 0);
    let done = 0;
    setProgress({ done, n: steps });
    const tokens: string[] = [];
    let skipped = 0;
    const created = new Map<string, number>();
    const tick = () => setProgress({ done: ++done, n: steps });
    try {
      for (const a of p.actions) {
        if (a.action === "create_folder") {
          const r = await api<{ id: number | null }>("/mail/folders", { body: { accountId: a.accountId, name: a.name, parentId: null } }).catch(() => ({ id: null }));
          let fid = r.id;
          if (!fid) {
            // Already there (or created by another way): find it by name.
            const o = await api<{ folders: { id: number; accountId: number; path: string }[] }>(`/mail/overview?area=all&account=${a.accountId}`);
            fid = o.folders.find((f) => f.accountId === a.accountId && f.path === a.name)?.id ?? null;
          }
          if (fid) created.set(`${a.accountId}:${a.name}`, fid);
          tick();
        } else if (a.action === "delete_folder") {
          // Already gone (deleted in the app or by an earlier proposal): nothing to do.
          await api(`/mail/folders/${a.folderId}`, { method: "DELETE" }).catch((e) => {
            if ((e as { status?: number }).status !== 404) throw e;
          });
          tick();
        } else {
          const target = a.folderId ?? (a.newFolder ? created.get(`${a.accountId}:${a.newFolder}`) : undefined);
          if (a.action === "move" && !target) throw Object.assign(new Error("folder"), { code: "folder_missing" });
          // Mails that moved since the proposal (e.g. by an earlier one) have new ids: find them again first.
          const cur = await api<{ ids: number[]; missing: number }>("/mail/resolve", { body: { ids: a.ids, mids: a.mids } });
          skipped += cur.missing;
          if (!cur.ids.length) tick();
          for (let i = 0; i < cur.ids.length; i += 500) {
            const r = await api<{ undo: string | null }>("/mail/actions", { body: { ids: cur.ids.slice(i, i + 500), action: a.action, target } });
            if (r.undo) tokens.push(r.undo);
            tick();
          }
        }
      }
      onChange({ state: "applied", undo: tokens });
      toast({ text: skipped ? t("ai.act.doneSkipped", { n: count - skipped, skipped }) : t("ai.triage.done", { n: count }) });
    } catch (e) {
      // What went through stays done (and can be undone).
      if (tokens.length) onChange({ undo: tokens }, false);
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setProgress(null);
      void invalidateMail(qc);
    }
  };
  const revert = async () => {
    for (const tk of [...(p.undo ?? [])].reverse()) await undoAction(tk).catch(() => undefined);
    onChange({ state: "open", undo: [] });
    void invalidateMail(qc);
  };
  const chip = (a: ProposalAction) =>
    a.action === "create_folder"
      ? `${t("ai.act.createFolder")}: ${a.name}`
      : a.action === "delete_folder"
        ? `${t("ai.act.deleteFolder")}: ${a.folder}${a.count ? ` (${a.count})` : ""}`
        : `${t(ACTION_KEY[a.action] ?? "ai.proposal")}${a.folder ? ` → ${a.folder}` : ""} · ${a.ids.length}`;
  return (
    <div className={cn("rounded-3xl border bg-surface p-3.5 shadow-card", p.state === "applied" ? "border-success/40" : "border-accent/30")}>
      <div className="mb-2 text-[14.5px] font-bold">{p.title || t("ai.proposal")}</div>
      <div className="mb-2.5 flex flex-wrap gap-1.5">
        {p.actions.map((a, i) => (
          <span
            key={i}
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12.5px] font-semibold [&_svg]:size-3.5",
              a.action === "delete_folder" || a.action === "delete" ? "bg-danger-soft text-danger" : "bg-surface-2",
            )}
          >
            {ACTION_ICON[a.action]} {chip(a)}
          </span>
        ))}
      </div>
      {p.mails.length > 0 && <MailList mails={p.mails} max={5} />}
      {count > p.mails.length && <p className="mt-1.5 text-[12.5px] text-subtle">{t("ai.act.more", { n: count - p.mails.length })}</p>}
      {!!p.failed?.length && (
        <ul className="mt-2 space-y-0.5 text-[12.5px] text-warning">
          {p.failed.map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex items-center justify-end gap-2">
        {p.state === "open" && (
          <>
            <Button size="sm" variant="ghost" disabled={!!progress} onClick={() => onChange({ state: "dismissed" })}>
              {t("ai.dismiss")}
            </Button>
            <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={!!progress} onClick={() => void apply()}>
              {progress ? t("ai.act.applying", { done: progress.done, n: progress.n }) : t("ai.triage.apply", { n: count })}
            </Button>
          </>
        )}
        {p.state === "applied" && (
          <>
            <span className="mr-auto inline-flex items-center gap-1 text-[13px] font-semibold text-success">
              <Check className="size-4" /> {p.auto ? t("ai.autoApplied") : t("ai.applied")}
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

const STEP_ICON: Record<string, ReactNode> = {
  search: <Search />,
  read: <FileText />,
  folders: <FolderTree />,
  stats: <FolderTree />,
  older: <Inbox />,
  calendar: <CalendarDays />,
  show: <Eye />,
  propose: <Check />,
  pdfs: <FileStack />,
  paperless: <FileStack />,
  draft: <PenSquare />,
  retry: <RotateCw />,
  cut: <Scissors />,
};

function stepResult(t: ReturnType<typeof useT>["t"], s: StepPart) {
  if (s.result === "" || s.result === undefined || s.state !== "ok") return "";
  const n = Number(s.result);
  if (s.step === "search") return t("ai.step.hits", { n });
  if (s.step === "folders" || s.step === "stats") return t("ai.step.nFolders", { n });
  if (s.step === "paperless") return t("ai.step.nPdfs", { n });
  if (["show", "propose", "pdfs"].includes(s.step)) return t("ai.step.nMails", { n });
  if (s.step === "older") return `+${t("ai.step.nMails", { n })}`;
  return "";
}

/** What Claude did, step by step: one line per tool call, the running one with a spinner. */
function Steps({ steps, live }: { steps: StepPart[]; live: boolean }) {
  const { t } = useT();
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, steps.length - 4);
  return (
    <div className="rounded-2xl border border-line bg-surface-2/60 px-3 py-2">
      {hidden > 0 && (
        <button onClick={() => setAll(true)} className="mb-1 inline-flex items-center gap-1 text-[12.5px] font-semibold text-accent">
          <ChevronDown className="size-3.5" /> {t("ai.step.more", { n: hidden })}
        </button>
      )}
      <ul className="space-y-1">
        {steps.slice(hidden).map((s) => {
          const running = s.state === "run" && live;
          const res = stepResult(t, s);
          return (
            <li key={s.id} className={cn("flex items-center gap-2 text-[13px] [&_svg]:size-3.5", running ? "text-fg" : "text-muted")}>
              <span className={cn("inline-flex size-4 shrink-0 items-center justify-center", s.state === "fail" ? "text-danger" : running ? "text-accent" : "text-subtle")}>
                {running ? <Spinner className="size-3.5 text-accent" /> : s.state === "fail" ? <CircleX /> : (STEP_ICON[s.step] ?? <Sparkles />)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {t(s.step in STEP_ICON ? (`ai.step.${s.step}` as MessageKey) : "ai.step.tool")}
                {s.detail && s.step !== "pdfs" && s.step !== "retry" ? <span className="text-subtle"> „{s.detail}“</span> : null}
              </span>
              {res && <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11.5px] font-semibold text-muted tabular-nums">{res}</span>}
              {!!s.ms && s.ms >= 1000 && <span className="shrink-0 text-[11.5px] text-subtle tabular-nums">{(s.ms / 1000).toFixed(1)} s</span>}
            </li>
          );
        })}
      </ul>
      {all && steps.length > 4 && (
        <button onClick={() => setAll(false)} className="mt-1 text-[12.5px] font-semibold text-accent">
          {t("ai.step.less")}
        </button>
      )}
    </div>
  );
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Under a running turn: it is alive (time ticks), which round, and a warning when nothing comes back. */
function Working({ l }: { l: Live }) {
  const { t } = useT();
  const [, tick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(iv);
  }, []);
  const started = l.chat.started ?? l.chat.items.at(-1)?.at ?? Date.now();
  const elapsed = Date.now() - started;
  const sinceBeat = Date.now() - l.beat;
  // Server side "nothing happened" plus the seconds since the last heartbeat.
  const idle = l.idle + Math.min(sinceBeat, 6000);
  const lost = l.reconnecting || sinceBeat > 15_000;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <span className="relative inline-flex size-4 items-center justify-center">
          <span className="absolute inset-0 animate-ping rounded-full bg-accent/30" />
          <Sparkles className="relative size-3.5 text-accent" />
        </span>
        <span className="font-semibold text-fg">{t("ai.work.running")}</span>
        <span className="tabular-nums">· {clock(elapsed)}</span>
        {l.chat.round > 1 && <span>· {t("ai.work.round", { n: l.chat.round })}</span>}
      </div>
      {lost ? (
        <div className="flex items-center gap-1.5 text-[12.5px] text-warning">
          <WifiOff className="size-3.5" /> {t("ai.work.reconnect")}
        </div>
      ) : idle > 45_000 ? (
        <div className="flex items-start gap-1.5 text-[12.5px] text-warning">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {t("ai.work.idle", { s: Math.round(idle / 1000) })}
        </div>
      ) : elapsed > 20_000 ? (
        <div className="text-[12px] text-subtle">{t("ai.work.background")}</div>
      ) : null}
    </div>
  );
}

const NOTICE: Record<string, MessageKey> = { stopped: "ai.notice.stopped", rounds: "ai.notice.rounds", empty: "ai.notice.empty", refusal: "ai.notice.refusal" };

function Turn({ chatId, it, last, l }: { chatId: string; it: Extract<Item, { role: "assistant" }>; last: boolean; l: Live }) {
  const { t } = useT();
  const running = last && l.chat.state === "running";
  // Steps next to each other form one block.
  const blocks: ({ kind: "steps"; steps: StepPart[] } | Part)[] = [];
  for (const p of it.parts) {
    const prev = blocks.at(-1);
    if (p.kind === "step") {
      if (prev?.kind === "steps") (prev as { steps: StepPart[] }).steps.push(p as unknown as StepPart);
      else blocks.push({ kind: "steps", steps: [p as unknown as StepPart] });
    } else blocks.push(p);
  }
  const canContinue = last && !running && (!!it.error || it.parts.some((p) => p.kind === "notice" && p.code === "rounds"));
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
        <Sparkles className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        {blocks.map((b, j) => {
          if (b.kind === "steps") return <Steps key={j} steps={(b as { steps: StepPart[] }).steps} live={running} />;
          const p = b as Part;
          if (p.kind === "text") return <Rich key={j} text={String(p.text ?? "")} />;
          if (p.kind === "notice") return <p key={j} className="text-[13.5px] text-subtle italic">{t(NOTICE[String(p.code)] ?? "ai.notice.empty")}</p>;
          if (p.kind === "mails")
            return (
              <div key={j} className="space-y-1.5">
                {!!p.title && <div className="text-[12.5px] font-bold tracking-wide text-subtle uppercase">{String(p.title)}</div>}
                <MailList mails={p.mails as MailRef[]} />
              </div>
            );
          if (p.kind === "proposal")
            return <ProposalCard key={j} p={p as unknown as ProposalPart} onChange={(patch, persist) => patchPart(chatId, String(p.id), patch, persist)} />;
          if (p.kind === "paperless")
            return (
              <PaperlessProposal
                key={j}
                p={p as unknown as PaperlessPart}
                onChange={(np) => {
                  const { state, off, titles, results } = np;
                  patchPart(chatId, String(p.id), { state, off, titles, results }, state !== "sending");
                }}
              />
            );
          if (p.kind === "draft") return <DraftCard key={j} d={p as unknown as DraftPart} />;
          return null;
        })}
        {running && <Working l={l} />}
        {!!it.error && <p className="text-[14px] text-danger">{errorMessage(t, it.error)}</p>}
        {canContinue && (
          <Button size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => void sendMessage(chatId, t("ai.continueText")).catch((e) => toast({ text: errorMessage(t, e), tone: "danger" }))}>
            {t("ai.continue")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Old and running chats. Right click: rename, delete. */
function ChatList({ current, onPick, onNew }: { current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const { t, locale } = useT();
  const navigate = useNavigate();
  const chats = useChats();
  const menu = (c: ChatSummary) => [
    {
      label: t("ai.chats.rename"),
      icon: <Pencil />,
      onClick: async () => {
        const v = await askText({ title: t("ai.chats.rename"), label: t("ai.chats.title"), value: c.title });
        if (v?.trim()) await renameChat(c.id, v.trim());
      },
    },
    ...(c.state === "running" ? [{ label: t("ai.chats.stop"), icon: <Square />, onClick: () => void stopChat(c.id) }] : []),
    {
      label: t("ai.chats.delete"),
      icon: <Trash2 />,
      danger: true,
      separator: true,
      onClick: async () => {
        if (!(await askConfirm({ title: t("ai.chats.delete"), text: t("ai.chats.deleteText", { title: c.title || t("ai.chats.untitled") }), confirm: t("ai.chats.delete"), danger: true }))) return;
        await deleteChat(c.id);
        if (c.id === current) navigate("/claude", { replace: true });
      },
    },
  ];
  return (
    // Long press opens the menu – iOS must not start selecting text or show its link callout as well.
    <div className="flex h-full min-h-0 flex-col select-none [-webkit-touch-callout:none] [-webkit-user-select:none]">
      <div className="p-3">
        <Button className="w-full" icon={<Plus className="size-4" />} onClick={onNew}>
          {t("ai.chat.new")}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {chats.data && !chats.data.length && <p className="px-2 py-3 text-[13.5px] text-subtle">{t("ai.chats.empty")}</p>}
        {chats.data?.map((c) => (
          <button
            key={c.id}
            onClick={() => onPick(c.id)}
            className={cn("flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-surface-2", c.id === current && "bg-accent-soft")}
            {...contextMenu(() => menu(c))}
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center text-subtle">
              {c.state === "running" ? (
                <Spinner className="size-3.5 text-accent" />
              ) : c.state === "error" || c.state === "interrupted" ? (
                <TriangleAlert className="size-3.5 text-warning" />
              ) : c.automationId ? (
                <CalendarClock className="size-3.5" />
              ) : (
                <MessagesSquare className="size-3.5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[14px]", c.id === current ? "font-bold" : "font-semibold")}>{c.title || t("ai.chats.untitled")}</span>
              <span className="block text-[12px] text-subtle">{listDate(c.updated, locale)}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function ClaudePage() {
  const { t } = useT();
  const { id: routeId } = useParams();
  const id = routeId ?? null;
  const location = useLocation();
  const navigate = useNavigate();
  const { ready, settings } = useAiReady();
  const l = useLiveChat(id);
  const [messageId, setMessageId] = useState<number | null>(() => (location.state as { messageId?: number } | null)?.messageId ?? null);
  const [context, setContext] = useState<{ subject: string; from: string } | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    setViewing(id);
    try {
      if (id) sessionStorage.setItem("photon.claude.last", id);
    } catch {
      /* private mode */
    }
    return () => setViewing(null);
  }, [id]);
  // Coming back to Claude (tab, sidebar) opens the chat from before – "New chat" asks for an empty one.
  useEffect(() => {
    if (id || (location.state as { fresh?: boolean; messageId?: number } | null)?.fresh || (location.state as { messageId?: number } | null)?.messageId) return;
    let last: string | null = null;
    try {
      last = sessionStorage.getItem("photon.claude.last");
    } catch {
      /* private mode */
    }
    if (last) navigate(`/claude/${last}`, { replace: true });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setLoadError(null);
    if (id)
      void openChat(id).catch((e) => {
        setLoadError(e);
        try {
          sessionStorage.removeItem("photon.claude.last");
        } catch {
          /* private mode */
        }
      });
  }, [id]);
  // Opened from a mail ("Ask Claude"): a new chat with that mail as context.
  useEffect(() => {
    const mid = (location.state as { messageId?: number } | null)?.messageId;
    if (mid) {
      setMessageId(mid);
      navigate("/claude", { replace: true, state: { fresh: true } });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const ctxId = id ? (l?.chat.messageId ?? null) : messageId;
  useEffect(() => {
    if (!ctxId) return setContext(null);
    void api<MessageBody>(`/mail/messages/${ctxId}`)
      .then((b) => setContext({ subject: b.message.subject, from: b.message.fromName || b.message.from }))
      .catch(() => setContext(null));
  }, [ctxId]);
  const items = id ? (l?.chat.items ?? []) : [];
  const running = l?.chat.state === "running";
  // Follow the answer while the reader is at the bottom; leave them be when they scrolled up.
  useEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [items]);
  useEffect(() => {
    atBottom.current = true;
    setListOpen(false);
  }, [id]);

  const newChat = () => {
    setMessageId(null);
    setListOpen(false);
    try {
      sessionStorage.removeItem("photon.claude.last");
    } catch {
      /* private mode */
    }
    navigate("/claude", { state: { fresh: true } });
    setTimeout(() => input.current?.focus(), 50);
  };
  const send = async (q: string) => {
    const question = q.trim();
    if (!question || running || sending) return;
    setSending(true);
    atBottom.current = true;
    try {
      if (id) await sendMessage(id, question);
      else {
        const nid = await startChat(question, messageId);
        navigate(`/claude/${nid}`, { replace: true });
      }
      setText("");
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setSending(false);
    }
  };

  const suggestions: string[] = context
    ? [t("ai.chat.s.summarize"), t("ai.chat.s.reply"), t("ai.chat.s.related")]
    : [t("ai.chat.s.today"), t("ai.chat.s.waiting"), t("ai.chat.s.newsletters"), t("ai.chat.s.week"), t("ai.chat.s.invoice")];
  const title = useMemo(() => (id ? l?.chat.title || t("ai.chats.untitled") : "Claude"), [id, l?.chat.title, t]);

  return (
    <div className="mail-root flex">
      {ready && (
        <aside className="hidden w-[260px] shrink-0 border-r border-line bg-surface/60 md:block">
          <ChatList current={id} onPick={(c) => navigate(`/claude/${c}`)} onNew={newChat} />
        </aside>
      )}
      {listOpen && (
        <div className="fixed inset-0 z-[70] md:hidden" onClick={() => setListOpen(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <div className="animate-sheet absolute inset-x-0 bottom-0 max-h-[75dvh] overflow-hidden rounded-t-3xl border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] shadow-float" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 pt-3">
              <span className="font-display text-[17px] font-extrabold">{t("ai.chats.title")}</span>
              <button onClick={() => setListOpen(false)} className="rounded-full p-1.5 text-muted hover:bg-surface-2">
                <X className="size-5" />
              </button>
            </div>
            <div className="h-[60dvh]">
              <ChatList current={id} onPick={(c) => navigate(`/claude/${c}`)} onNew={newChat} />
            </div>
          </div>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3 md:px-6">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-gradient text-white shadow-[0_8px_24px_-10px_var(--accent)]">
            <Sparkles className="size-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-display text-[20px] leading-tight font-extrabold tracking-tight">{title}</h1>
            <div className="truncate text-[12.5px] text-subtle">{ready ? settings?.config.smart : t("ai.notSetUp")}</div>
          </div>
          {ready && (
            <button onClick={() => setListOpen(true)} className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg md:hidden" title={t("ai.chats.history")}>
              <History className="size-5" />
            </button>
          )}
          {ready && id && (
            <Button size="sm" icon={<Plus className="size-3.5" />} onClick={newChat}>
              <span className="hidden sm:inline">{t("ai.chat.new")}</span>
            </Button>
          )}
          <Link to="/settings/claude" className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg" title={t("settings.claude")}>
            <Settings className="size-5" />
          </Link>
        </header>

        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6"
        >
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
            ) : loadError ? (
              <p className="py-10 text-center text-[14px] text-danger">{errorMessage(t, loadError)}</p>
            ) : id && !l ? (
              <div className="flex justify-center py-16">
                <Spinner />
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
                  <Turn key={i} chatId={id!} it={it} last={i === items.length - 1} l={l!} />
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
                  {!id && (
                    <button onClick={() => setMessageId(null)} className="rounded-full p-0.5 hover:bg-accent-soft">
                      <X className="size-3.5" />
                    </button>
                  )}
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
                {running ? (
                  <button onClick={() => id && void stopChat(id)} title={t("ai.stop")} className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg">
                    <Square className="size-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    onClick={() => void send(text)}
                    disabled={!text.trim() || sending}
                    title={t("ai.send")}
                    className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-gradient text-white disabled:opacity-40"
                  >
                    {sending ? <Spinner className="size-4 text-white" /> : <ArrowUp className="size-4" />}
                  </button>
                )}
              </div>
              <p className="mt-1.5 text-center text-[11.5px] text-subtle">{t("ai.chat.footer")}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
