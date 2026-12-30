import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { aiStream } from "./ai";
import type { MessageBody } from "./mail";

// Translating an opened mail with its layout: the mail is cut into text pieces (a paragraph, a cell, a heading), formatting
// and links inside a piece become marks (<3>word</3>, <4/>), Claude translates the pieces, and they go back into the same place.
// Translations are only ever inserted as text nodes: nothing Claude returns can become markup.

/** Languages offered as a target (same list in server/src/ai/translate.ts). */
export const LANGUAGES = ["de", "en", "fr", "es", "it", "nl", "pt", "pl", "cs", "da", "sv", "tr", "uk", "ru", "ar", "zh", "ja"] as const;
export type Language = (typeof LANGUAGES)[number];

export function languageName(code: string, locale: string) {
  try {
    const n = new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
    return n.charAt(0).toUpperCase() + n.slice(1);
  } catch {
    return code;
  }
}

const KEY = "photon.translate.to";
export function savedLanguage(locale: string): Language {
  try {
    const v = localStorage.getItem(KEY) as Language | null;
    if (v && LANGUAGES.includes(v)) return v;
  } catch {
    /* ignore */
  }
  return locale === "en" ? "en" : "de";
}
export function saveLanguage(l: Language) {
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* ignore */
  }
}

// ---- which language is it? ---------------------------------------------------------------------------

const WORDS: Partial<Record<Language, string>> = {
  de: "und der die das ist nicht sie ich wir mit für auf ein eine den dem von zu im wird haben ihre ihr oder auch bei noch",
  en: "the and you your for with this that are is of to we have our from will be on can not it at or if",
  fr: "le la les des et vous votre pour est une dans nous sur avec que qui pas ce du au plus sont notre être",
  es: "el los las que y para con una por su del en es se no más como nuestro usted al está sus este lo",
  it: "il che di per non una con sono del della le gli è più questo nel alla ti tuo si come anche dei",
  nl: "de het een en van je voor met is niet op dat zijn wij aan ook uw bij naar om deze wordt jouw",
  pt: "os que para com uma não você em do da por seu sua mais no na se ao como são está dos",
  pl: "i w na z do nie się jest że dla o to od przez jak twoje oraz po lub są",
  da: "og det er at en til på med for ikke af der har du vi den dig din kan",
  sv: "och att det är en på för med som inte till av har du vi den din om kan",
  cs: "a se na je že v pro s to z jsou do nebo jako není ve vaše jsme která",
  tr: "ve bir bu için ile de da çok daha olarak sizin en veya olan size gibi",
};
const SETS = Object.entries(WORDS).map(([l, w]) => [l as Language, new Set(w!.split(" "))] as const);

/** The language of a mail text by its script and most common words; null when unsure (then nothing is offered). */
export function detectLanguage(text: string): Language | null {
  const s = text.slice(0, 6000).replace(/https?:\/\/\S+|\S+@\S+/g, " ");
  const letters = s.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 40) return null;
  const share = (re: RegExp) => (s.match(re)?.length ?? 0) / letters;
  if (share(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) > 0.15) return "ja";
  if (share(/\p{Script=Han}/gu) > 0.4) return "zh";
  if (share(/\p{Script=Arabic}/gu) > 0.5) return "ar";
  if (share(/\p{Script=Cyrillic}/gu) > 0.5) return /[іїєґ]/i.test(s) ? "uk" : "ru";
  const words = s.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 12) return null;
  const score = SETS.map(([l, set]) => [l, words.filter((w) => set.has(w)).length / words.length] as const).sort((a, b) => b[1] - a[1]);
  return score[0][1] >= 0.12 && score[0][1] > score[1][1] * 1.25 ? score[0][0] : null;
}

// ---- cutting a mail into pieces and putting it back together ---------------------------------------------

const INLINE = new Set("A ABBR ACRONYM B BDI BDO BIG BR CITE CODE DEL DFN EM FONT I IMG INS KBD LABEL MARK Q S SAMP SMALL SPAN STRIKE STRONG SUB SUP TIME TT U VAR WBR O:P".split(" "));
const SKIP = new Set(["STYLE", "SCRIPT", "TITLE", "VIDEO", "AUDIO"]);
/** Longer runs are cut at the elements inside them. */
const LONG = 1500;
/** Beyond this the rest of a mail stays as it is. */
const MAX_CHARS = 120_000;

