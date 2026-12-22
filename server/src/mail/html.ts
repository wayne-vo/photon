// Showing HTML mails safely: in the browser they run in an iframe without scripts (sandbox) with their own CSP.
// Here: dangerous parts go, embedded pictures (cid:) point at our own URLs, remote pictures go through our own proxy
// (hides IP address and reading time, like Apple's Mail Privacy Protection), tracking pixels are removed.
import { Parser } from "htmlparser2";
import { safeFetch } from "./safeFetch.js";
import { htmlToText } from "./text.js";

export { isPrivate } from "./safeFetch.js";

const TRACKER =
  /(^|\.)(list-manage\.com|mailchimp\.com|sendgrid\.net|mandrillapp\.com|mailgun\.org|hubspot(email)?\.(com|net)|exacttarget\.com|cmail\d*\.com|createsend\d*\.com|mailjet\.com|sendinblue\.com|brevo\.com|newsletter2go\.com|rapidmail\.de|cleverreach\.com|klaviyo\.com|mixpanel\.com|google-analytics\.com|doubleclick\.net|mailtrack\.io|pixel\.)/i;

export interface Prepared {
  html: string;
  styles: string;
  /** Remote pictures that were not loaded (images off). */
  blocked: number;
  /** Tracking pixels and tracker pictures that were removed. */
  trackers: number;
  /** Links whose visible text names another site than the one they lead to. */
  misleading: { shown: string; target: string }[];
}

