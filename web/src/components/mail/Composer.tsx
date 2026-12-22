import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bold, CalendarClock, ChevronDown, Clock, Cloud, FileStack, FileText, Italic, Link2, List, ListOrdered, Loader2, Maximize2, Minimize2, Paperclip, Quote, Send, Sparkles, Trash2, Underline, X,
} from "lucide-react";
import { ComposerAiBar, useComposerAi } from "@/components/ai/ComposerAi";
import { api, ApiError } from "@/lib/api";
import { closeCompose, openCompose, signatureFor, useCompose, type ComposeAttachment, type ComposeState } from "@/lib/compose";
import { errorMessage, useT } from "@/lib/i18n";
import { accountName, invalidateMail, useAccounts, type Account, type Person } from "@/lib/mail";
import { usePref } from "@/lib/prefs";
import { formatBytes } from "@/lib/format";
import { toast } from "@/components/Toast";
import { askConfirm } from "@/components/Prompt";
import { useMenu } from "@/components/Menu";
import { CloudPicker, useCloudSources, type CloudEntry } from "@/components/CloudPicker";
import { PaperlessPicker } from "@/components/Paperless";
import type { PaperlessDoc } from "@/lib/paperless";
import { isOffline, queueOffline } from "@/lib/offlineOutbox";
import { Button, cn } from "@/components/ui";

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

function parseAddress(s: string): Person | null {
  const v = s.trim().replace(/[,;]$/, "");
  const m = /^(.*)<([^>]+)>$/.exec(v);
  const address = (m ? m[2] : v).trim().toLowerCase();
  if (!EMAIL.test(address)) return null;
  return { name: m ? m[1].trim().replace(/^"|"$/g, "") : "", address };
}