/** Something a translator can work with: letters that aren't just an address or a link. */
const worth = (s: string) => /\p{L}{2}/u.test(s.replace(/<\/?\d+\/?>|https?:\/\/\S+|\S+@\S+\.\S+/g, " "));
const isEl = (n: Node): n is HTMLElement => n.nodeType === 1;
const hidden = (e: HTMLElement) => /display\s*:\s*none/i.test(e.getAttribute("style") ?? "");

function inline(n: Node): boolean {
  if (!isEl(n)) return true;
  return INLINE.has(n.tagName) && !hidden(n) && [...n.childNodes].every(inline);
}

interface Unit {
  nodes: Node[];
  source: string;
  /** Mark number → the element it stands for. */
  marks: Map<number, HTMLElement>;
  before: string;
  after: string;
}

function serialize(nodes: Node[], pre: boolean): Unit {
  const marks = new Map<number, HTMLElement>();
  const walk = (n: Node): string => {
    if (n.nodeType === 3) return pre ? (n.nodeValue ?? "") : (n.nodeValue ?? "").replace(/[ \t\r\n]+/g, " ");
    if (!isEl(n)) return "";
    const id = marks.size + 1;
    marks.set(id, n);
    // Pictures, breaks and links showing only an address stay as they are.
    return /\p{L}/u.test(n.textContent ?? "") && worth(n.textContent ?? "") ? `<${id}>${[...n.childNodes].map(walk).join("")}</${id}>` : `<${id}/>`;
  };
  const s = nodes.map(walk).join("");
  const source = s.trim();
  const at = s.indexOf(source);
  return { nodes, source, marks, before: s.slice(0, at), after: s.slice(at + source.length) };
}

function collect(root: HTMLElement) {
  const units: Unit[] = [];
  const visit = (el: HTMLElement, pre: boolean) => {
    if (SKIP.has(el.tagName) || hidden(el)) return;
    pre ||= el.tagName === "PRE" || /white-space\s*:\s*pre/i.test(el.getAttribute("style") ?? "");
    let run: Node[] = [];
    const flush = () => {
      const nodes = run;
      run = [];
      if (!worth(nodes.map((n) => n.textContent ?? "").join(" "))) return;
      const filled = nodes.filter((n) => isEl(n) || (n.nodeValue ?? "").trim());
      // A single wrapper needs no mark: go inside.
      if (filled.length === 1 && isEl(filled[0])) return visit(filled[0], pre);
      units.push(serialize(nodes, pre));
    };
    const kids = [...el.childNodes];
    kids.forEach((n, i) => {
      if (n.nodeType === 8) return;
      if (isEl(n) && (!inline(n) || (n.textContent ?? "").length > LONG)) {
        flush();
        visit(n, pre);
        return;
      }
      if (isEl(n) && n.tagName === "BR") {
        // An empty line (two breaks) ends a paragraph; a single break belongs to it.
        const next = kids.slice(i + 1).find((x) => isEl(x) || (x.nodeValue ?? "").trim());
        const last = run.findLast((x) => isEl(x) || (x.nodeValue ?? "").trim());
        if (!last || !next || (isEl(next) && next.tagName === "BR")) return flush();
      }
      run.push(n);
    });
    flush();
  };
  visit(root, false);
  return units;
}

