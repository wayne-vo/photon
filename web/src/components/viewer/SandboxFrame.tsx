import { useMemo } from "react";

/**
 * Shows HTML that came from a file (HTML attachment, Word/OpenDocument converted to HTML, Markdown, a mail inside a
 * mail) in an iframe without scripts, forms or network: sandbox="" plus a CSP that only allows inline styles and
 * data: pictures. Links do nothing; external images stay blocked like in mails.
 */
export function SandboxFrame({
  html,
  title,
  paper = true,
  scale = 1,
  allowRemote = false,
}: {
  html: string;
  title: string;
  /** Document look: white page with margins, readable width (Word, Markdown). Off for HTML files, which bring their own. */
  paper?: boolean;
  scale?: number;
  /** HTML files: allow https pictures (after the user asked for it). */
  allowRemote?: boolean;
}) {
  const doc = useMemo(() => {
    const csp = `default-src 'none'; img-src data:${allowRemote ? " https:" : ""}; media-src data:; style-src 'unsafe-inline'${allowRemote ? " https:" : ""}; font-src data:${allowRemote ? " https:" : ""}`;
    const base = `
      html { zoom: ${scale}; }
      body { margin: 0; overflow-wrap: anywhere; }
      img, video { max-width: 100%; height: auto; }
      table { border-collapse: collapse; }`;
    const page = paper
      ? `
      html { background: #e9ebf2; color-scheme: light; }
      body { font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2430; }
      .page { box-sizing: border-box; background: #fff; max-width: 820px; margin: 16px auto; padding: 44px 52px; border-radius: 6px;
              box-shadow: 0 1px 3px rgba(0,0,0,.12); min-height: calc(100vh - 32px); }
      @media (max-width: 640px) { .page { margin: 0; padding: 22px 18px; border-radius: 0; min-height: 100vh; } }
      h1 { font-size: 1.7em; line-height: 1.25; margin: .6em 0 .4em; } h2 { font-size: 1.35em; margin: 1.1em 0 .4em; }
      h3 { font-size: 1.15em; margin: 1em 0 .3em; } p { margin: .45em 0; }
      td, th { border: 1px solid #cfd3dc; padding: 4px 8px; vertical-align: top; } th { background: #f3f4f8; text-align: left; }
      pre { background: #f3f4f8; padding: 12px 14px; border-radius: 8px; overflow: auto; font-size: 13px; }
      code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; }
      :not(pre) > code { background: #f0f1f5; padding: .1em .35em; border-radius: 4px; }
      blockquote { margin: .8em 0; padding: .1em 1em; border-left: 3px solid #cfd3dc; color: #4a5060; }
      hr { border: 0; border-top: 1px solid #dde0e7; margin: 1.4em 0; }
      a { color: #1d4ed8; }`
      : `html { background: #fff; color-scheme: light; }
         body { margin: 12px; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2430; }`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
      <meta name="viewport" content="width=device-width, initial-scale=1"><style>${base}${page}</style></head>
      <body>${paper ? `<div class="page">${html}</div>` : html}</body></html>`;
  }, [html, paper, scale, allowRemote]);

  return <iframe title={title} srcDoc={doc} sandbox="" referrerPolicy="no-referrer" className="block h-full w-full border-0 bg-white" />;
}

/** Escape text for HTML built by hand. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
