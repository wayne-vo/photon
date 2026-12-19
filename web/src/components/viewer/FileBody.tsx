import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Archive, Code2, Eye, File as FileIcon, Folder, ImageOff, Minus, Paperclip, Plus, WrapText } from "lucide-react";
import { useT } from "@/lib/i18n";
import { decodeText, fileKind, isTextKind, looksLikeText, mimeFor, type FileKind } from "@/lib/fileKinds";
import { PdfView } from "@/components/PdfView";
import { Zoomable } from "@/components/Zoomable";
import { Spinner, cn } from "@/components/ui";
import { CodeView } from "./CodeView";
import { SandboxFrame, esc } from "./SandboxFrame";
import { TableView, parseCsv, type Sheet } from "./TableView";
import type { Slide } from "./office";

/** Text bigger than this is cut off in the preview (the whole file can still be shared/saved). */
const TEXT_LIMIT = 3_000_000;
/** Office files and ZIPs bigger than this aren't unpacked in the browser. */
const UNPACK_LIMIT = 80_000_000;

export interface InnerFile {
  blob: Blob;
  name: string;
  type: string;
}

/**
 * The content area of the file viewer: picks a view by file type and loads the heavy helpers (pdf.js, highlight.js,
 * mammoth, libheif, fflate, marked, postal-mime) only when a file needs them.
 */
export function FileBody({ file, fallback, onOpen }: { file: File; fallback: ReactNode; onOpen: (f: InnerFile) => void }) {
  const kind = useMemo(() => fileKind(file.name, file.type), [file]);
  const [sniffed, setSniffed] = useState<FileKind | null>(null);
  const [scale, setScale] = useState(1);
  const [wrap, setWrap] = useState(true);
  const [source, setSource] = useState(false);

  // Unknown files: show them as text if they look like text.
  useEffect(() => {
    setSniffed(null);
    if (kind.kind !== "other" && kind.kind !== "legacyOffice") return;
    let alive = true;
    file
      .slice(0, 8192)
      .arrayBuffer()
      .then((b) => alive && setSniffed(kind.kind === "other" && looksLikeText(new Uint8Array(b)) ? { kind: "text" } : kind));
    return () => {
      alive = false;
    };
  }, [file, kind]);

  const k = sniffed ?? kind;
  if ((k.kind === "other" || k.kind === "legacyOffice") && !sniffed) return <Center><Spinner /></Center>;

  const zoomable = isTextKind(k) || ["docx", "odt", "xlsx", "ods", "pptx", "odp", "eml", "zip"].includes(k.kind);
  const hasSource = k.kind === "html" || k.kind === "markdown";
  const showWrap = k.kind === "text" || k.kind === "code" || (hasSource && source);

  return (
    <div className="relative h-full">
      <View k={k} file={file} scale={scale} wrap={wrap} source={source} fallback={fallback} onOpen={onOpen} />
      {zoomable && (
        <Controls
          scale={scale}
          setScale={setScale}
          wrap={showWrap ? wrap : undefined}
          setWrap={setWrap}
          source={hasSource ? source : undefined}
          setSource={setSource}
        />
      )}
    </div>
  );
}

function Controls({
  scale,
  setScale,
  wrap,
  setWrap,
  source,
  setSource,
}: {
  scale: number;
  setScale: (n: number) => void;
  wrap?: boolean;
  setWrap: (b: boolean) => void;
  source?: boolean;
  setSource: (b: boolean) => void;
}) {
  const { t } = useT();
  const b = "grid size-9 place-items-center rounded-full text-fg hover:bg-surface-2 disabled:opacity-35 [&_svg]:size-[18px]";
  return (
    <div className="glass absolute right-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-10 flex items-center gap-0.5 rounded-full border border-line p-1 shadow-lg">
      {source !== undefined && (
        <button className={cn(b, source && "bg-accent-soft text-accent")} title={source ? t("viewer.showRendered") : t("viewer.showSource")} onClick={() => setSource(!source)}>
          {source ? <Eye /> : <Code2 />}
        </button>
      )}
      {wrap !== undefined && (
        <button className={cn(b, wrap && "bg-accent-soft text-accent")} title={t("viewer.wrap")} onClick={() => setWrap(!wrap)}>
          <WrapText />
        </button>
      )}
      <button className={b} title={t("viewer.zoomOut")} disabled={scale <= 0.6} onClick={() => setScale(Math.max(0.6, +(scale - 0.15).toFixed(2)))}>
        <Minus />
      </button>
      <button className="min-w-11 text-[12.5px] font-semibold text-muted tabular-nums" title={t("viewer.zoomReset")} onClick={() => setScale(1)}>
        {Math.round(scale * 100)} %
      </button>
      <button className={b} title={t("viewer.zoomIn")} disabled={scale >= 2.5} onClick={() => setScale(Math.min(2.5, +(scale + 0.15).toFixed(2)))}>
        <Plus />
      </button>
    </div>
  );
}

