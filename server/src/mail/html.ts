// Showing HTML mails safely: in the browser they run in an iframe without scripts (sandbox) with their own CSP.
// Here: dangerous parts go, embedded pictures (cid:) point at our own URLs, remote pictures go through our own proxy
// (hides IP address and reading time, like Apple's Mail Privacy Protection), tracking pixels are removed.
import dns from "node:dns/promises";
import net from "node:net";

const TRACKER =
  /(^|\.)(list-manage\.com|mailchimp\.com|sendgrid\.net|mandrillapp\.com|mailgun\.org|hubspot(email)?\.(com|net)|exacttarget\.com|cmail\d*\.com|createsend\d*\.com|mailjet\.com|sendinblue\.com|brevo\.com|newsletter2go\.com|rapidmail\.de|cleverreach\.com|klaviyo\.com|mixpanel\.com|google-analytics\.com|doubleclick\.net|mailtrack\.io|pixel\.)/i;
const attr = (tag: string, n: string) => {
  const m = new RegExp(`\\s${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[2] ?? m[3] ?? m[4] ?? "") : null;
};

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
const decodeEntities = (s: string) => s.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)));

export function prepareHtml(html: string, o: { id: number; inline: { cid: string; part: string }[]; images: boolean }): Prepared {
  let blocked = 0;
  let trackers = 0;
  const cid = new Map(o.inline.map((a) => [a.cid, a.part]));
  let h = String(html || "");
  h = h
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|iframe|object|embed|applet|frame|frameset|form|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|iframe|object|embed|applet|frame|frameset|form|input|button|select|textarea|link|meta|base)\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(href|src|action|background|poster)\s*=\s*("|')?\s*(javascript|vbscript|data:text\/html)[^"'>\s]*\2?/gi, '$1="#"');
  const rewrite = (raw: string) => {
    let u = raw.trim().replace(/&amp;/g, "&");
    if (/^cid:/i.test(u)) {
      const p = cid.get(decodeURIComponent(u.slice(4)).replace(/[<>]/g, ""));
      return p ? `/api/mail/messages/${o.id}/parts/${encodeURIComponent(p)}?inline=1` : "";
    }
    if (/^data:image\//i.test(u)) return u;
    if (/^https?:\/\//i.test(u) || /^\/\//.test(u)) {
      if (/^\/\//.test(u)) u = "https:" + u;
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
  h = h.replace(/<img\b[^>]*>/gi, (tag) => {
    const w = attr(tag, "width");
    const hh = attr(tag, "height");
    const src = attr(tag, "src") || "";
    if ((w === "1" || w === "0") && (hh === "1" || hh === "0") && !/^cid:/i.test(src)) {
      trackers++;
      return "";
    }
    const next = rewrite(src);
    return tag
      .replace(/\s(src|srcset)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/^<img/i, `<img src="${next.replace(/"/g, "&quot;")}"${next ? "" : ' data-gone="1"'}`);
  });
  h = h.replace(/\sbackground\s*=\s*("([^"]*)"|'([^']*)')/gi, (_m, _a, b?: string, c?: string) => {
    const n = rewrite(b ?? c ?? "");
    return n ? ` background="${n}"` : "";
  });
  h = h.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_m, _q, u: string) => {
    const n = rewrite(u);
    return n ? `url("${n}")` : "none";
  });
  // Links that show one address but lead to another (a classic phishing trick) get marked.
  const misleading: Prepared["misleading"] = [];
  h = h.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (all, attrs: string, inner: string) => {
    const href = attr(`<a ${attrs}>`, "href");
    const text = decodeEntities(inner.replace(/<[^>]+>/g, "")).trim();
    if (!href || !/^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(text)) return all;
    const shown = hostOf(text);
    const target = hostOf(decodeEntities(href));
    if (!shown || !target || baseDomain(shown) === baseDomain(target)) return all;
    if (misleading.length < 10) misleading.push({ shown, target });
    return `<a data-photon-warn="1" title="→ ${target.replace(/"/g, "")}"${attrs}>${inner}</a>`;
  });
  h = h.replace(/<a\b/gi, '<a rel="noopener noreferrer" target="_blank"');
  const bodyMatch = /<body[^>]*>([\s\S]*)<\/body>/i.exec(h)?.[1];
  const body = bodyMatch ?? h.replace(/<\/?(html|head|body)[^>]*>/gi, "");
  // Remote fonts are never loaded.
  const styles = [...h.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => m[1].replace(/@import[^;]+;/gi, "").replace(/@font-face\s*{[^}]*}/gi, ""))
    .join("\n");
  const warnStyle = misleading.length ? "\na[data-photon-warn]{outline:2px solid #e5484d !important;outline-offset:2px;border-radius:2px}" : "";
  return { html: body.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ""), styles: styles + warnStyle, blocked, trackers, misleading };
}

export function isPrivate(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const s = ip.toLowerCase();
  return s === "::1" || s === "::" || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe80") || (s.startsWith("::ffff:") && isPrivate(s.slice(7)));
}

/** Image proxy: only public addresses, only images (no SVG), at most 8 MB, no cookies or referrer. */
export async function fetchImage(url: string) {
  let u = new URL(url);
  for (let i = 0; i < 4; i++) {
    if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error("forbidden"), { status: 400 });
    const ips = await dns.lookup(u.hostname, { all: true });
    if (!ips.length || ips.some((x) => isPrivate(x.address))) throw Object.assign(new Error("forbidden"), { status: 403 });
    const r = await fetch(u, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", Accept: "image/*" },
    });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) {
      u = new URL(loc, u);
      continue;
    }
    const type = r.headers.get("content-type") || "";
    if (!r.ok || !/^image\//i.test(type) || /svg/i.test(type)) throw Object.assign(new Error("not_an_image"), { status: 404 });
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > 8 * 1024 * 1024) throw Object.assign(new Error("too_large"), { status: 413 });
    return { type, data: b };
  }
  throw Object.assign(new Error("too_many_redirects"), { status: 400 });
}

/** One-click unsubscribe (RFC 8058): POST to the list's https address, only to public hosts. */
export async function oneClickUnsubscribe(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:") return false;
  const ips = await dns.lookup(u.hostname, { all: true });
  if (!ips.length || ips.some((x) => isPrivate(x.address))) return false;
  const r = await fetch(u, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  });
  return r.status < 400;
}
