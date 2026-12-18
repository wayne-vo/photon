import { useEffect, useRef, useState } from "react";
import { openCompose } from "@/lib/compose";
import { handleLinkClicks } from "@/lib/links";

/**
 * An HTML mail in an iframe: no scripts (sandbox without allow-scripts + CSP), links open outside.
 * allow-same-origin is needed so the parent can measure the height and pictures load with our session;
 * without scripts nothing inside can use that.
 * In dark mode light mails are inverted (pictures turned back), unless "original" is chosen.
 */
export function MailFrame({ html, styles, darken }: { html: string; styles: string; darken: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const doc = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'none'; media-src 'self'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base target="_blank">
<style>
html,body{margin:0;padding:0;background:#fff;color:#111;}
html{scrollbar-width:none;}::-webkit-scrollbar{display:none;}
body{font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;padding:4px 2px;overflow-wrap:anywhere;word-break:break-word;}
img{max-width:100%;height:auto;}
img[data-gone]{display:none;}
table{max-width:100%;}
pre{white-space:pre-wrap;}
blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:3px solid #bfdbfe;color:#555;}
a{color:#1d4ed8;}
${darken ? "html{filter:invert(1) hue-rotate(180deg);background:#fff;} img,video,picture,[background],[style*='background-image']{filter:invert(1) hue-rotate(180deg);}" : ""}
</style>
<style>${styles.replace(/<\/style/gi, "")}</style></head><body>${html}</body></html>`;

  useEffect(() => {
    const f = ref.current;
    if (!f) return;
    let ro: ResizeObserver | null = null;
    const measure = () => {
      const d = f.contentDocument;
      if (!d?.body) return;
      setHeight(Math.max(60, Math.ceil(d.documentElement.scrollHeight)));
    };
    const onLoad = () => {
      measure();
      const d = f.contentDocument;
      if (d?.body && "ResizeObserver" in window) {
        ro = new ResizeObserver(measure);
        ro.observe(d.body);
      }
      // mailto: links open Photon's own composer.
      d?.addEventListener("click", (ev) => {
        const a = (ev.target as Element | null)?.closest?.("a[href^='mailto:' i]") as HTMLAnchorElement | null;
        if (!a) return;
        ev.preventDefault();
        try {
          const u = new URL(a.href);
          const to = decodeURIComponent(u.pathname).split(",").filter(Boolean).map((address) => ({ name: "", address: address.trim().toLowerCase() }));
          openCompose({ to, subject: u.searchParams.get("subject") ?? "", html: (u.searchParams.get("body") ?? "").replace(/</g, "&lt;").replace(/\n/g, "<br>") });
        } catch {
          /* malformed link */
        }
      });
      // Web links go to the browser chosen in Mail settings (iPhone/iPad).
      if (d) handleLinkClicks(d);
      // Pictures change the height while they arrive.
      d?.querySelectorAll("img").forEach((img) => img.addEventListener("load", measure));
    };
    f.addEventListener("load", onLoad);
    return () => {
      f.removeEventListener("load", onLoad);
      ro?.disconnect();
    };
  }, [doc]);

  return (
    <iframe
      ref={ref}
      title="mail"
      srcDoc={doc}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className="block w-full rounded-xl border-0"
      style={{ height, background: darken ? "#111" : "#fff", colorScheme: "light" }}
    />
  );
}

/** Plain-text mails: links clickable, quotes greyed. */
export function TextBody({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  return (
    <div className="text-[15px] leading-relaxed break-words whitespace-pre-wrap">
      {lines.map((l, i) => (
        <div key={i} className={/^\s*>/.test(l) ? "border-l-2 border-accent/40 pl-3 text-muted" : undefined}>
          {linkify(l) || "\u00a0"}
        </div>
      ))}
    </div>
  );
}

function linkify(s: string) {
  const parts = s.split(/(https?:\/\/[^\s<>"]+|[\w.+-]+@[\w-]+\.[\w.-]+)/g);
  return parts.map((p, i) =>
    /^https?:\/\//.test(p) ? (
      <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
        {p}
      </a>
    ) : /@/.test(p) && i % 2 === 1 ? (
      <a key={i} href={`mailto:${p}`} className="text-accent">
        {p}
      </a>
    ) : (
      p
    ),
  );
}
