/**
 * Which viewer shows a file. Attachments often come as application/octet-stream, so the file name decides first and
 * the MIME type only helps when the name says nothing. Files that match nothing are sniffed: if they look like
 * text, they are shown as text.
 */
export type FileKind =
  | { kind: "pdf" }
  | { kind: "image" }
  | { kind: "heic" }
  | { kind: "video" }
  | { kind: "audio" }
  | { kind: "docx" }
  | { kind: "xlsx" }
  | { kind: "pptx" }
  | { kind: "odt" }
  | { kind: "ods" }
  | { kind: "odp" }
  | { kind: "csv"; sep?: string }
  | { kind: "html" }
  | { kind: "markdown" }
  | { kind: "eml" }
  | { kind: "zip" }
  | { kind: "code"; lang: string }
  | { kind: "text" }
  /** Old binary Office files (.doc/.xls/.ppt) and everything else: no preview, but the file can be shared. */
  | { kind: "legacyOffice" }
  | { kind: "other" };

const ext = (name: string) => {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile") return "makefile";
  if (base.startsWith(".env")) return "env";
  const i = base.lastIndexOf(".");
  return i > 0 || (i === 0 && base.length > 1) ? base.slice(i + 1) : "";
};

/** File extension → highlight.js language. */
const CODE: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  json: "json", jsonc: "json", json5: "json", webmanifest: "json", geojson: "json", ipynb: "json",
  py: "python", pyw: "python", rb: "ruby", php: "php", java: "java", kt: "kotlin", kts: "kotlin",
  swift: "swift", go: "go", rs: "rust", c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  cs: "csharp", m: "objectivec", mm: "objectivec", scala: "scala", dart: "dart", lua: "lua", pl: "perl", pm: "perl",
  r: "r", sh: "bash", bash: "bash", zsh: "bash", fish: "bash", command: "bash", ps1: "powershell", psm1: "powershell",
  bat: "dos", cmd: "dos", sql: "sql", yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini",
  properties: "properties", env: "bash", xml: "xml", xsd: "xml", xsl: "xml", plist: "xml", svg: "xml", vue: "xml",
  svelte: "xml", css: "css", scss: "scss", sass: "scss", less: "less", graphql: "graphql", gql: "graphql",
  dockerfile: "dockerfile", makefile: "makefile", mk: "makefile", gradle: "groovy", groovy: "groovy",
  diff: "diff", patch: "diff", tex: "latex", nginx: "nginx", vb: "vbnet", vbs: "vbscript", ex: "elixir", exs: "elixir",
  erl: "erlang", hs: "haskell", clj: "clojure", fs: "fsharp", jl: "julia", nim: "nim", zig: "zig",
  ics: "plaintext", ical: "plaintext", vcf: "plaintext", vcard: "plaintext", srt: "plaintext", vtt: "plaintext",
};

const TEXT = new Set(["txt", "text", "log", "out", "nfo", "readme", "me", "asc", "gitignore", "gitattributes", "editorconfig", "lst"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "jfif", "pjpeg", "gif", "webp", "avif", "bmp", "ico", "apng"]);
const VIDEO = new Set(["mp4", "m4v", "mov", "webm", "ogv"]);
const AUDIO = new Set(["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac", "weba", "caf"]);