/** Puts a translation in place of the unit's nodes; marks turn back into their elements. */
function place(u: Unit, text: string) {
  const parent = u.nodes[0].parentNode!;
  const box = document.createDocumentFragment();
  const stack: { id: number; node: Node }[] = [{ id: 0, node: box }];
  const used = new Set<number>();
  const add = (s: string) => s && stack.at(-1)!.node.appendChild(document.createTextNode(s));
  add(u.before);
  let at = 0;
  for (const m of text.trim().matchAll(/<(\/?)(\d+)(\/?)>/g)) {
    add(text.trim().slice(at, m.index));
    at = m.index + m[0].length;
    const id = Number(m[2]);
    const el = u.marks.get(id);
    if (m[1]) {
      const open = stack.findLastIndex((x) => x.id === id);
      if (open > 0) stack.length = open;
    } else if (el && !used.has(id)) {
      used.add(id);
      const whole = !!m[3];
      const copy = el.cloneNode(whole);
      stack.at(-1)!.node.appendChild(copy);
      if (!whole) stack.push({ id, node: copy });
    }
  }
  add(text.trim().slice(at));
  stack.length = 1;
  // Links and pictures must not get lost, even when Claude dropped their mark.
  for (const [id, el] of u.marks) {
    if (used.has(id) || (el.tagName !== "A" && el.tagName !== "IMG")) continue;
    if ([...u.marks].some(([o, p]) => o !== id && !used.has(o) && p !== el && p.contains(el) && p.tagName === "A")) continue;
    add(" ");
    box.appendChild(el.cloneNode(true));
  }
  add(u.after);
  parent.insertBefore(box, u.nodes[0]);
  u.nodes.forEach((n) => parent.removeChild(n));
}

const parse = (html: string) => new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html").body;
/** Plain text: paragraphs and the blank lines between them (odd entries). */
const paragraphs = (text: string) => text.replace(/\r/g, "").split(/(\n[ \t]*\n\s*)/);

/** The different pieces of a mail, subject first. `cut`: the mail is too long, its end stays untranslated. */
export function pieces(b: MessageBody): { texts: string[]; cut: boolean } {
  const all = b.html ? collect(parse(b.html)).map((u) => u.source) : paragraphs(b.text).filter((p, i) => i % 2 === 0 && worth(p));
  const seen = new Set<string>(worth(b.message.subject) ? [b.message.subject] : []);
  let size = 0;
  for (const s of all) {
    if (seen.has(s)) continue;
    if (size + s.length > MAX_CHARS) return { texts: [...seen], cut: true };
    size += s.length;
    seen.add(s);
  }
  return { texts: [...seen], cut: false };
}

export interface Translated {
  subject: string;
  html: string | null;
  text: string;
}

/** The mail with every known piece translated. */
export function applyTranslation(b: MessageBody, done: Map<string, string>, to: Language): Translated {
  let html: string | null = null;
  if (b.html) {
    const root = parse(b.html);
    for (const u of collect(root)) {
      const t = done.get(u.source);
      if (t && t !== u.source) place(u, t);
    }
    html = to === "ar" ? `<div dir="rtl">${root.innerHTML}</div>` : root.innerHTML;
  }
  return {
    subject: done.get(b.message.subject) ?? b.message.subject,
    html,
    text: paragraphs(b.text).map((p, i) => (i % 2 ? p : (done.get(p) ?? p))).join(""),
  };
}

/** Translates an opened mail; null = not asked for. The result is kept, so switching back and forth costs nothing. */
export function useTranslation(b: MessageBody | undefined, to: Language | null) {
  const [progress, setProgress] = useState(0);
  const p = useMemo(() => (b && to ? pieces(b) : null), [b, to]);
  const latest = useRef(p);
  latest.current = p;
  const q = useQuery({
    // Loading pictures changes the HTML but not the pieces, so the id is enough.
    queryKey: ["ai", "translate", b?.message.id, to],
    enabled: !!p && !!to,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      setProgress(0);
      const { texts } = latest.current!;
      const done = new Map<string, string>();
      if (texts.length)
        await aiStream("/ai/translate", { texts, to }, (e) => {
          if (e.type !== "translated") return;
          for (const x of e.items as { i: number; t: string }[]) done.set(texts[x.i], x.t);
          setProgress(Number(e.progress) || 0);
        }, signal);
      return { done, missing: texts.length - done.size };
    },
  });
  const result = useMemo(() => (b && to && q.data ? applyTranslation(b, q.data.done, to) : null), [b, to, q.data]);
  return { result, loading: q.isFetching, error: q.error, progress, partial: !!result && (!!p?.cut || !!q.data?.missing), retry: () => void q.refetch() };
}
