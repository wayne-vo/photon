import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowUp, Languages, Minimize2, Smile, Sparkles, SpellCheck, Square, Briefcase, Undo2, Wand2, X } from "lucide-react";
import { aiWrite, splitSubject, textToParagraphs, useAiReady, type WriteOp } from "@/lib/ai";
import { errorMessage, useT } from "@/lib/i18n";
import { languageName } from "@/lib/translate";
import { useMenu } from "@/components/Menu";
import { languageItems } from "./TranslateBar";
import { toast } from "@/components/Toast";
import { cn } from "@/components/ui";

/**
 * The own part of the editor: everything above the signature box or the quoted mail.
 * Claude reads and replaces only this part; signature and quote stay untouched.
 */
function ownPart(editor: HTMLElement) {
  const kids = [...editor.childNodes];
  const boundary =
    kids.find((n) => n instanceof HTMLElement && (n.classList.contains("photon-signature") || n.tagName === "BLOCKQUOTE" || !!n.querySelector?.(".photon-signature, blockquote"))) ?? null;
  // Everything above the boundary is replaced; blank lines at its end only separate it from the signature.
  const own = boundary ? kids.slice(0, kids.indexOf(boundary)) : kids;
  const text = [...own];
  while (text.length && text.at(-1) instanceof HTMLElement && (text.at(-1) as HTMLElement).innerHTML === "<br>") text.pop();
  const box = document.createElement("div");
  text.forEach((n) => box.appendChild(n.cloneNode(true)));
  // innerText needs layout; textContent with line breaks per block is close enough.
  const plain = [...box.childNodes].map((n) => (n instanceof HTMLElement ? n.innerText || n.textContent || "" : n.textContent || "")).join("\n");
  return { nodes: own, boundary, text: plain.replace(/\n{3,}/g, "\n\n").trim(), html: box.innerHTML };
}

export interface ComposerAiContext {
  editor: RefObject<HTMLDivElement | null>;
  replyToId?: number;
  to: string[];
  subject: string;
  setSubject: (s: string) => void;
  onChange: () => void;
}

/** Runs Claude on the editor; one at a time. */
export function useComposerAi(ctx: ComposerAiContext) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const run = async (op: WriteOp, instruction?: string, language?: string) => {
    const c = ctxRef.current;
    const el = c.editor.current;
    if (!el || busy) return;
    const own = ownPart(el);
    if (op !== "draft" && !own.text) return toast({ text: t("ai.compose.nothing") });
    const before = own.html;
    // A wrapper that the stream fills, placed where the own text was.
    const box = document.createElement("div");
    box.dataset.ai = "1";
    own.nodes.forEach((n) => n.parentNode === el && el.removeChild(n));
    if (own.boundary) {
      el.insertBefore(box, own.boundary);
      el.insertBefore(Object.assign(document.createElement("div"), { innerHTML: "<br>" }), own.boundary);
    } else el.appendChild(box);
    box.innerHTML = `<div class="ai-typing"><br></div>`;
    const ac = new AbortController();
    abort.current = ac;
    setBusy(true);
    const wantSubject = !c.subject.trim() && !c.replyToId;
    let gotSubject = false;
    try {
      const all = await aiWrite(
        { op, messageId: c.replyToId ?? null, instruction, text: own.text, to: c.to, subject: c.subject, language, wantSubject, signature: el.querySelector<HTMLElement>(".photon-signature")?.innerText ?? "" },
        (text) => {
          let body = text;
          if (wantSubject) {
            const sp = splitSubject(text);
            if (sp.subject !== null) {
              if (!gotSubject) {
                gotSubject = true;
                c.setSubject(sp.subject);
              }
              body = sp.body;
            } else if (/^\s*(S|Su|Sub|Subj|Subje|Subjec|Subject|B|Be|Bet|Betr|Betre|Betref|Betreff)(\s*:.*)?$/i.test(text)) body = "";
          }
          box.innerHTML = textToParagraphs(body) || `<div class="ai-typing"><br></div>`;
        },
        ac.signal,
      );
      if (wantSubject && !gotSubject) {
        const sp = splitSubject(all);
        if (sp.subject) c.setSubject(sp.subject);
      }
      // Unwrap: the paragraphs become normal editor lines.
      while (box.firstChild) el.insertBefore(box.firstChild, box);
      box.remove();
      setUndo(before);
      c.onChange();
    } catch (e) {
      // Stopped or failed: put the old text back.
      box.outerHTML = before || "<div><br></div>";
      if ((e as Error).name !== "AbortError") toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
      abort.current = null;
    }
  };

  const revert = () => {
    const el = ctxRef.current.editor.current;
    if (!el || undo === null) return;
    const own = ownPart(el);
    const tmp = document.createElement("div");
    tmp.innerHTML = undo || "<div><br></div>";
    const anchor = own.nodes[0] ?? own.boundary;
    [...tmp.childNodes].forEach((n) => (anchor ? el.insertBefore(n, anchor) : el.appendChild(n)));
    own.nodes.forEach((n) => n.parentNode === el && el.removeChild(n));
    if (own.boundary) el.insertBefore(Object.assign(document.createElement("div"), { innerHTML: "<br>" }), own.boundary);
    setUndo(null);
    el.focus();
    ctxRef.current.onChange();
  };

  useEffect(() => () => abort.current?.abort(), []);
  return { busy, run, stop: () => abort.current?.abort(), undo: undo !== null ? revert : null, clearUndo: () => setUndo(null) };
}