export function fileKind(name: string, type = ""): FileKind {
  const e = ext(name);
  const t = type.toLowerCase().split(";")[0].trim();
  switch (e) {
    case "pdf": return { kind: "pdf" };
    case "heic": case "heif": case "hif": return { kind: "heic" };
    case "docx": case "docm": case "dotx": case "dotm": return { kind: "docx" };
    case "xlsx": case "xlsm": case "xltx": case "xltm": return { kind: "xlsx" };
    case "pptx": case "pptm": case "ppsx": case "ppsm": case "potx": return { kind: "pptx" };
    case "odt": case "ott": return { kind: "odt" };
    case "ods": case "ots": return { kind: "ods" };
    case "odp": case "otp": return { kind: "odp" };
    case "doc": case "dot": case "xls": case "xlt": case "ppt": case "pps": case "rtf": case "pages": case "numbers": case "key":
      return { kind: "legacyOffice" };
    case "csv": return { kind: "csv" };
    case "tsv": case "tab": return { kind: "csv", sep: "\t" };
    case "html": case "htm": case "xhtml": case "mht": return { kind: "html" };
    case "md": case "markdown": case "mdown": case "mkd": return { kind: "markdown" };
    case "eml": case "mbox": return { kind: "eml" };
    case "zip": return { kind: "zip" };
  }
  if (e === "svg") return { kind: "image" };
  if (IMAGE.has(e)) return { kind: "image" };
  if (VIDEO.has(e)) return { kind: "video" };
  if (AUDIO.has(e)) return { kind: "audio" };
  if (CODE[e]) return CODE[e] === "plaintext" ? { kind: "text" } : { kind: "code", lang: CODE[e] };
  if (TEXT.has(e)) return { kind: "text" };

  // The name said nothing – go by the MIME type.
  if (t === "application/pdf") return { kind: "pdf" };
  if (t === "image/heic" || t === "image/heif" || t === "image/heic-sequence") return { kind: "heic" };
  if (t.startsWith("image/")) return { kind: "image" };
  if (t.startsWith("video/")) return { kind: "video" };
  if (t.startsWith("audio/")) return { kind: "audio" };
  if (t === "message/rfc822") return { kind: "eml" };
  if (t === "text/html") return { kind: "html" };
  if (t === "text/markdown") return { kind: "markdown" };
  if (t === "text/csv") return { kind: "csv" };
  if (t === "application/zip" || t === "application/x-zip-compressed") return { kind: "zip" };
  if (t.includes("wordprocessingml")) return { kind: "docx" };
  if (t.includes("spreadsheetml")) return { kind: "xlsx" };
  if (t.includes("presentationml")) return { kind: "pptx" };
  if (t === "application/vnd.oasis.opendocument.text") return { kind: "odt" };
  if (t === "application/vnd.oasis.opendocument.spreadsheet") return { kind: "ods" };
  if (t === "application/vnd.oasis.opendocument.presentation") return { kind: "odp" };
  if (t === "application/msword" || t === "application/vnd.ms-excel" || t === "application/vnd.ms-powerpoint" || t === "application/rtf")
    return { kind: "legacyOffice" };
  if (t === "application/json") return { kind: "code", lang: "json" };
  if (t === "application/xml" || t === "text/xml") return { kind: "code", lang: "xml" };
  if (t === "application/javascript" || t === "text/javascript") return { kind: "code", lang: "javascript" };
  if (t.startsWith("text/")) return { kind: "text" };
  return { kind: "other" };
}

/** Kinds that need the file's text. */
export const isTextKind = (k: FileKind) => ["text", "code", "csv", "html", "markdown"].includes(k.kind);

/** First bytes look like text (no NUL bytes, decodes as UTF-8 or is mostly printable)? Used for unknown files. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.length === 0) return false;
  let odd = 0;
  for (const b of head) {
    if (b === 0) return false;
    if (b < 9 || (b > 13 && b < 32)) odd++;
  }
  return odd / head.length < 0.02;
}

/** UTF-8 if it decodes cleanly (BOM removed), else Windows-1252 – the usual case for old text files. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Guess a MIME type from the name, for files taken out of ZIPs and mails. */
export function mimeFor(name: string): string {
  const e = ext(name);
  const map: Record<string, string> = {
    pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    svg: "image/svg+xml", heic: "image/heic", heif: "image/heif", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg",
    m4a: "audio/mp4", wav: "audio/wav", txt: "text/plain", html: "text/html", htm: "text/html", csv: "text/csv",
    json: "application/json", xml: "application/xml", zip: "application/zip", eml: "message/rfc822",
  };
  return map[e] ?? "application/octet-stream";
}
