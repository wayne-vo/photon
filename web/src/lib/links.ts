/**
 * Which browser opens links that lead out of Photon.
 *
 * iOS ignores the default browser for web apps on the Home Screen: target=_blank links open in an
 * in-app Safari sheet. Other browsers register their own URL schemes, so on iPhone/iPad Photon can
 * hand a link straight to Brave, Chrome, Firefox or the real Safari app instead.
 * The choice is stored per device (localStorage): the iPhone may want Brave while the Mac keeps its default.
 */
import { useSyncExternalStore } from "react";
import { openCompose } from "./compose";

export type LinkBrowser = "app" | "brave" | "safari" | "chrome" | "firefox" | "edge";

export const LINK_BROWSERS: LinkBrowser[] = ["app", "safari", "brave", "chrome", "firefox", "edge"];

const KEY = "photon.linkBrowser";
const listeners = new Set<() => void>();

/** iPhone, iPod or iPad (iPadOS reports itself as a Mac with touch). */
export function isIOS() {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function getLinkBrowser(): LinkBrowser {
  try {
    const v = localStorage.getItem(KEY) as LinkBrowser | null;
    return v && LINK_BROWSERS.includes(v) ? v : "app";
  } catch {
    return "app";
  }
}

export function setLinkBrowser(v: LinkBrowser) {
  try {
    if (v === "app") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    /* private mode */
  }
  listeners.forEach((l) => l());
}

export function useLinkBrowser(): [LinkBrowser, (v: LinkBrowser) => void] {
  const v = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getLinkBrowser,
    () => "app" as LinkBrowser,
  );
  return [v, setLinkBrowser];
}

/** The URL that opens `url` in the chosen browser, or null when Photon should open it as usual. */
export function browserUrl(url: string, browser: LinkBrowser = getLinkBrowser()): string | null {
  if (browser === "app" || !isIOS()) return null;
  let u: URL;
  try {
    u = new URL(url, location.href);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  // Photon's own pages and files (attachments, mail source, …) stay inside the app.
  if (u.origin === location.origin) return null;
  const href = u.href;
  const rest = href.replace(/^https?:\/\//i, "");
  const secure = u.protocol === "https:";
  switch (browser) {
    case "brave":
      return `brave://open-url?url=${encodeURIComponent(href)}`;
    case "firefox":
      return `firefox://open-url?url=${encodeURIComponent(href)}`;
    case "chrome":
      return `${secure ? "googlechromes" : "googlechrome"}://${rest}`;
    case "edge":
      return `${secure ? "microsoft-edge-https" : "microsoft-edge-http"}://${rest}`;
    case "safari":
      return `${secure ? "x-safari-https" : "x-safari-http"}://${rest}`;
  }
  return null;
}

/** Opens an outside link: in the chosen browser on iOS, otherwise in a new tab/sheet. */
export function openExternal(url: string) {
  const target = browserUrl(url);
  if (target) location.href = target;
  else window.open(url, "_blank", "noopener");
}

/**
 * Catches clicks on links that would leave Photon (in the app itself and inside mail iframes) and
 * sends them to the chosen browser. The scheme URL always goes to the app's own window, also for
 * clicks inside an iframe (this module runs in the app, so `window` is the app's).
 */
export function handleLinkClicks(doc: Document) {
  const onClick = (ev: MouseEvent) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const a = (ev.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || a.hasAttribute("download")) return;
    const target = browserUrl(a.href);
    if (!target) return;
    ev.preventDefault();
    window.location.href = target;
  };
  doc.addEventListener("click", onClick);
  return () => doc.removeEventListener("click", onClick);
}

/**
 * Mail iframes run without scripts, and WebKit then fires no click listener inside them at all –
 * not even one added from the app. So the links are rewritten in place instead: a link for the chosen
 * browser gets its scheme URL and target=_top (the iframe allows top navigation on a tap only; iOS hands
 * the scheme to the other app and Photon stays). Every other link is forced to open in a new sheet, so a
 * mail's own target=_top can never navigate Photon away.
 */
export function rewriteLinks(doc: Document) {
  const browser = getLinkBrowser();
  doc.querySelectorAll<HTMLAnchorElement | HTMLAreaElement>("a[href], area[href]").forEach((a) => {
    const raw = a.getAttribute("href") ?? "";
    if (/^mailto:/i.test(raw)) {
      // Same-document jump in the app window: no reload, the hashchange handler opens the composer.
      a.setAttribute("href", `${location.href.split("#")[0]}#compose=${encodeURIComponent(raw)}`);
      a.setAttribute("target", "_top");
      return;
    }
    const target = browserUrl(a.href, browser);
    if (target) {
      a.setAttribute("href", target);
      a.setAttribute("target", "_top");
    } else a.setAttribute("target", "_blank");
  });
}

/** Opens Photon's composer for a mailto: link. */
export function openMailto(href: string) {
  try {
    const u = new URL(href);
    const to = decodeURIComponent(u.pathname)
      .split(",")
      .filter(Boolean)
      .map((address) => ({ name: "", address: address.trim().toLowerCase() }));
    openCompose({ to, subject: u.searchParams.get("subject") ?? "", html: (u.searchParams.get("body") ?? "").replace(/</g, "&lt;").replace(/\n/g, "<br>") });
  } catch {
    /* malformed link */
  }
}

/** mailto: links from mail iframes arrive as #compose=<mailto>; open the composer and drop the hash again. */
export function handleComposeHash() {
  const check = () => {
    const m = /^#compose=(.+)$/.exec(location.hash);
    if (!m) return;
    history.replaceState(history.state, "", location.pathname + location.search);
    openMailto(decodeURIComponent(m[1]));
  };
  window.addEventListener("hashchange", check);
  check();
}