/** The bar above the editor's toolbar: an instruction field and one-tap rewrites. */
export function ComposerAiBar({ ai, onClose, hasText }: { ai: ReturnType<typeof useComposerAi>; onClose: () => void; hasText: () => boolean }) {
  const { t, locale } = useT();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const menu = useMenu();
  const { ready } = useAiReady();
  useEffect(() => input.current?.focus(), []);
  if (!ready) {
    return (
      <div className="flex items-center gap-2 border-t border-line bg-accent-soft/60 px-4 py-2.5 text-[13.5px]">
        <Sparkles className="size-4 shrink-0 text-accent" />
        <span className="flex-1">{t("ai.setupFirst")}</span>
        <a href="/settings/claude" className="font-semibold text-accent">{t("ai.setup")}</a>
        <button onClick={onClose} className="p-1 text-subtle hover:text-fg"><X className="size-4" /></button>
      </div>
    );
  }
  const ops: { op: WriteOp; icon: React.ReactNode; label: string; language?: string }[] = [
    { op: "improve", icon: <Wand2 />, label: t("ai.op.improve") },
    { op: "shorter", icon: <Minimize2 />, label: t("ai.op.shorter") },
    { op: "friendlier", icon: <Smile />, label: t("ai.op.friendlier") },
    { op: "formal", icon: <Briefcase />, label: t("ai.op.formal") },
    { op: "fix", icon: <SpellCheck />, label: t("ai.op.fix") },
    { op: "translate", icon: <Languages />, label: locale === "de" ? t("ai.op.toEnglish") : t("ai.op.toGerman"), language: locale === "de" ? "English" : "German" },
    { op: "translate", icon: <Languages />, label: locale === "de" ? t("ai.op.toGerman") : t("ai.op.toEnglish"), language: locale === "de" ? "German" : "English" },
  ];
  const go = () => {
    const v = text.trim();
    // With own text and an instruction it's still a draft: Claude keeps the user's points and follows the instruction.
    void ai.run("draft", v || undefined);
    setText("");
  };
  return (
    <div className="border-t border-line bg-gradient-to-b from-accent-soft/50 to-transparent px-3 pt-2.5 pb-2">
      <div className="flex items-center gap-2">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface px-3 focus-within:border-accent focus-within:ring-4 focus-within:ring-accent-soft">
          <Sparkles className={cn("size-4 shrink-0 text-accent", ai.busy && "animate-pulse")} />
          <input
            ref={input}
            value={text}
            disabled={ai.busy}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                go();
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                onClose();
              }
            }}
            placeholder={ai.busy ? t("ai.writing") : hasText() ? t("ai.compose.placeholderEdit") : t("ai.compose.placeholder")}
            className="min-w-0 flex-1 bg-transparent text-[14.5px] outline-none placeholder:text-subtle"
          />
        </label>
        {ai.busy ? (
          <button onClick={ai.stop} title={t("ai.stop")} className="inline-flex size-10 items-center justify-center rounded-xl bg-surface-2 text-fg">
            <Square className="size-3.5 fill-current" />
          </button>
        ) : (
          <button onClick={go} title={t("ai.compose.write")} className="inline-flex size-10 items-center justify-center rounded-xl bg-accent-gradient text-white">
            <ArrowUp className="size-4" />
          </button>
        )}
        <button onClick={onClose} title={t("common.close")} className="p-1.5 text-subtle hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      <div className="no-scrollbar mt-2 flex gap-1.5 overflow-x-auto">
        {ai.undo && !ai.busy && (
          <button onClick={ai.undo} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent/40 bg-surface px-2.5 py-1 text-[12.5px] font-semibold text-accent">
            <Undo2 className="size-3.5" /> {t("ai.undo")}
          </button>
        )}
        {ops.map((o, i) => (
          <button
            key={i}
            disabled={ai.busy}
            onClick={() => void ai.run(o.op, undefined, o.language)}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[12.5px] font-semibold text-muted hover:text-fg disabled:opacity-40 [&_svg]:size-3.5"
          >
            {o.icon}
            {o.label}
          </button>
        ))}
        <button
          disabled={ai.busy}
          onClick={(e) => menu.openAt(e.currentTarget, languageItems(locale, (l) => void ai.run("translate", undefined, languageName(l, "en"))))}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[12.5px] font-semibold text-muted hover:text-fg disabled:opacity-40 [&_svg]:size-3.5"
        >
          <Languages /> {t("ai.op.other")}
        </button>
        {menu.node}
      </div>
    </div>
  );
}