function RecipientField({ label, value, onChange, autoFocus }: { label: string; value: Person[]; onChange: (v: Person[]) => void; autoFocus?: boolean }) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const q = text.trim().toLowerCase();
  const suggestions = useQuery({
    queryKey: ["mail", "contacts", q],
    queryFn: () => api<{ address: string; name: string; vip: number }[]>(`/mail/contacts?q=${encodeURIComponent(q)}`),
    enabled: q.length >= 1,
    staleTime: 60_000,
  });
  const list = (suggestions.data ?? []).filter((s) => !value.some((v) => v.address === s.address));
  const add = (p: Person | null) => {
    if (!p) return false;
    if (!value.some((v) => v.address === p.address)) onChange([...value, p]);
    setText("");
    setActive(0);
    return true;
  };
  const commit = () => {
    if (!text.trim()) return;
    const parts = text.split(/[,;\n]+/).map(parseAddress).filter((p): p is Person => !!p);
    if (parts.length) {
      onChange([...value, ...parts.filter((p) => !value.some((v) => v.address === p.address))]);
      setText("");
    }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === "Enter" || e.key === "Tab") && q && list.length) {
      e.preventDefault();
      add({ name: list[active]?.name ?? "", address: list[active]?.address ?? "" });
    } else if (e.key === "Enter" || e.key === "," || e.key === ";") {
      if (text.trim()) {
        e.preventDefault();
        commit();
      }
    } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
    else if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, list.length - 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
  };
  return (
    <div className="relative flex min-h-11 flex-wrap items-center gap-1.5 border-b border-line px-4 py-1.5">
      <span className="w-14 shrink-0 text-[13.5px] text-subtle">{label}</span>
      {value.map((p) => (
        <span key={p.address} className="inline-flex max-w-full items-center gap-1 rounded-full bg-accent-soft py-0.5 pr-1 pl-2.5 text-[13.5px] font-medium" title={p.address}>
          <span className="truncate">{p.name || p.address}</span>
          <button onClick={() => onChange(value.filter((v) => v !== p))} className="rounded-full p-0.5 text-muted hover:text-fg" aria-label={t("common.remove")}>
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKey}
        onBlur={() => window.setTimeout(commit, 150)}
        onPaste={(e) => {
          const s = e.clipboardData.getData("text");
          if (/[,;\n]/.test(s)) {
            e.preventDefault();
            const parts = s.split(/[,;\n]+/).map(parseAddress).filter((p): p is Person => !!p);
            onChange([...value, ...parts.filter((p) => !value.some((v) => v.address === p.address))]);
          }
        }}
        type="email"
        autoCapitalize="none"
        autoCorrect="off"
        className="min-w-[120px] flex-1 bg-transparent py-1 text-[15px] outline-none"
      />
      {q && list.length > 0 && (
        <div className="absolute top-full right-3 left-16 z-10 mt-1 overflow-hidden rounded-2xl border border-line bg-surface shadow-float">
          {list.map((s, i) => (
            <button
              key={s.address}
              onMouseDown={(e) => {
                e.preventDefault();
                add({ name: s.name, address: s.address });
              }}
              className={cn("flex w-full flex-col items-start px-3.5 py-2 text-left", i === active ? "bg-accent-soft" : "hover:bg-surface-2")}
            >
              <span className="text-[14px] font-semibold">{s.name || s.address}</span>
              {s.name && <span className="text-[12.5px] text-subtle">{s.address}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Toolbar({ exec }: { exec: (cmd: string, arg?: string) => void }) {
  const { t } = useT();
  const b = (icon: React.ReactNode, cmd: string, title: string, arg?: string) => (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => {
        e.preventDefault();
        exec(cmd, arg);
      }}
      className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-fg"
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center gap-0.5">
      {b(<Bold className="size-4" />, "bold", t("mail.fmt.bold"))}
      {b(<Italic className="size-4" />, "italic", t("mail.fmt.italic"))}
      {b(<Underline className="size-4" />, "underline", t("mail.fmt.underline"))}
      {b(<List className="size-4" />, "insertUnorderedList", t("mail.fmt.list"))}
      {b(<ListOrdered className="size-4" />, "insertOrderedList", t("mail.fmt.numbered"))}
      {b(<Quote className="size-4" />, "formatBlock", t("mail.fmt.quote"), "blockquote")}
      {b(<Link2 className="size-4" />, "link", t("mail.fmt.link"))}
    </div>
  );
}

function senders(accounts: Account[]) {
  return accounts
    .filter((a) => a.enabled && a.provider !== "disposable" && a.provider !== "outlookweb")
    .flatMap((a) => a.identities.map((i) => ({ accountId: a.id, email: i.email, name: i.name || a.name, isDefault: i.isDefault, color: a.color, label: accountName(a, accounts) })));
}

function laterOptions(t: ReturnType<typeof useT>["t"]) {
  const now = new Date();
  const at = (d: Date, h: number) => {
    const x = new Date(d);
    x.setHours(h, 0, 0, 0);
    return x.getTime();
  };
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const monday = new Date(now);
  monday.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7));
  return [
    { label: t("mail.later.hour"), at: now.getTime() + 3600e3 },
    { label: t("mail.later.tonight"), at: at(now, 19), hide: now.getHours() >= 18 },
    { label: t("mail.later.tomorrow"), at: at(tomorrow, 8) },
    { label: t("mail.later.monday"), at: at(monday, 8) },
  ].filter((o) => !o.hide);
}

export function Composer() {
  const state = useCompose();
  if (!state) return null;
  return <ComposerWindow key={state.draftId} initial={state} />;
}

function ComposerWindow({ initial }: { initial: ComposeState }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const accounts = useAccounts();
  const [undoSeconds] = usePref<number>("mail.undoSeconds", 10);
  const [followDays] = usePref<number>("mail.followUpDays", 3);
  const all = useMemo(() => senders(accounts.data ?? []), [accounts.data]);
  const [s, setS] = useState(initial);
  const [showCc, setShowCc] = useState(initial.cc.length > 0 || initial.bcc.length > 0);
  const [big, setBig] = useState(false);
  const [sending, setSending] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [laterAt, setLaterAt] = useState<number | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirty = useRef(false);
  const menu = useMenu();

  // Sender: the given one, else the default identity of the first mailbox.
  const sender = useMemo(() => {
    const want = s.from?.toLowerCase();
    return (
      all.find((x) => x.email.toLowerCase() === want && (!s.accountId || x.accountId === s.accountId)) ??
      all.find((x) => x.accountId === s.accountId && x.isDefault) ??
      all.find((x) => x.isDefault) ??
      all[0]
    );
  }, [all, s.from, s.accountId]);


  useEffect(() => {
    if (editor.current && !editor.current.innerHTML) {
      editor.current.innerHTML = initial.html || "<div><br></div>";
      if (initial.kind !== "new" || initial.to.length) {
        // Cursor at the very top (above the quote) for replies.
        const r = document.createRange();
        r.setStart(editor.current, 0);
        r.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        editor.current.focus();
      }
    }
  }, [initial]);

  // The signature follows the sender: switching "From" swaps it; a new mail gets one at the start.
  const sigKey = useRef<string | null>(null);
  useEffect(() => {
    const el = editor.current;
    if (!el || !sender || !accounts.data) return;
    const key = `${sender.accountId}|${sender.email}`;
    const first = sigKey.current === null;
    if (sigKey.current === key) return;
    sigKey.current = key;
    const sig = signatureFor(accounts.data.find((a) => a.id === sender.accountId), sender.email);
    let box = el.querySelector<HTMLElement>(".photon-signature");
    if (!box) {
      // A new mail (or an old draft): the box goes below the text.
      if (!sig) return;
      el.insertAdjacentHTML("beforeend", `<div><br></div><div class="photon-signature"></div>`);
      box = el.querySelector<HTMLElement>(".photon-signature")!;
    } else if (first && box.innerHTML.trim()) return; // a reply/draft that already has one
    box.innerHTML = sig;
    const prev = box.previousElementSibling;
    const blank = prev?.innerHTML === "<br>";
    if (sig && !blank) box.insertAdjacentHTML("beforebegin", "<div><br></div>");
    if (!sig && blank && prev?.previousElementSibling) prev.remove();
  }, [sender, accounts.data, initial.html, initial.kind]);

  // Claude: the bar above the toolbar; a reply idea from the reader starts writing at once.
  const [aiOpen, setAiOpen] = useState(!!initial.ai);
  const ai = useComposerAi({
    editor,
    replyToId: s.replyToId,
    to: [...s.to, ...s.cc].map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)),
    subject: s.subject,
    setSubject: (subject) => set({ subject }),
    onChange: () => (dirty.current = true),
  });
  const aiStarted = useRef(false);
  useEffect(() => {
    if (!initial.ai || aiStarted.current) return;
    aiStarted.current = true;
    void ai.run("draft", initial.ai.instruction);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const payload = useCallback(() => {
    const html = editor.current?.innerHTML ?? "";
    return {
      accountId: sender?.accountId ?? 0,
      from: sender?.email,
      to: s.to,
      cc: s.cc,
      bcc: s.bcc,
      subject: s.subject,
      html,
      attachments: s.attachments
        .filter((a) => !a.uploading && !a.failed)
        .map((a) => (a.upload ? { upload: a.upload } : { message: a.message!, part: a.part!, name: a.name, type: a.type })),
      replyToId: s.replyToId,
      kind: s.kind,
      draftId: s.draftId,
    };
  }, [s, sender]);

  // Draft autosave (in Photon every few seconds; into the mailbox's Drafts folder when closing).
  const saveDraft = useCallback(
    async (server: boolean) => {
      if (!dirty.current || !sender) return;
      const p = payload();
      await api(`/mail/drafts/${s.draftId}`, { method: "PUT", body: { mail: p, server } }).catch(() => undefined);
    },
    [payload, s.draftId, sender],
  );
  useEffect(() => {
    const h = window.setInterval(() => void saveDraft(false), 5000);
    return () => window.clearInterval(h);
  }, [saveDraft]);

  const set = (patch: Partial<ComposeState>) => {
    dirty.current = true;
    setS((o) => ({ ...o, ...patch }));
  };

  const close = async (keep: boolean) => {
    if (keep && dirty.current) {
      await saveDraft(true);
      toast({ text: t("mail.draftSaved") });
      void invalidateMail(qc);
    } else if (!keep) {
      await api(`/mail/drafts/${s.draftId}`, { method: "DELETE" }).catch(() => undefined);
    }
    closeCompose();
  };

  const upload = async (files: FileList | File[]) => {
    for (const f of Array.from(files)) {
      const key = `${f.name}-${f.size}-${Math.random()}`;
      setS((o) => ({ ...o, attachments: [...o.attachments, { key, name: f.name, size: f.size, type: f.type, uploading: true }] }));
      dirty.current = true;
      try {
        const r = await fetch(`/api/mail/upload?name=${encodeURIComponent(f.name)}&type=${encodeURIComponent(f.type || "application/octet-stream")}`, {
          method: "POST",
          headers: { "x-photon": "1" },
          body: f,
        });
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as { id: string };
        setS((o) => ({ ...o, attachments: o.attachments.map((a) => (a.key === key ? { ...a, upload: d.id, uploading: false } : a)) }));
      } catch {
        setS((o) => ({ ...o, attachments: o.attachments.map((a) => (a.key === key ? { ...a, uploading: false, failed: true } : a)) }));
        toast({ text: t("mail.uploadFailed", { name: f.name }), tone: "danger" });
      }
    }
  };

  const cloud = useCloudSources();
  const [picker, setPicker] = useState<null | "attach" | "link">(null);
  const [paperlessPick, setPaperlessPick] = useState(false);
  const attachFromPaperless = async (docs: PaperlessDoc[]) => {
    for (const d of docs) {
      const key = `paperless-${d.id}-${Math.random()}`;
      setS((o) => ({ ...o, attachments: [...o.attachments, { key, name: d.fileName, size: 0, type: "application/octet-stream", uploading: true }] }));
      dirty.current = true;
      try {
        const u = await api<{ id: string; name: string; size: number; type: string }>("/paperless/attach", { body: { id: d.id } });
        setS((o) => ({ ...o, attachments: o.attachments.map((a) => (a.key === key ? { ...a, upload: u.id, name: u.name, size: u.size, type: u.type, uploading: false } : a)) }));
      } catch (err) {
        setS((o) => ({ ...o, attachments: o.attachments.map((a) => (a.key === key ? { ...a, uploading: false, failed: true } : a)) }));
        toast({ text: errorMessage(t, err), tone: "danger" });
      }
    }
  };
  /** Puts HTML below the own text (above signature and quote). */
  const insertBlock = (html: string) => {
    const el = editor.current;
    if (!el) return;
    const anchor = el.querySelector(".photon-signature")?.previousElementSibling ?? el.querySelector(".photon-signature") ?? el.querySelector(":scope > blockquote");
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    if (anchor) el.insertBefore(wrap, anchor);
    else el.appendChild(wrap);
    dirty.current = true;
  };
  const linkHtml = (links: { url: string; name: string }[]) =>
    links.map((l) => `<div>📎 <a href="${l.url.replace(/"/g, "&quot;")}">${l.name.replace(/[<>&]/g, "")}</a></div>`).join("");
  const attachFromCloud = async (sid: number, entries: CloudEntry[]) => {
    for (const e of entries) {
      const key = `${e.path}-${Math.random()}`;
      setS((o) => ({ ...o, attachments: [...o.attachments, { key, name: e.name, size: e.size, type: e.type, uploading: true }] }));
      dirty.current = true;
      try {
        const d = await api<{ id: string }>(`/files/${sid}/attach`, { body: { path: e.path } });
        setS((o) => ({ ...o, attachments: o.attachments.map((a) => (a.key === key ? { ...a, upload: d.id, uploading: false } : a)) }));
      } catch (err) {
        setS((o) => ({ ...o, attachments: o.attachments.map((a) => (a.key === key ? { ...a, uploading: false, failed: true } : a)) }));
        toast({ text: errorMessage(t, err), tone: "danger" });
      }
    }
  };
  const linkFromCloud = async (sid: number, entries: CloudEntry[], folder: string) => {
    const targets = entries.length ? entries.map((e) => e.path) : [folder];
    const links: { url: string; name: string }[] = [];
    for (const path of targets) {
      try {
        links.push(await api<{ url: string; name: string }>(`/files/${sid}/share`, { body: { path } }));
      } catch (err) {
        toast({ text: errorMessage(t, err), tone: "danger" });
      }
    }
    if (links.length) insertBlock(linkHtml(links));
  };

  const exec = (cmd: string, arg?: string) => {
    editor.current?.focus();
    if (cmd === "link") {
      const url = window.prompt(t("mail.fmt.linkPrompt"), "https://");
      if (url) document.execCommand("createLink", false, url);
    } else document.execCommand(cmd, false, arg);
    dirty.current = true;
  };

  const send = async (at?: number) => {
    if (!sender) return toast({ text: t("mail.noSender"), tone: "danger" });
    if (!s.to.length && !s.cc.length && !s.bcc.length) return toast({ text: t("mail.noRecipient"), tone: "danger" });
    if (s.attachments.some((a) => a.uploading)) return toast({ text: t("mail.stillUploading") });
    // Only the own text counts: quoted mails and the signature are left out.
    const own = editor.current?.cloneNode(true) as HTMLElement | undefined;
    own?.querySelectorAll("blockquote, .photon-signature").forEach((x) => x.remove());
    const text = `${s.subject}\n${(own?.innerText ?? "").split(/\n(Am .{4,80} schrieb|On .{4,80} wrote|-{3,} ?(Weitergeleitete|Forwarded))/)[0]}`;
    if (!s.subject.trim() && !(await askConfirm({ title: t("mail.noSubjectTitle"), text: t("mail.confirmNoSubject"), confirm: t("mail.sendAnyway") }))) return;
    if (
      !s.attachments.length &&
      /(\banbei\b|\bim anhang\b|\bals anhang\b|\bangehängt|\bbeigefügt|\bin der anlage\b|\banlage\b|\battached\b|\battachment|\benclosed\b|\bsiehe anhang)/i.test(text) &&
      !(await askConfirm({ title: t("mail.attachmentTitle"), text: t("mail.confirmNoAttachment"), confirm: t("mail.sendAnyway") }))
    )
      return;
    // Big attachments: offer to send them as Nextcloud links instead.
    const total = s.attachments.reduce((n, a) => n + (a.upload ? a.size : 0), 0);
    let state = s;
    if (total > 20 * 1024 * 1024 && cloud.data?.length && navigator.onLine) {
      if (await askConfirm({ title: t("cloud.bigTitle"), text: t("cloud.bigText", { size: formatBytes(total, locale) }), confirm: t("cloud.bigConfirm") })) {
        setSending(true);
        const links: { url: string; name: string }[] = [];
        const keep: ComposeAttachment[] = [];
        for (const a of s.attachments) {
          if (!a.upload || a.size < 2 * 1024 * 1024) {
            keep.push(a);
            continue;
          }
          try {
            links.push(await api<{ url: string; name: string }>(`/files/${cloud.data[0].id}/share-upload`, { body: { upload: a.upload, days: 30 } }));
          } catch (err) {
            keep.push(a);
            toast({ text: errorMessage(t, err), tone: "danger" });
          }
        }
        if (links.length) insertBlock(`<div><br></div>${linkHtml(links)}`);
        state = { ...s, attachments: keep };
        setS(state);
        setSending(false);
      }
    }
    setSending(true);
    try {
      const p = { ...payload(), ...(state !== s ? { html: editor.current?.innerHTML ?? "", attachments: state.attachments.filter((a) => a.upload).map((a) => ({ upload: a.upload! })) } : {}) };
      const r = await api<{ id: number; sendAt: number }>("/mail/send", {
        body: { mail: { ...p, followUpDays: followUp ? followDays : undefined }, sendAt: at ?? laterAt ?? undefined, undoSeconds },
      });
      if (s.fromDraftMessage) void api("/mail/actions", { body: { ids: [s.fromDraftMessage], action: "purge" } }).catch(() => undefined);
      closeCompose();
      const scheduled = at ?? laterAt;
      toast({
        text: scheduled ? t("mail.scheduled", { when: new Date(scheduled).toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit" }) }) : t("mail.sending"),
        ms: scheduled ? 6000 : undoSeconds * 1000,
        action: {
          label: t("mail.undo"),
          run: async () => {
            try {
              await api(`/mail/outbox/${r.id}/undo`, { method: "POST" });
              openCompose({ ...s, html: p.html, accountId: p.accountId, from: p.from });
            } catch (e) {
              toast({ text: errorMessage(t, e), tone: "danger" });
            }
          },
        },
      });
      window.setTimeout(() => void invalidateMail(qc), (scheduled ? 1 : undoSeconds) * 1000 + 2500);
    } catch (e) {
      setSending(false);
      // No connection: keep it on this device, it goes out when the device is online again.
      if (isOffline(e)) {
        const p = payload();
        if (p.attachments.some((a) => !("upload" in a) && !("message" in a))) return toast({ text: t("error.generic"), tone: "danger" });
        queueOffline({ ...p, followUpDays: followUp ? followDays : undefined } as Record<string, unknown>, at ?? laterAt ?? undefined);
        closeCompose();
        toast({ text: t("offline.queued"), ms: 5000 });
        return;
      }
      toast({ text: e instanceof ApiError ? errorMessage(t, e) : t("error.generic"), tone: "danger" });
    }
  };

  // ⌘/Ctrl + Enter sends.
  const onKey = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void send();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
      e.preventDefault();
      setAiOpen((o) => !o);
    }
    if (e.key === "Escape") void close(true);
  };

  const templates = useQuery({
    queryKey: ["mail", "templates"],
    queryFn: () => api<{ id: number; name: string; subject: string; body: string }[]>("/mail/templates"),
    staleTime: 60_000,
  });
  const insertTemplate = (tpl: { subject: string; body: string }) => {
    if (tpl.subject && !s.subject) set({ subject: tpl.subject });
    editor.current?.focus();
    const html = /<[a-z][\s\S]*>/i.test(tpl.body) ? tpl.body : tpl.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
    document.execCommand("insertHTML", false, html);
    dirty.current = true;
  };

  const title = s.kind === "reply" ? t("mail.reply") : s.kind === "forward" ? t("mail.forward") : t("mail.newMail");

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title} className="kb-fit fixed inset-0 z-[75] flex items-end justify-center md:items-center md:p-6" onKeyDown={onKey}>
      <div className="absolute inset-0 bg-black/35 backdrop-blur-[2px] animate-backdrop-in max-md:hidden" onClick={() => void close(true)} />
      <div
        className={cn(
          "relative flex w-full flex-col overflow-hidden border border-line bg-surface shadow-float animate-sheet",
          "kb-fill h-[100dvh] pt-[env(safe-area-inset-top)] md:h-[min(86vh,820px)] md:rounded-[28px] md:pt-0",
          big ? "md:h-[94vh] md:max-w-[1200px]" : "md:max-w-[780px]",
        )}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
        }}
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
          <button onClick={() => void close(true)} className="rounded-xl px-2.5 py-1.5 text-[15px] font-semibold text-accent hover:bg-accent-soft">
            {t("common.cancel")}
          </button>
          <div className="min-w-0 flex-1 truncate text-center font-display text-[16px] font-bold">{s.subject || title}</div>
          <button onClick={() => setBig(!big)} className="rounded-lg p-2 text-muted hover:bg-surface-2 max-md:hidden" title={t("mail.bigger")}>
            {big ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </button>
          <div className="flex items-center">
            <Button variant="primary" size="sm" loading={sending} icon={laterAt ? <CalendarClock className="size-3.5" /> : <Send className="size-3.5" />} onClick={() => void send()} className="rounded-r-none">
              {laterAt ? t("mail.sendLater") : t("mail.send")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              className="rounded-l-none border-l border-white/25 px-1.5"
              onClick={(e) =>
                menu.openAt(e.currentTarget, [
                  ...laterOptions(t).map((o) => ({ label: o.label, icon: <Clock />, onClick: () => void send(o.at) })),
                  {
                    label: t("mail.later.pick"),
                    icon: <CalendarClock />,
                    onClick: () => {
                      const v = window.prompt(t("mail.later.pickPrompt"), new Date(Date.now() + 864e5).toISOString().slice(0, 16).replace("T", " "));
                      const ts = v ? new Date(v.replace(" ", "T")).getTime() : NaN;
                      if (Number.isFinite(ts) && ts > Date.now()) setLaterAt(ts);
                    },
                  },
                  ...(laterAt ? [{ label: t("mail.later.clear"), icon: <X />, onClick: () => setLaterAt(null), separator: true }] : []),
                ])
              }
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <RecipientField label={t("mail.field.to")} value={s.to} onChange={(to) => set({ to })} autoFocus={!s.to.length} />
          {showCc ? (
            <>
              <RecipientField label={t("mail.field.cc")} value={s.cc} onChange={(cc) => set({ cc })} />
              <RecipientField label={t("mail.field.bcc")} value={s.bcc} onChange={(bcc) => set({ bcc })} />
            </>
          ) : null}
          <div className="flex min-h-11 items-center gap-2 border-b border-line px-4">
            <span className="w-14 shrink-0 text-[13.5px] text-subtle">{t("mail.field.from")}</span>
            <select
              value={sender ? `${sender.accountId}|${sender.email}` : ""}
              onChange={(e) => {
                const [acc, email] = e.target.value.split("|");
                set({ accountId: Number(acc), from: email });
              }}
              className="min-w-0 flex-1 truncate bg-transparent py-2 text-[15px] outline-none"
            >
              {all.map((x) => (
                <option key={`${x.accountId}|${x.email}`} value={`${x.accountId}|${x.email}`}>
                  {x.name ? `${x.name} <${x.email}>` : x.email}
                  {all.filter((y) => y.accountId !== x.accountId).length ? ` · ${x.label}` : ""}
                </option>
              ))}
            </select>
            {!showCc && (
              <button onClick={() => setShowCc(true)} className="shrink-0 text-[13.5px] font-semibold text-accent">
                {t("mail.ccBcc")}
              </button>
            )}
          </div>
          <div className="flex min-h-11 items-center gap-2 border-b border-line px-4">
            <span className="w-14 shrink-0 text-[13.5px] text-subtle">{t("mail.field.subject")}</span>
            <input value={s.subject} onChange={(e) => set({ subject: e.target.value })} className="min-w-0 flex-1 bg-transparent py-2 text-[15px] font-semibold outline-none" />
          </div>

          <div
            ref={editor}
            contentEditable
            suppressContentEditableWarning
            onInput={() => (dirty.current = true)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                void upload(e.clipboardData.files);
              }
            }}
            className="compose-editor min-h-[220px] flex-1 px-4 py-3 text-[15px] leading-relaxed outline-none"
          />

          {s.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
              {s.attachments.map((a: ComposeAttachment) => (
                <span key={a.key} className={cn("inline-flex max-w-[260px] items-center gap-2 rounded-xl border px-2.5 py-1.5 text-[13px]", a.failed ? "border-danger text-danger" : "border-line bg-surface-2")}>
                  {a.uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Paperclip className="size-3.5 text-subtle" />}
                  <span className="min-w-0 flex-1 truncate font-medium">{a.name}</span>
                  <span className="shrink-0 text-subtle">{formatBytes(a.size, locale)}</span>
                  <button onClick={() => set({ attachments: s.attachments.filter((x) => x.key !== a.key) })} className="text-subtle hover:text-fg">
                    <X className="size-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {aiOpen && (
          <ComposerAiBar
            ai={ai}
            onClose={() => {
              ai.stop();
              setAiOpen(false);
              editor.current?.focus();
            }}
            hasText={() => !!editor.current && (editor.current.innerText || "").trim().length > 0}
          />
        )}
        <div className="flex items-center gap-1 border-t border-line px-2 py-1.5 pb-[max(0.4rem,env(safe-area-inset-bottom))]">
          <button
            onClick={() => setAiOpen(!aiOpen)}
            title={`${t("ai.compose.title")} (⌘J)`}
            className={cn("rounded-lg p-2", aiOpen ? "bg-accent-soft text-accent" : "text-accent hover:bg-accent-soft")}
          >
            <Sparkles className={cn("size-[18px]", ai.busy && "animate-pulse")} />
          </button>
          <button
            onClick={(e) =>
              menu.openAt(e.currentTarget, [
                { label: t("cloud.fromDevice"), icon: <Paperclip />, onClick: () => fileInput.current?.click() },
                { label: t("cloud.attach"), icon: <Cloud />, separator: true, onClick: () => setPicker("attach") },
                ...(cloud.data?.length ? [{ label: t("cloud.insertLink"), icon: <Link2 />, onClick: () => setPicker("link") }] : []),
                { label: t("paperless.attach"), icon: <FileStack />, separator: true, onClick: () => setPaperlessPick(true) },
              ])
            }
            className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg"
            title={t("mail.attach")}
          >
            <Paperclip className="size-[18px]" />
          </button>
          <div className="mx-1 h-5 w-px bg-line" />
          <div className="no-scrollbar min-w-0 flex-1 overflow-x-auto">
            <Toolbar exec={exec} />
          </div>
          {!!templates.data?.length && (
            <button
              onClick={(e) => menu.openAt(e.currentTarget, templates.data!.map((tpl) => ({ label: tpl.name, icon: <FileText />, onClick: () => insertTemplate(tpl) })))}
              title={t("mail.templates")}
              className="shrink-0 rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg"
            >
              <FileText className="size-[18px]" />
            </button>
          )}
          <button
            onClick={() => setFollowUp(!followUp)}
            title={t("mail.followUpHint", { days: followDays })}
            className={cn("flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-[12.5px] font-semibold", followUp ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-2")}
          >
            <Clock className="size-4" />
            <span className="max-sm:hidden">{t("mail.followUp")}</span>
          </button>
          <button onClick={() => void close(false)} className="rounded-lg p-2 text-muted hover:bg-danger-soft hover:text-danger" title={t("mail.discard")}>
            <Trash2 className="size-[18px]" />
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) void upload(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      </div>
      {menu.node}
      {picker && (
        <CloudPicker
          mode="files"
          title={picker === "attach" ? t("cloud.attach") : t("cloud.insertLink")}
          confirm={picker === "attach" ? t("cloud.attachConfirm") : t("cloud.linkConfirm")}
          remember="compose"
          onPick={(sid, x) => (picker === "attach" ? attachFromCloud(sid, x.entries) : linkFromCloud(sid, x.entries, x.path))}
          onClose={() => setPicker(null)}
        />
      )}
      {paperlessPick && <PaperlessPicker onPick={attachFromPaperless} onClose={() => setPaperlessPick(false)} />}
    </div>,
    document.body,
  );
}