const SECOND_LEVEL = /^(co|com|net|org|gov|ac|edu)\.[a-z]{2}$/;
/** "login.paypal.com" → "paypal.com", "shop.example.co.uk" → "example.co.uk". */
export function baseDomain(host: string) {
  const parts = host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const last2 = parts.slice(-2).join(".");
  return SECOND_LEVEL.test(last2) ? parts.slice(-3).join(".") : last2;
}
function hostOf(u: string) {
  try {
    const x = new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`);
    return /^https?:$/.test(x.protocol) ? x.hostname : null;
  } catch {
    return null;
  }
}

/** Elements that go with everything inside them. */
const DROP = new Set(["script", "iframe", "object", "embed", "applet", "frame", "frameset", "form", "noscript", "template", "svg", "math", "title"]);
/** Elements that go while their text stays. */
const UNWRAP = new Set(["html", "head", "body", "input", "button", "select", "option", "optgroup", "textarea", "link", "meta", "base"]);
/** What may stand in <head>; anything else means the head was never closed. */
const HEAD_ONLY = new Set(["style", "title", "meta", "link", "base", "script", "noscript"]);
const VOID = new Set(["area", "br", "col", "hr", "img", "source", "track", "wbr"]);
const LINK_LIKE = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i;
/** Real mails nest a few dozen levels deep. Beyond this somebody is trying to keep the server busy. */
const MAX_DEPTH = 1500;

const escText = (s: string) => s.replace(/[&<>\u00a0]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&nbsp;"));
const escAttr = (s: string) => s.replace(/[&"<>]/g, (c) => (c === "&" ? "&amp;" : c === '"' ? "&quot;" : c === "<" ? "&lt;" : "&gt;"));
/** javascript:, data: and friends, also with blanks or control characters hidden inside. */
const badScheme = (u: string) => /^(javascript|vbscript|data|file|blob):/i.test(u.replace(/[\u0000-\u0020\u007f-\u00a0]/g, ""));

/**
 * Works through the mail once with a real HTML parser. (It used to be a chain of regular expressions; those could be
 * tricked with half-open tags, and a small crafted mail kept the server busy for minutes.)
 */
export function prepareHtml(html: string, o: { id: number; inline: { cid: string; part: string }[]; images: boolean }): Prepared {
  let blocked = 0;
  let trackers = 0;
  const cid = new Map(o.inline.map((a) => [a.cid, a.part]));
  const rewrite = (raw: string) => {
    let u = raw.trim();
    if (/^cid:/i.test(u)) {
      let id = u.slice(4);
      try {
        id = decodeURIComponent(id);
      } catch {
        /* a stray % */
      }
      const p = cid.get(id.replace(/[<>]/g, ""));
      return p ? `/api/mail/messages/${o.id}/parts/${encodeURIComponent(p)}?inline=1` : "";
    }
    if (/^data:image\//i.test(u)) return u;
    if (/^(https?:)?\/\//i.test(u)) {
      if (u.startsWith("//")) u = "https:" + u;
      try {
        if (TRACKER.test(new URL(u).hostname)) {
          trackers++;
          return "";
        }
      } catch {
        return "";
      }
      if (!o.images) {
        blocked++;
        return "";
      }
      return `/api/mail/image?u=${encodeURIComponent(u)}`;
    }
    return "";
  };
  const rewriteCss = (css: string) =>
    css.replace(/url\(([^()"']*|\s*"[^"\n]*"\s*|\s*'[^'\n]*'\s*)\)/gi, (_m, inner: string) => {
      const n = rewrite(inner.trim().replace(/^["']|["']$/g, ""));
      return n ? `url("${n.replace(/"/g, "%22")}")` : "none";
    });

  const out: string[] = [];
  const styles: string[] = [];
  const misleading: Prepared["misleading"] = [];
  /** Name of the element being dropped and how many of the same name are open inside it. */
  let dropping: { name: string; depth: number } | null = null;
  let inHead = false;
  let inStyle = false;
  let depth = 0;
  let tooDeep = false;
  let link: { at: number; href: string; text: string } | null = null;

  const attributes = (name: string, a: Record<string, string>) => {
    let s = "";
    for (const [k, v] of Object.entries(a)) {
      if (!/^[a-z_][\w:.-]*$/i.test(k) || /^on/i.test(k)) continue;
      switch (k) {
        case "srcset":
        case "srcdoc":
        case "action":
        case "formaction":
        case "ping":
        case "target":
        case "rel":
          continue;
        case "href":
        case "xlink:href":
          s += ` ${k}="${badScheme(v) ? "#" : escAttr(v)}"`;
          continue;
        case "src":
        case "poster":
        case "background": {
          const n = rewrite(v);
          if (n) s += ` ${k}="${escAttr(n)}"`;
          continue;
        }
        case "style":
          s += ` style="${escAttr(rewriteCss(v))}"`;
          continue;
        default:
          s += ` ${k}="${escAttr(v)}"`;
      }
    }
    return name === "a" || name === "area" ? ` rel="noopener noreferrer" target="_blank"${s}` : s;
  };

  const closeLink = () => {
    const l = link;
    link = null;
    if (!l) return;
    // Links that show one address but lead to another (a classic phishing trick) get marked.
    const text = l.text.trim();
    if (!l.href || text.length > 500 || !LINK_LIKE.test(text)) return;
    const shown = hostOf(text);
    const target = hostOf(l.href);
    if (!shown || !target || baseDomain(shown) === baseDomain(target)) return;
    if (misleading.length < 10) misleading.push({ shown, target });
    out[l.at] = out[l.at].replace(/^<a/, `<a data-photon-warn="1" title="→ ${escAttr(target)}"`).replace(/( title="→ [^"]*".*?) title="[^"]*"/, "$1");
  };

  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (++depth > MAX_DEPTH) {
          tooDeep = true;
          parser.pause();
          return;
        }
        if (dropping) {
          if (dropping.name === name) dropping.depth++;
          return;
        }
        if (inHead && !HEAD_ONLY.has(name)) inHead = false;
        if (name === "head") inHead = true;
        if (DROP.has(name)) {
          dropping = { name, depth: 1 };
          return;
        }
        if (name === "style") {
          inStyle = true;
          styles.push("");
          return;
        }
        // Something odd between the angle brackets (e.g. "<o:p>" is fine, "<a<b>" is not).
        if (UNWRAP.has(name) || !/^[a-z][\w:.-]*$/.test(name)) return;
        if (name === "img") {
          const tiny = (v?: string) => v === "1" || v === "0";
          if (tiny(attribs.width) && tiny(attribs.height) && !/^\s*cid:/i.test(attribs.src ?? "")) {
            trackers++;
            return;
          }
          const { src, ...rest } = attribs;
          const n = rewrite(src ?? "");
          out.push(`<img src="${escAttr(n)}"${n ? "" : ' data-gone="1"'}${attributes(name, rest)}>`);
          return;
        }
        if (name === "a") {
          closeLink();
          link = { at: out.length, href: attribs.href ?? "", text: "" };
        }
        out.push(`<${name}${attributes(name, attribs)}>`);
      },
      ontext(text) {
        if (tooDeep) return;
        if (inStyle) styles[styles.length - 1] += text;
        else if (!dropping && !(inHead && !text.trim())) {
          if (link) link.text += text;
          out.push(escText(text));
        }
      },
      onclosetag(name) {
        depth--;
        if (tooDeep) return;
        if (dropping) {
          if (dropping.name === name && --dropping.depth === 0) dropping = null;
          return;
        }
        if (name === "head") inHead = false;
        if (name === "style") inStyle = false;
        if (name === "style" || UNWRAP.has(name) || VOID.has(name) || !/^[a-z][\w:.-]*$/.test(name)) return;
        if (name === "a") closeLink();
        out.push(`</${name}>`);
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  // In pieces, so a pause takes effect soon.
  const source = String(html || "");
  for (let i = 0; i < source.length && !tooDeep; i += 65536) parser.write(source.slice(i, i + 65536));
  if (tooDeep) return { html: `<p>${escText(htmlToText(source)).replace(/\n/g, "<br>")}</p>`, styles: "", blocked, trackers, misleading: [] };
  parser.end();
  closeLink();

  // Remote fonts and style sheets are never loaded.
  const css = styles.map((s) => rewriteCss(s.replace(/@import[^;]*;?/gi, "").replace(/@font-face\s*\{[^{}]*\}/gi, ""))).join("\n");
  const warnStyle = misleading.length ? "\na[data-photon-warn]{outline:2px solid #e5484d !important;outline-offset:2px;border-radius:2px}" : "";
  return { html: out.join(""), styles: css + warnStyle, blocked, trackers, misleading };
}

/** Image proxy: only public addresses, only images (no SVG), at most 8 MB, no cookies or referrer. */
export async function fetchImage(url: string) {
  const r = await safeFetch(url, {
    maxBytes: 8 * 1024 * 1024,
    redirects: 3,
    headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", accept: "image/*" },
  });
  if (r.status < 200 || r.status >= 300 || !/^image\//i.test(r.type) || /svg/i.test(r.type)) throw Object.assign(new Error("not_an_image"), { status: 404 });
  return { type: r.type, data: r.data };
}

/** One-click unsubscribe (RFC 8058): POST to the list's https address, only to public hosts. */
export async function oneClickUnsubscribe(url: string) {
  const body = "List-Unsubscribe=One-Click";
  const r = await safeFetch(url, {
    method: "POST",
    httpsOnly: true,
    timeoutMs: 15_000,
    maxBytes: 1024 * 1024,
    headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(body.length) },
    body,
  });
  return r.status > 0 && r.status < 400;
}
