/*
 * Photon service worker – offline shell.
 *
 * - App pages: network first, the last good index.html when offline (the app opens anyway).
 * - Build files (/assets/*, hashed): cache first, they never change.
 * - Lists (status, preferences, mailboxes, message lists): network first, the last answer when offline.
 * - Profile pictures: cache first (their URLs change when the picture changes), size-limited.
 * - Never cached: message bodies with attachments, downloads and anything that is not GET.
 * Logging out clears everything personal (message "clear" from the page).
 */
const VERSION = "v1";
const SHELL = `photon-shell-${VERSION}`;
// Rename when the app icon changes – /icons are cached first, so a new name drops the old ones.
const ASSETS = `photon-assets-${VERSION}-2`;
const DATA = `photon-data-${VERSION}`;
const THUMBS = `photon-thumbs-${VERSION}`;
const KEEP = [SHELL, ASSETS, DATA, THUMBS];
const MAX_THUMBS = 2500;
const MAX_ASSETS = 300;

const LISTS = [/^\/api\/auth\/status$/, /^\/api\/me\/prefs$/];
const THUMB = [/^\/api\/avatars\//];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(["/", "/manifest.webmanifest"]))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("photon-") && !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "clear") {
    event.waitUntil(Promise.all([caches.delete(DATA), caches.delete(THUMBS)]));
  }
});

async function trim(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

/** Listing thousands of entries is slow: once after a burst of new pictures, not after each of them. */
const trimming = new Map();
function trimSoon(name, max) {
  clearTimeout(trimming.get(name));
  trimming.set(name, setTimeout(() => (trimming.delete(name), trim(name, max).catch(() => undefined)), 3000));
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone()).catch(() => undefined);
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit) {
      // Mark answers from the cache so the page can say it is showing an older state.
      const headers = new Headers(hit.headers);
      headers.set("x-photon-offline", "1");
      return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
    }
    throw err;
  }
}

async function cacheFirst(request, cacheName, max) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    cache.put(request, res.clone()).then(() => trimSoon(cacheName, max)).catch(() => undefined);
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  // Pages of the app (SPA): fresh when possible, the cached shell when offline.
  if (req.mode === "navigate") {
    if (path.startsWith("/api/") || path.startsWith("/mcp/")) return;
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(SHELL).then((c) => c.put("/", res.clone())).catch(() => undefined);
          return res;
        })
        .catch(() => caches.open(SHELL).then((c) => c.match("/")).then((hit) => hit || Response.error())),
    );
    return;
  }
  if (path.startsWith("/assets/") || path.startsWith("/icons/")) {
    event.respondWith(cacheFirst(req, ASSETS, MAX_ASSETS));
    return;
  }
  if (THUMB.some((r) => r.test(path))) {
    event.respondWith(cacheFirst(req, THUMBS, MAX_THUMBS));
    return;
  }
  if (LISTS.some((r) => r.test(path))) {
    event.respondWith(networkFirst(req, DATA));
  }
  // Everything else goes straight to the network.
});

// ---- Push notifications ----------------------------------------------------------
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data.json();
  } catch {
    d = { title: "Photon", body: event.data ? event.data.text() : "" };
  }
  if (typeof d.badge === "number" && self.navigator.setAppBadge) {
    try {
      self.navigator.setAppBadge(d.badge);
    } catch {
      /* not supported */
    }
  }
  event.waitUntil(
    self.registration.showNotification(d.title || "Photon", {
      body: d.body || "",
      tag: d.tag,
      data: { url: d.url || "/" },
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) {
          c.postMessage({ type: "navigate", url });
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
