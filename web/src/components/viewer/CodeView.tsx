import { useEffect, useMemo, useState } from "react";
import { esc } from "./SandboxFrame";

/** Bigger files are shown without colours (highlighting would freeze the phone). */
const HIGHLIGHT_LIMIT = 400_000;

type Hljs = typeof import("highlight.js").default;
let hljsPromise: Promise<Hljs> | null = null;
function loadHljs() {
  hljsPromise ??= (async () => {
    const [{ default: hljs }, dockerfile, powershell, dos, nginx, groovy, vbnet, vbscript, elixir, erlang, haskell, clojure, fsharp, julia, latex, properties] =
      await Promise.all([
        import("highlight.js/lib/common"),
        import("highlight.js/lib/languages/dockerfile"),
        import("highlight.js/lib/languages/powershell"),
        import("highlight.js/lib/languages/dos"),
        import("highlight.js/lib/languages/nginx"),
        import("highlight.js/lib/languages/groovy"),
        import("highlight.js/lib/languages/vbnet"),
        import("highlight.js/lib/languages/vbscript"),
        import("highlight.js/lib/languages/elixir"),
        import("highlight.js/lib/languages/erlang"),
        import("highlight.js/lib/languages/haskell"),
        import("highlight.js/lib/languages/clojure"),
        import("highlight.js/lib/languages/fsharp"),
        import("highlight.js/lib/languages/julia"),
        import("highlight.js/lib/languages/latex"),
        import("highlight.js/lib/languages/properties"),
      ]);
    const extra = { dockerfile, powershell, dos, nginx, groovy, vbnet, vbscript, elixir, erlang, haskell, clojure, fsharp, julia, latex, properties };
    for (const [name, mod] of Object.entries(extra)) if (!hljs.getLanguage(name)) hljs.registerLanguage(name, mod.default);
    return hljs;
  })();
  return hljsPromise;
}

/**
 * Text and source code: line numbers, optional colours (highlight.js, loaded only when needed), wrapping switchable.
 * The page has a fixed scale, so the size comes from `scale` (− / + in the viewer).
 */
export function CodeView({ text, lang, wrap, scale = 1 }: { text: string; lang?: string; wrap: boolean; scale?: number }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    setHtml(null);
    if (!lang || text.length > HIGHLIGHT_LIMIT) return;
    let alive = true;
    loadHljs()
      .then((hljs) => {
        if (!alive) return;
        const out = hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value : hljs.highlightAuto(text).value;
        setHtml(out);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [text, lang]);

  // highlight.js output keeps spans open across lines; split into lines and re-open them so every line stands alone.
  const lines = useMemo(() => splitLines(html ?? esc(text)), [html, text]);
  const digits = String(lines.length).length;

  return (
    <div className="code-view h-full overflow-auto bg-surface" style={{ fontSize: `${13 * scale}px` }}>
      <table className="min-w-full border-collapse font-mono leading-[1.6]">
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td
                className="sticky left-0 bg-surface-2 px-3 text-right align-top text-subtle select-none"
                style={{ minWidth: `${digits + 2}ch` }}
              >
                {i + 1}
              </td>
              <td
                className={wrap ? "w-full px-4 whitespace-pre-wrap break-all" : "px-4 whitespace-pre"}
                dangerouslySetInnerHTML={{ __html: l || " " }}
              />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function splitLines(html: string): string[] {
  const out: string[] = [];
  const open: string[] = [];
  for (const raw of html.split("\n")) {
    const prefix = open.join("");
    for (const m of raw.matchAll(/<span[^>]*>|<\/span>/g)) {
      if (m[0] === "</span>") open.pop();
      else open.push(m[0]);
    }
    out.push(prefix + raw + "</span>".repeat(open.length));
  }
  return out;
}