const Center = ({ children }: { children: ReactNode }) => <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">{children}</div>;

/** Runs an async loader for the file; null while loading, Error on failure. */
function useLoaded<T>(load: () => Promise<T>, deps: unknown[]): T | null | Error {
  const [v, setV] = useState<T | null | Error>(null);
  useEffect(() => {
    let alive = true;
    setV(null);
    load()
      .then((r) => alive && setV(r))
      .catch((e) => {
        console.warn("[viewer]", e);
        if (alive) setV(e instanceof Error ? e : new Error(String(e)));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return v;
}

function useBlobUrl(blob: Blob | null) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!blob) return setUrl("");
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

function View({
  k,
  file,
  scale,
  wrap,
  source,
  fallback,
  onOpen,
}: {
  k: FileKind;
  file: File;
  scale: number;
  wrap: boolean;
  source: boolean;
  fallback: ReactNode;
  onOpen: (f: InnerFile) => void;
}) {
  switch (k.kind) {
    case "pdf":
      return <BlobPdf file={file} />;
    case "image":
      return <ImageView blob={file} name={file.name} />;
    case "heic":
      return <HeicView file={file} fallback={fallback} />;
    case "video":
    case "audio":
      return <MediaView file={file} audio={k.kind === "audio"} fallback={fallback} />;
    case "text":
    case "code":
    case "csv":
    case "html":
    case "markdown":
      return <TextKinds k={k} file={file} scale={scale} wrap={wrap} source={source} fallback={fallback} />;
    case "docx":
    case "odt":
      return <DocView file={file} odt={k.kind === "odt"} scale={scale} fallback={fallback} />;
    case "xlsx":
    case "ods":
      return <SheetView file={file} ods={k.kind === "ods"} scale={scale} fallback={fallback} />;
    case "pptx":
    case "odp":
      return <SlidesView file={file} odp={k.kind === "odp"} scale={scale} fallback={fallback} />;
    case "eml":
      return <EmlView file={file} scale={scale} fallback={fallback} onOpen={onOpen} />;
    case "zip":
      return <ZipView file={file} scale={scale} fallback={fallback} onOpen={onOpen} />;
    case "legacyOffice":
      return <NoPreview fallback={fallback} legacy />;
    default:
      return <NoPreview fallback={fallback} />;
  }
}

function NoPreview({ fallback, legacy, failed }: { fallback: ReactNode; legacy?: boolean; failed?: boolean }) {
  const { t } = useT();
  return (
    <Center>
      <FileIcon className="size-12 text-subtle" />
      <p className="max-w-sm text-[14.5px] text-muted">{failed ? t("viewer.previewFailed") : legacy ? t("viewer.legacyOffice") : t("viewer.noPreview")}</p>
      {fallback}
    </Center>
  );
}

function tooBig(file: Blob) {
  return file.size > UNPACK_LIMIT;
}

// ---- PDF, pictures, media ---------------------------------------------------------------------------------------

function BlobPdf({ file }: { file: File }) {
  const url = useBlobUrl(file);
  return url ? <PdfView url={url} className="relative h-full bg-surface-2" scrollClassName="h-full" /> : null;
}

function ImageView({ blob, name, onError }: { blob: Blob; name: string; onError?: () => void }) {
  const url = useBlobUrl(blob);
  if (!url) return <Center><Spinner /></Center>;
  return (
    <Zoomable className="h-full bg-surface-2">
      <div className="flex h-full items-center justify-center p-3">
        <img src={url} alt={name} onError={onError} className="max-h-full max-w-full object-contain select-none" draggable={false} />
      </div>
    </Zoomable>
  );
}

/** Safari shows HEIC itself; elsewhere it is converted to JPEG in a worker (libheif). */
function HeicView({ file, fallback }: { file: File; fallback: ReactNode }) {
  const { t } = useT();
  const [native, setNative] = useState(true);
  const [jpeg, setJpeg] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setNative(true);
    setJpeg(null);
    setFailed(false);
  }, [file]);
  useEffect(() => {
    if (native) return;
    let alive = true;
    const worker = new Worker(new URL("./heic.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ blob?: Blob; error?: string }>) => {
      if (!alive) return;
      if (e.data.blob) setJpeg(e.data.blob);
      else setFailed(true);
      worker.terminate();
    };
    worker.onerror = () => alive && setFailed(true);
    file.arrayBuffer().then((b) => worker.postMessage(b, [b]));
    return () => {
      alive = false;
      worker.terminate();
    };
  }, [native, file]);

  if (native) return <ImageView blob={file} name={file.name} onError={() => setNative(false)} />;
  if (failed)
    return (
      <Center>
        <ImageOff className="size-12 text-subtle" />
        <p className="text-[14.5px] text-muted">{t("viewer.previewFailed")}</p>
        {fallback}
      </Center>
    );
  if (!jpeg)
    return (
      <Center>
        <Spinner />
        <p className="text-[13.5px] text-muted">{t("viewer.converting")}</p>
      </Center>
    );
  return <ImageView blob={jpeg} name={file.name} />;
}

function MediaView({ file, audio, fallback }: { file: File; audio: boolean; fallback: ReactNode }) {
  const url = useBlobUrl(file);
  const [failed, setFailed] = useState(false);
  if (failed) return <NoPreview fallback={fallback} failed />;
  if (!url) return <Center><Spinner /></Center>;
  return audio ? (
    <Center>
      <audio src={url} controls className="w-full max-w-md" onError={() => setFailed(true)} />
    </Center>
  ) : (
    <div className="flex h-full items-center justify-center bg-black">
      <video src={url} controls playsInline className="max-h-full max-w-full" onError={() => setFailed(true)} />
    </div>
  );
}

// ---- Text, code, CSV, HTML, Markdown -----------------------------------------------------------------------------

function TextKinds({
  k,
  file,
  scale,
  wrap,
  source,
  fallback,
}: {
  k: FileKind;
  file: File;
  scale: number;
  wrap: boolean;
  source: boolean;
  fallback: ReactNode;
}) {
  const { t } = useT();
  const loaded = useLoaded(async () => {
    const bytes = new Uint8Array(await file.slice(0, TEXT_LIMIT).arrayBuffer());
    let text = decodeText(bytes).replace(/\r?\n$/, "");
    // Minified JSON in one long line: show it indented.
    if (k.kind === "code" && k.lang === "json" && file.size <= TEXT_LIMIT && !text.slice(0, 4000).includes("\n")) {
      try {
        text = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* not valid JSON – show as it is */
      }
    }
    return { text, cut: file.size > TEXT_LIMIT };
  }, [file]);
  const [remote, setRemote] = useState(false);
  const md = useLoaded(async () => {
    if (k.kind !== "markdown" || !loaded || loaded instanceof Error) return "";
    const { marked } = await import("marked");
    return await marked.parse(loaded.text, { gfm: true, breaks: false });
  }, [k.kind, loaded]);

  if (loaded instanceof Error) return <NoPreview fallback={fallback} failed />;
  if (!loaded) return <Center><Spinner /></Center>;
  const note = loaded.cut && <div className="shrink-0 border-b border-line bg-surface-2 px-4 py-2 text-[13px] text-muted">{t("viewer.truncatedText")}</div>;

  let body: ReactNode;
  if (k.kind === "csv") body = <TableView sheets={[{ ...parseCsv(loaded.text, k.sep), name: file.name }]} scale={scale} />;
  else if (k.kind === "html" && !source) {
    const html = cleanHtml(loaded.text);
    const hasRemote = /<img[^>]+src=["']?https?:|url\(\s*["']?https?:/i.test(html);
    body = (
      <div className="flex h-full flex-col">
        {hasRemote && !remote && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-surface-2 px-4 py-2 text-[13px] text-muted">
            <span>{t("viewer.remoteBlocked")}</span>
            <button className="font-semibold text-accent" onClick={() => setRemote(true)}>{t("viewer.loadRemote")}</button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          <SandboxFrame html={html} title={file.name} paper={false} scale={scale} allowRemote={remote} />
        </div>
      </div>
    );
  } else if (k.kind === "markdown" && !source) {
    body = md instanceof Error ? <CodeView text={loaded.text} lang="markdown" wrap={wrap} scale={scale} /> : md === null ? <Center><Spinner /></Center> : <SandboxFrame html={md} title={file.name} scale={scale} />;
  } else {
    const lang = k.kind === "code" ? k.lang : k.kind === "html" ? "xml" : k.kind === "markdown" ? "markdown" : undefined;
    body = <CodeView text={loaded.text} lang={lang} wrap={wrap} scale={scale} />;
  }
  return (
    <div className="flex h-full flex-col">
      {note}
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}

/** Scripts can't run in the frame anyway; this also drops meta refresh/base, which would navigate or redirect it. */
function cleanHtml(html: string) {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "");
}

// ---- Office ------------------------------------------------------------------------------------------------------

function DocView({ file, odt, scale, fallback }: { file: File; odt: boolean; scale: number; fallback: ReactNode }) {
  const html = useLoaded(async () => {
    if (tooBig(file)) throw new Error("too big");
    const buf = await file.arrayBuffer();
    if (odt) {
      const { readOdt, unzip } = await import("./office");
      return readOdt(unzip(new Uint8Array(buf)));
    }
    const { default: mammoth } = await import("mammoth/mammoth.browser.min.js");
    const r = await mammoth.convertToHtml({ arrayBuffer: buf }, { includeDefaultStyleMap: true });
    return r.value;
  }, [file, odt]);
  if (html instanceof Error) return <NoPreview fallback={fallback} failed />;
  if (html === null) return <Center><Spinner /></Center>;
  return <SandboxFrame html={html} title={file.name} scale={scale} />;
}

function SheetView({ file, ods, scale, fallback }: { file: File; ods: boolean; scale: number; fallback: ReactNode }) {
  const { locale } = useT();
  const sheets = useLoaded<Sheet[]>(async () => {
    if (tooBig(file)) throw new Error("too big");
    const { readOds, readXlsx, unzip } = await import("./office");
    const z = unzip(new Uint8Array(await file.arrayBuffer()));
    return ods ? readOds(z, locale) : readXlsx(z, locale);
  }, [file, ods, locale]);
  if (sheets instanceof Error) return <NoPreview fallback={fallback} failed />;
  if (sheets === null) return <Center><Spinner /></Center>;
  return <TableView sheets={sheets} scale={scale} />;
}

function SlidesView({ file, odp, scale, fallback }: { file: File; odp: boolean; scale: number; fallback: ReactNode }) {
  const { t } = useT();
  const slides = useLoaded<Slide[]>(async () => {
    if (tooBig(file)) throw new Error("too big");
    const { readOdp, readPptx, unzip } = await import("./office");
    const z = unzip(new Uint8Array(await file.arrayBuffer()));
    return odp ? readOdp(z) : readPptx(z);
  }, [file, odp]);
  if (slides instanceof Error) return <NoPreview fallback={fallback} failed />;
  if (slides === null) return <Center><Spinner /></Center>;
  if (!slides.length) return <NoPreview fallback={fallback} failed />;
  return (
    <div className="h-full overflow-auto bg-surface-2 px-3 py-4 pb-20" style={{ fontSize: `${15 * scale}px` }}>
      <p className="mx-auto mb-3 max-w-3xl text-center text-[12.5px] text-subtle">{t("viewer.slidesSimplified")}</p>
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {slides.map((s, i) => (
          <section key={i} className="rounded-2xl border border-line bg-surface p-5 shadow-sm sm:p-7">
            <div className="mb-2 text-[0.75em] font-semibold tracking-wide text-subtle uppercase">{t("viewer.slide", { n: i + 1 })}</div>
            <div className="flex flex-col gap-3">
              {s.items.map((it, j) =>
                it.type === "image" ? (
                  <img key={j} src={it.src} alt="" className="max-h-[60vh] self-center rounded-lg object-contain" />
                ) : it.type === "table" ? (
                  <div key={j} className="overflow-x-auto">
                    <table className="border-collapse text-[0.85em]">
                      <tbody>
                        {it.rows.map((r, ri) => (
                          <tr key={ri}>{r.map((c, ci) => <td key={ci} className="border border-line px-2 py-1 align-top whitespace-pre-wrap">{c}</td>)}</tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div key={j} className={it.type === "title" ? "text-[1.45em] leading-tight font-bold" : "leading-relaxed"}>
                    {it.lines.map((l, li) => (
                      <p key={li} className="whitespace-pre-wrap" style={{ paddingLeft: it.type === "text" && l.level ? `${l.level * 1.2}em` : undefined }}>
                        {it.type === "text" && it.lines.length > 1 && <span className="mr-2 text-subtle">•</span>}
                        {l.text}
                      </p>
                    ))}
                  </div>
                ),
              )}
              {s.items.length === 0 && <p className="text-muted">{t("viewer.emptySlide")}</p>}
            </div>
            {s.notes && (
              <div className="mt-4 border-t border-line pt-3 text-[0.85em] whitespace-pre-wrap text-muted">
                <span className="font-semibold">{t("viewer.notes")}: </span>
                {s.notes}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

// ---- Mail inside a mail, ZIP -------------------------------------------------------------------------------------

function EmlView({ file, scale, fallback, onOpen }: { file: File; scale: number; fallback: ReactNode; onOpen: (f: InnerFile) => void }) {
  const { t, locale } = useT();
  const mail = useLoaded(async () => {
    const { default: PostalMime } = await import("postal-mime");
    return PostalMime.parse(await file.arrayBuffer(), { attachmentEncoding: "arraybuffer" });
  }, [file]);
  if (mail instanceof Error) return <NoPreview fallback={fallback} failed />;
  if (!mail) return <Center><Spinner /></Center>;

  const who = (a?: { name?: string; address?: string } | null) => (a ? (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? "")) : "");
  const list = (l?: { name?: string; address?: string }[]) => (l ?? []).map(who).join(", ");
  // Inline pictures (cid:) become data: URLs so they show inside the sandbox.
  let html = mail.html ? cleanHtml(mail.html) : `<pre style="white-space:pre-wrap;font:inherit">${esc(mail.text ?? "")}</pre>`;
  const files = mail.attachments.filter((a) => {
    if (!a.contentId || !mail.html) return true;
    const cid = a.contentId.replace(/^<|>$/g, "");
    if (!html.includes(`cid:${cid}`)) return true;
    const bytes = new Uint8Array(a.content as ArrayBuffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    html = html.split(`cid:${cid}`).join(`data:${a.mimeType};base64,${btoa(bin)}`);
    return false;
  });
  const date = mail.date ? new Date(mail.date) : null;

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 border-b border-line bg-surface px-4 py-3 text-[13.5px]" style={{ fontSize: `${13.5 * scale}px` }}>
        <div className="mb-1 text-[1.15em] font-semibold">{mail.subject || t("mail.noSubject")}</div>
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted">
          <span>{t("viewer.from")}</span><span className="truncate text-fg">{who(mail.from)}</span>
          {mail.to?.length ? <><span>{t("viewer.to")}</span><span className="truncate">{list(mail.to)}</span></> : null}
          {mail.cc?.length ? <><span>Cc</span><span className="truncate">{list(mail.cc)}</span></> : null}
          {date && !Number.isNaN(date.getTime()) && <><span>{t("viewer.date")}</span><span>{date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}</span></>}
        </div>
        {files.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {files.map((a, i) => (
              <button
                key={i}
                onClick={() => {
                  const name = a.filename || `${t("viewer.attachment")} ${i + 1}`;
                  onOpen({ blob: new Blob([a.content as ArrayBuffer], { type: a.mimeType }), name, type: a.mimeType || mimeFor(name) });
                }}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-surface-2 px-2.5 py-1 text-[13px] font-semibold text-accent hover:bg-accent-soft"
              >
                <Paperclip className="size-3.5 shrink-0" />
                <span className="truncate">{a.filename || `${t("viewer.attachment")} ${i + 1}`}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <SandboxFrame html={html} title={mail.subject ?? file.name} paper={!mail.html} scale={scale} />
      </div>
    </div>
  );
}

interface ZipEntry {
  path: string;
  size: number;
  packed: number;
}

function ZipView({ file, scale, fallback, onOpen }: { file: File; scale: number; fallback: ReactNode; onOpen: (f: InnerFile) => void }) {
  const { t, locale } = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const data = useLoaded(async () => {
    if (tooBig(file)) throw new Error("too big");
    const { unzipSync } = await import("fflate");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const entries: ZipEntry[] = [];
    // filter → false: read the directory only, unpack nothing yet.
    unzipSync(bytes, {
      filter: (f) => {
        entries.push({ path: f.name, size: f.originalSize, packed: f.size });
        return false;
      },
    });
    const kept = entries.filter((e) => !e.path.startsWith("__MACOSX/") && !e.path.endsWith(".DS_Store"));
    // Many ZIPs have no entries for their folders – add them so the tree reads right.
    const have = new Set(kept.map((e) => e.path));
    for (const e of [...kept]) {
      const parts = e.path.replace(/\/$/, "").split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = `${parts.slice(0, i).join("/")}/`;
        if (!have.has(dir)) {
          have.add(dir);
          kept.push({ path: dir, size: 0, packed: 0 });
        }
      }
    }
    return { bytes, entries: kept.sort((a, b) => a.path.localeCompare(b.path, locale)) };
  }, [file, locale]);
  if (data instanceof Error) return <NoPreview fallback={fallback} failed />;
  if (!data) return <Center><Spinner /></Center>;

  const open = async (e: ZipEntry) => {
    setBusy(e.path);
    try {
      const { unzipSync } = await import("fflate");
      const out = unzipSync(data.bytes, { filter: (f) => f.name === e.path });
      const name = e.path.split("/").pop() || e.path;
      const bytes = out[e.path];
      if (bytes) onOpen({ blob: new Blob([bytes.slice().buffer]), name, type: mimeFor(name) });
    } finally {
      setBusy(null);
    }
  };
  const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const total = data.entries.reduce((s, e) => s + e.size, 0);

  return (
    <div className="h-full overflow-auto bg-surface pb-20" style={{ fontSize: `${14 * scale}px` }}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-[0.9em] text-muted">
        <Archive className="size-4" />
        {t("viewer.zipSummary", { n: data.entries.filter((e) => !e.path.endsWith("/")).length, size: size(total) })}
      </div>
      <ul className="divide-y divide-line">
        {data.entries.map((e) => {
          const dir = e.path.endsWith("/");
          const parts = e.path.replace(/\/$/, "").split("/");
          return (
            <li key={e.path}>
              <button
                disabled={dir || busy !== null}
                onClick={() => void open(e)}
                className="flex w-full items-center gap-2.5 px-4 py-2 text-left enabled:hover:bg-surface-2"
                style={{ paddingLeft: `${1 + (parts.length - 1) * 1.1}em` }}
              >
                {dir ? <Folder className="size-[1.1em] shrink-0 text-accent" /> : <FileIcon className="size-[1.1em] shrink-0 text-subtle" />}
                <span className={cn("min-w-0 flex-1 truncate", dir && "font-semibold")}>{parts[parts.length - 1]}</span>
                {busy === e.path ? <Spinner className="size-4" /> : !dir && <span className="shrink-0 text-[0.85em] text-subtle tabular-nums">{size(e.size)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
