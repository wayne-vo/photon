import { strFromU8, unzipSync, type Unzipped } from "fflate";
import { esc } from "./SandboxFrame";
import { MAX_COLS, MAX_ROWS, type Sheet } from "./TableView";

/**
 * Readers for Office Open XML (xlsx, pptx) and OpenDocument (odt, ods, odp), straight from the ZIP in the browser.
 * They aim at "readable", not at a perfect copy of the layout: tables become tables, slides become cards with their
 * text and pictures. Word (.docx) goes through mammoth instead (see FileBody).
 */

const parse = (s: string) => new DOMParser().parseFromString(s, "application/xml");
const all = (el: Element | Document, local: string) => Array.from(el.getElementsByTagNameNS("*", local));
const first = (el: Element | Document, local: string) => el.getElementsByTagNameNS("*", local)[0] as Element | undefined;
const kids = (el: Element) => Array.from(el.children);
/** Attribute by local name, whatever its prefix (r:id, table:name, …). */
const attr = (el: Element, local: string) => {
  for (const a of Array.from(el.attributes)) if (a.localName === local) return a.value;
  return null;
};

/** r:id – the relationship id; <p:sldId> also has a plain id="256". */
const rid = (el: Element) => {
  for (const a of Array.from(el.attributes)) if (a.localName === "id" && a.namespaceURI?.includes("relationships")) return a.value;
  return null;
};

export function unzip(bytes: Uint8Array): Unzipped {
  return unzipSync(bytes);
}
const text = (z: Unzipped, path: string) => (z[path] ? strFromU8(z[path]) : null);

/** Relationship id → absolute path in the ZIP, for a part like "xl/workbook.xml". */
function rels(z: Unzipped, part: string): Record<string, { target: string; type: string }> {
  const dir = part.slice(0, part.lastIndexOf("/") + 1);
  const xml = text(z, `${dir}_rels/${part.slice(dir.length)}.rels`);
  const out: Record<string, { target: string; type: string }> = {};
  if (!xml) return out;
  for (const r of all(parse(xml), "Relationship")) {
    const target = r.getAttribute("Target") ?? "";
    if (r.getAttribute("TargetMode") === "External") continue;
    out[r.getAttribute("Id") ?? ""] = { target: resolvePath(dir, target), type: r.getAttribute("Type") ?? "" };
  }
  return out;
}
function resolvePath(dir: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (dir + target).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== ".") out.push(p);
  }
  return out.join("/");
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml", tif: "image/tiff", tiff: "image/tiff",
};
function imageMime(path: string) {
  return IMAGE_MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}
/** A picture from the ZIP as data: URL (works inside the sandboxed frame too). EMF/WMF can't be shown – null. */
function dataUrl(z: Unzipped, path: string): string | null {
  const mime = imageMime(path);
  const bytes = z[path];
  if (!mime || !bytes) return null;
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

// ---- Numbers and dates ---------------------------------------------------------------------------------------

const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const BUILTIN_PERCENT = new Set([9, 10]);

function formatNumber(v: string, fmt: { date: boolean; time: boolean; percent: boolean } | undefined, date1904: boolean, locale: string) {
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  if (fmt?.date) {
    const ms = Math.round((n - (date1904 ? 24107 : 25569)) * 86400000);
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return v;
    const hasTime = fmt.time || !Number.isInteger(n);
    if (n < 1 && fmt.time) return d.toLocaleTimeString(locale, { timeZone: "UTC", hour: "2-digit", minute: "2-digit" });
    return hasTime
      ? d.toLocaleString(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" })
      : d.toLocaleDateString(locale, { timeZone: "UTC", dateStyle: "medium" });
  }
  if (fmt?.percent) return `${(n * 100).toLocaleString(locale, { maximumFractionDigits: 2 })} %`;
  return Number.isInteger(n) && Math.abs(n) < 1e15 ? String(n) : n.toLocaleString(locale, { maximumFractionDigits: 10, useGrouping: false });
}

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

function trim(rows: string[][]): string[][] {
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  for (const r of rows) while (r.length && r[r.length - 1] === "") r.pop();
  return rows;
}

// ---- xlsx ------------------------------------------------------------------------------------------------------

export function readXlsx(z: Unzipped, locale: string): Sheet[] {
  const wbXml = text(z, "xl/workbook.xml");
  if (!wbXml) throw new Error("no workbook");
  const wb = parse(wbXml);
  const date1904 = ["1", "true"].includes(first(wb, "workbookPr")?.getAttribute("date1904") ?? "");
  const wbRels = rels(z, "xl/workbook.xml");

  const shared = (() => {
    const xml = text(z, "xl/sharedStrings.xml");
    if (!xml) return [];
    return all(parse(xml), "si").map((si) =>
      all(si, "t")
        .filter((t) => t.parentElement?.localName !== "rPh")
        .map((t) => t.textContent ?? "")
        .join(""),
    );
  })();

  const styles = (() => {
    const xml = text(z, "xl/styles.xml");
    if (!xml) return [];
    const doc = parse(xml);
    const custom: Record<number, string> = {};
    for (const f of all(doc, "numFmt")) custom[Number(f.getAttribute("numFmtId"))] = f.getAttribute("formatCode") ?? "";
    const xfs = first(doc, "cellXfs");
    return (xfs ? kids(xfs) : []).map((xf) => {
      const id = Number(xf.getAttribute("numFmtId") ?? 0);
      const code = (custom[id] ?? "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
      const general = /^general$/i.test(code.trim());
      const time = [18, 19, 20, 21, 22, 45, 46, 47].includes(id) || (!general && /[hs]/i.test(code) && !/[#0]/.test(code));
      const date = BUILTIN_DATE.has(id) || (!general && /[dy]/i.test(code) && !/[#0]/.test(code)) || time;
      return { date, time, percent: BUILTIN_PERCENT.has(id) || code.includes("%") };
    });
  })();

  const sheets: Sheet[] = [];
  for (const s of all(wb, "sheet")) {
    if (["hidden", "veryHidden"].includes(s.getAttribute("state") ?? "")) continue;
    const path = wbRels[rid(s) ?? ""]?.target;
    const xml = path && text(z, path);
    if (!xml) continue;
    const rows: string[][] = [];
    let truncated = false;
    for (const row of all(parse(xml), "row")) {
      const ri = Number(row.getAttribute("r") ?? rows.length + 1) - 1;
      if (ri >= MAX_ROWS) {
        truncated = true;
        break;
      }
      const cells: string[] = [];
      for (const c of kids(row)) {
        if (c.localName !== "c") continue;
        const ci = c.getAttribute("r") ? colIndex(c.getAttribute("r")!) : cells.length;
        if (ci >= MAX_COLS) {
          truncated = true;
          continue;
        }
        const t = c.getAttribute("t");
        const v = first(c, "v")?.textContent ?? "";
        let out: string;
        if (t === "s") out = shared[Number(v)] ?? "";
        else if (t === "inlineStr") out = all(c, "t").map((x) => x.textContent ?? "").join("");
        else if (t === "b") out = v === "1" ? "WAHR" : "FALSCH";
        else if (t === "str" || t === "e") out = v;
        else out = v === "" ? "" : formatNumber(v, styles[Number(c.getAttribute("s") ?? 0)], date1904, locale);
        while (cells.length < ci) cells.push("");
        cells[ci] = out;
      }
      while (rows.length < ri) rows.push([]);
      rows[ri] = cells;
    }
    sheets.push({ name: s.getAttribute("name") ?? `Sheet ${sheets.length + 1}`, rows: trim(rows), truncated });
  }
  if (locale.startsWith("en")) for (const sh of sheets) for (const r of sh.rows) for (let i = 0; i < r.length; i++) r[i] = r[i] === "WAHR" ? "TRUE" : r[i] === "FALSCH" ? "FALSE" : r[i];
  return sheets;
}

// ---- ods -------------------------------------------------------------------------------------------------------

/** Text of an OpenDocument paragraph, with <text:s>, <text:tab> and <text:line-break>. */
function odfText(el: Element): string {
  let s = "";
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) s += n.textContent;
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (e.localName === "s") s += " ".repeat(Number(attr(e, "c") ?? 1));
      else if (e.localName === "tab") s += "\t";
      else if (e.localName === "line-break") s += "\n";
      else if (e.localName === "note" || e.localName === "annotation") continue;
      else s += odfText(e);
    }
  }
  return s;
}

export function readOds(z: Unzipped, locale: string): Sheet[] {
  const xml = text(z, "content.xml");
  if (!xml) throw new Error("no content");
  const sheets: Sheet[] = [];
  for (const table of all(parse(xml), "table")) {
    if (table.parentElement?.localName !== "spreadsheet") continue;
    const rows: string[][] = [];
    let truncated = false;
    for (const row of all(table, "table-row")) {
      const cells: string[] = [];
      for (const c of kids(row)) {
        if (c.localName !== "table-cell" && c.localName !== "covered-table-cell") continue;
        const type = attr(c, "value-type");
        let v: string;
        if (type === "float" || type === "currency") v = formatNumber(attr(c, "value") ?? "", undefined, false, locale);
        else if (type === "percentage") v = formatNumber(attr(c, "value") ?? "", { date: false, time: false, percent: true }, false, locale);
        else if (type === "date") {
          const d = attr(c, "date-value") ?? "";
          const dt = new Date(d.length <= 10 ? `${d}T00:00:00Z` : `${d}Z`);
          v = Number.isNaN(dt.getTime()) ? d : d.length <= 10 ? dt.toLocaleDateString(locale, { timeZone: "UTC", dateStyle: "medium" }) : dt.toLocaleString(locale, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
        } else if (type === "boolean") v = attr(c, "boolean-value") === "true" ? (locale.startsWith("en") ? "TRUE" : "WAHR") : locale.startsWith("en") ? "FALSE" : "FALSCH";
        else v = all(c, "p").map(odfText).join("\n");
        const rep = Math.min(Number(attr(c, "number-columns-repeated") ?? 1), MAX_COLS);
        for (let i = 0; i < rep && cells.length < MAX_COLS; i++) cells.push(v);
      }
      // Files end with "1 million empty rows repeated" – repeat only rows that hold something.
      const rep = Number(attr(row, "number-rows-repeated") ?? 1);
      const empty = cells.every((c) => c === "");
      for (let i = 0; i < (empty ? Math.min(rep, 50) : rep); i++) {
        if (rows.length >= MAX_ROWS) {
          truncated = true;
          break;
        }
        rows.push(cells.slice());
      }
      if (truncated) break;
    }
    sheets.push({ name: attr(table, "name") ?? `Sheet ${sheets.length + 1}`, rows: trim(rows), truncated });
  }
  return sheets;
}

// ---- Slides (pptx, odp) ----------------------------------------------------------------------------------------

export type SlideItem =
  | { type: "title" | "text"; lines: { text: string; level: number }[] }
  | { type: "image"; src: string }
  | { type: "table"; rows: string[][] };
export interface Slide {
  items: SlideItem[];
  notes?: string;
}

export function readPptx(z: Unzipped): Slide[] {
  const presXml = text(z, "ppt/presentation.xml");
  if (!presXml) throw new Error("no presentation");
  const presRels = rels(z, "ppt/presentation.xml");
  const slides: Slide[] = [];
  for (const id of all(parse(presXml), "sldId")) {
    const path = presRels[rid(id) ?? ""]?.target;
    const xml = path && text(z, path);
    if (!xml) continue;
    const r = rels(z, path);
    const items: SlideItem[] = [];
    const tree = first(parse(xml), "spTree");
    if (tree) walkPptx(tree, z, r, items);
    // Speaker notes, if any.
    const notesPath = Object.values(r).find((x) => x.type.endsWith("/notesSlide"))?.target;
    const notesXml = notesPath && text(z, notesPath);
    let notes: string | undefined;
    if (notesXml) {
      notes = all(parse(notesXml), "sp")
        .filter((sp) => first(sp, "ph")?.getAttribute("type") === "body")
        .flatMap((sp) => all(sp, "p").map((p) => all(p, "t").map((t) => t.textContent).join("")))
        .filter(Boolean)
        .join("\n");
    }
    slides.push({ items, notes: notes || undefined });
  }
  return slides;
}

function walkPptx(parent: Element, z: Unzipped, r: ReturnType<typeof rels>, items: SlideItem[]) {
  for (const el of kids(parent)) {
    if (el.localName === "grpSp") walkPptx(el, z, r, items);
    else if (el.localName === "sp") {
      const ph = first(el, "ph")?.getAttribute("type") ?? "";
      const body = first(el, "txBody");
      if (!body) continue;
      const lines = all(body, "p")
        .map((p) => ({
          text: kids(p)
            .map((n) => (n.localName === "r" || n.localName === "fld" ? all(n, "t").map((t) => t.textContent).join("") : n.localName === "br" ? "\n" : ""))
            .join(""),
          level: Number(first(p, "pPr")?.getAttribute("lvl") ?? 0),
        }))
        .filter((l) => l.text.trim() !== "");
      if (lines.length) items.push({ type: ph === "title" || ph === "ctrTitle" ? "title" : "text", lines });
    } else if (el.localName === "pic") {
      const embed = first(el, "blip");
      const target = embed && r[attr(embed, "embed") ?? ""]?.target;
      const src = target && dataUrl(z, target);
      if (src) items.push({ type: "image", src });
    } else if (el.localName === "graphicFrame") {
      const tbl = first(el, "tbl");
      if (tbl) items.push({ type: "table", rows: all(tbl, "tr").map((tr) => all(tr, "tc").map((tc) => all(tc, "p").map((p) => all(p, "t").map((t) => t.textContent).join("")).join("\n"))) });
    }
  }
}

export function readOdp(z: Unzipped): Slide[] {
  const xml = text(z, "content.xml");
  if (!xml) throw new Error("no content");
  const slides: Slide[] = [];
  for (const page of all(parse(xml), "page")) {
    const items: SlideItem[] = [];
    const walk = (parent: Element) => {
      for (const el of kids(parent)) {
        if (el.localName === "notes") continue;
        if (el.localName === "g") walk(el);
        else if (el.localName === "frame" || el.localName === "custom-shape" || el.localName === "rect") {
          const img = first(el, "image");
          const href = img && attr(img, "href");
          const src = href && dataUrl(z, href.replace(/^\.\//, ""));
          if (src) items.push({ type: "image", src });
          const tbl = first(el, "table");
          if (tbl) {
            items.push({ type: "table", rows: all(tbl, "table-row").map((tr) => all(tr, "table-cell").map((c) => all(c, "p").map(odfText).join("\n"))) });
            continue;
          }
          const lines = odfLines(el);
          if (lines.length) items.push({ type: attr(el, "class") === "title" ? "title" : "text", lines });
        }
      }
    };
    walk(page);
    const notesEl = first(page, "notes");
    const notes = notesEl ? odfLines(notesEl).map((l) => l.text).join("\n") : "";
    slides.push({ items, notes: notes || undefined });
  }
  return slides;
}

/** Paragraphs and list items of a text box, with list depth. */
function odfLines(el: Element, level = 0): { text: string; level: number }[] {
  const out: { text: string; level: number }[] = [];
  for (const c of kids(el)) {
    if (c.localName === "p" || c.localName === "h") {
      const t = odfText(c);
      if (t.trim()) out.push({ text: t, level });
    } else if (c.localName === "list") {
      for (const li of kids(c)) out.push(...odfLines(li, level + 1));
    } else if (c.localName === "text-box" || c.localName === "list-item") out.push(...odfLines(c, level));
  }
  return out;
}

// ---- odt -------------------------------------------------------------------------------------------------------

/** OpenDocument text → simple HTML (headings, paragraphs, lists, tables, pictures, bold/italic from automatic styles). */
export function readOdt(z: Unzipped): string {
  const xml = text(z, "content.xml");
  if (!xml) throw new Error("no content");
  const doc = parse(xml);
  // Automatic styles: which names mean bold/italic/underline.
  const fmt: Record<string, { b?: boolean; i?: boolean; u?: boolean }> = {};
  for (const st of all(doc, "style")) {
    const tp = first(st, "text-properties");
    if (!tp) continue;
    fmt[attr(st, "name") ?? ""] = {
      b: attr(tp, "font-weight") === "bold",
      i: attr(tp, "font-style") === "italic",
      u: (attr(tp, "text-underline-style") ?? "none") !== "none",
    };
  }
  const inline = (el: Element): string => {
    let s = "";
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 3) s += esc(n.textContent ?? "");
      else if (n.nodeType === 1) {
        const e = n as Element;
        switch (e.localName) {
          case "s": s += "&nbsp;".repeat(Number(attr(e, "c") ?? 1)); break;
          case "tab": s += "&emsp;"; break;
          case "line-break": s += "<br>"; break;
          case "note": case "annotation": case "bookmark-start": case "bookmark-end": break;
          case "frame": s += frame(e); break;
          case "a": s += `<u>${inline(e)}</u>`; break;
          case "span": {
            const f = fmt[attr(e, "style-name") ?? ""] ?? {};
            let t = inline(e);
            if (f.b) t = `<b>${t}</b>`;
            if (f.i) t = `<i>${t}</i>`;
            if (f.u) t = `<u>${t}</u>`;
            s += t;
            break;
          }
          default: s += inline(e);
        }
      }
    }
    return s;
  };
  const frame = (e: Element) => {
    const img = first(e, "image");
    const href = img && attr(img, "href");
    const src = href && dataUrl(z, href.replace(/^\.\//, ""));
    return src ? `<img src="${src}" alt="">` : "";
  };
  const block = (el: Element): string =>
    kids(el)
      .map((c) => {
        switch (c.localName) {
          case "h": {
            const lvl = Math.min(6, Math.max(1, Number(attr(c, "outline-level") ?? 1)));
            return `<h${lvl}>${inline(c)}</h${lvl}>`;
          }
          case "p": {
            const f = fmt[attr(c, "style-name") ?? ""] ?? {};
            let t = inline(c) || "&nbsp;";
            if (f.b) t = `<b>${t}</b>`;
            if (f.i) t = `<i>${t}</i>`;
            return `<p>${t}</p>`;
          }
          case "list": return `<ul>${kids(c).map((li) => `<li>${block(li)}</li>`).join("")}</ul>`;
          case "table":
            return `<table>${all(c, "table-row").map((tr) => `<tr>${kids(tr).filter((x) => x.localName === "table-cell").map((td) => `<td>${block(td)}</td>`).join("")}</tr>`).join("")}</table>`;
          case "section": case "list-item": case "list-header": case "index-body": case "table-of-content": return block(c);
          case "frame": return `<p>${frame(c)}</p>`;
          default: return "";
        }
      })
      .join("");
  const body = first(doc, "text");
  return body ? block(body) : "";
}
