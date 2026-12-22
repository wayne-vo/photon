// Outlook.com through a browser on the server (experimental). A separate Chromium container (PHOTON_BROWSER_URL) opens
// the web version of Outlook; the user signs in there himself, on a live picture of the page inside Photon. Photon keeps
// the page's cookies (encrypted, like a password), opens the page every few minutes and reads the inbox out of the
// answers the page gets anyway (owa.ts). Reading only: replying, deleting and attachments happen in the live picture.
import crypto from "node:crypto";
import net from "node:net";
import { all, now, one, run, tx } from "../db.js";
import { Cdp, type Params } from "./cdp.js";
import { MailError, readSecret, sealSecret, type AccountRow, type WebCookie } from "./credentials.js";
import { pickMail, readAnswer, shape, type FullMail, type ListMail } from "./owa.js";
import { emit, foreign, searchIndex, type BodyRow, type NewMail } from "./sync.js";
import { htmlToText, previewFrom } from "./text.js";

const BROWSER = process.env.PHOTON_BROWSER_URL || "";
// Two web versions of Outlook, chosen per mailbox: private Microsoft accounts (sign-in via login.live.com) and
// work/school Microsoft 365 accounts (sign-in via login.microsoftonline.com). Both are read through owa.ts, which only
// looks at the shape of the answers, not the host.
const LIVE = "https://outlook.live.com";
const OFFICE = "https://outlook.office.com";
const OVERRIDE = process.env.PHOTON_WEBMAIL_URL || ""; // tests point this at a stand-in; then it wins for every variant
export type WebmailVariant = "private" | "work";
export const baseFor = (v: WebmailVariant): string => OVERRIDE || (v === "work" ? OFFICE : LIVE);
const EVERY = 5 * 60_000;
const IDLE_CLOSE = 3 * 60_000;
const SIGNIN_CLOSE = 15 * 60_000; // time to fetch a code from another app
const SETTLED = 8000;
const MAX_OPEN = 6;
/** Where the page itself may go: Microsoft's sign-in and mail. Links in mails do not lead out of here. */
const HOSTS = ["live.com", "microsoft.com", "microsoftonline.com", "office.com", "office365.com", "outlook.com", "msauth.net", "msftauth.net"];

export const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

export const available = () => !!BROWSER;

let browser: Promise<Cdp> | null = null;
function connect(): Promise<Cdp> {
  if (!BROWSER) return Promise.reject(new MailError("webmail_off", 409));
  browser ??= Cdp.connect(BROWSER).then(
    async (b) => {
      b.onClose(() => {
        browser = null;
        for (const s of [...open]) s.dropped();
      });
      // Every new page waits until it was looked at: windows a page opens by itself are closed before they load anything.
      const first = new Map<string, string>(); // profile → its first page
      b.on("", (method, p) => {
        if (method !== "Target.attachedToTarget") return;
        const info = p.targetInfo as { targetId: string; type: string; browserContextId?: string };
        // The first page of a profile is ours, any other one was opened by the page.
        const profile = info.browserContextId ?? "";
        if (info.type === "page" && !first.has(profile)) first.set(profile, info.targetId);
        const popup = info.type === "page" && first.get(profile) !== info.targetId;
        const sid = String(p.sessionId);
        if (popup) void b.send("Target.closeTarget", { targetId: info.targetId }).catch(() => undefined);
        else void b.send("Runtime.runIfWaitingForDebugger", {}, sid).catch(() => undefined);
      });
      await b.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      return b;
    },
    (e) => {
      browser = null;
      console.log("[photon] server browser not reachable:", (e as Error).message);
      throw new MailError("webmail_unreachable", 502);
    },
  );
  return browser;
}

function mayOpen(raw: string, main: boolean, home: URL, anyHost: boolean) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === "about:" || u.protocol === "blob:" || u.protocol === "data:") return !main || u.href === "about:blank";
  if (u.host === home.host && u.protocol === home.protocol) return true;
  if (u.protocol !== "https:") return false;
  const h = u.hostname.replace(/^\[|\]$/g, "");
  // Frames inside the page (e.g. "I'm not a robot") may come from elsewhere, but never from the home network.
  if (net.isIP(h) || !h.includes(".") || /\.(local|lan|home|internal|localhost|arpa)$/i.test(h)) return false;
  // The main page is kept on Microsoft's own hosts – except for work/school mailboxes, whose Microsoft 365 tenant may
  // hand sign-in over to the company's own identity provider on any host (federation / SSO). The home-network block
  // above still holds, which is the part that matters for a self-hosted server.
  return !main || anyHost || HOSTS.some((d) => h === d || h.endsWith("." + d));
}

export interface Frame {
  data: string;
  width: number;
  height: number;
}
type Viewer = { frame: (f: Frame) => Promise<void> | void; state: () => void };
export type InputEvent =
  | { type: "tap"; x: number; y: number }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string };

const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: "Enter", vk: 13, text: "\r" }, Tab: { code: "Tab", vk: 9 }, Backspace: { code: "Backspace", vk: 8 }, Delete: { code: "Delete", vk: 46 },
  Escape: { code: "Escape", vk: 27 }, ArrowUp: { code: "ArrowUp", vk: 38 }, ArrowDown: { code: "ArrowDown", vk: 40 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 }, ArrowRight: { code: "ArrowRight", vk: 39 }, Home: { code: "Home", vk: 36 }, End: { code: "End", vk: 35 },
};

const open = new Set<Page>();

/** One Outlook page in its own, separate browser profile. */
class Page {
  readonly id = crypto.randomUUID();
  used = now();
  url = "";
  private movedAt = now();
  editable = "";
  list = new Map<string, ListMail>();
  listSeen = false;
  mails: FullMail[] = [];
  shapes: { path: string; shape: unknown }[] = [];
  viewer: Viewer | null = null;
  closed = false;
  onList: (() => void) | null = null;
  private listTimer?: NodeJS.Timeout;
  private changed = new Set<() => void>();
  private answers = new Map<string, string>();
  private b!: Cdp;
  private context = "";
  private target = "";
  private sid = "";
  private size = { width: 1200, height: 860 };
  private density = 1;
  private lastPicture = "";
  readonly home: URL;
  // Work/school accounts may sign in through a company identity provider on a non-Microsoft host; the main page is then
  // allowed to go anywhere public (still never into the home network). Private Outlook.com stays on Microsoft hosts.
  readonly anyHost: boolean;

  constructor(public userId: string, public accountId: number | null, public email: string, public name = "", public base = LIVE) {
    this.home = new URL(base);
    this.anyHost = base === OFFICE;
  }

  static async start(p: Page, cookies: WebCookie[], size?: { width: number; height: number }) {
    if (open.size >= MAX_OPEN) {
      const idle = [...open].filter((x) => !x.viewer).sort((a, b) => a.used - b.used)[0];
      if (!idle) throw new MailError("webmail_busy", 429);
      await idle.close();
    }
    if (size) p.size = size;
    open.add(p);
    try {
      p.b = await connect();
      p.context = String((await p.b.send("Target.createBrowserContext", { disposeOnDetach: true })).browserContextId);
      await p.b.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: p.context }).catch(() => undefined);
      if (cookies.length) await p.b.send("Storage.setCookies", { cookies, browserContextId: p.context });
      p.target = String((await p.b.send("Target.createTarget", { url: "about:blank", browserContextId: p.context })).targetId);
      p.sid = String((await p.b.send("Target.attachToTarget", { targetId: p.target, flatten: true })).sessionId);
      p.b.on(p.sid, (m, x) => p.event(m, x));
      await p.cmd("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] });
      await p.cmd("Page.enable");
      await p.cmd("Network.enable", { maxTotalBufferSize: 60_000_000, maxResourceBufferSize: 20_000_000 });
      await p.cmd("Network.setBypassServiceWorker", { bypass: true });
      await p.cmd("Page.addScriptToEvaluateOnNewDocument", { source: "window.open = () => null;" });
      const lang = one<{ locale: string }>("SELECT locale FROM users WHERE id = ?", p.userId)?.locale === "en" ? "en-US,en;q=0.9" : "de-DE,de;q=0.9,en;q=0.5";
      await p.cmd("Network.setExtraHTTPHeaders", { headers: { "Accept-Language": lang } });
      await p.metrics();
      await p.go();
    } catch (e) {
      await p.close();
      if (e instanceof MailError) throw e;
      console.log("[photon] server browser:", (e as Error).message);
      throw new MailError("webmail_unreachable", 502);
    }
    return p;
  }

  private cmd<T = Params>(method: string, params: Params = {}) {
    return this.b.send<T>(method, params, this.sid);
  }
  private metrics() {
    return this.cmd("Emulation.setDeviceMetricsOverride", { ...this.size, deviceScaleFactor: this.density, mobile: false });
  }

  /** The inbox; signed out, Microsoft sends this address on to the sign-in with the address filled in. */
  async go(path = "/mail/0/") {
    this.used = now();
    this.movedAt = now();
    await this.cmd("Page.navigate", { url: `${this.base}${path}?login_hint=${encodeURIComponent(this.email)}` });
  }

  get signedIn() {
    try {
      const u = new URL(this.url);
      // Signed out, Outlook's page shows up for a moment, too, before it sends on to the sign-in.
      return u.host === this.home.host && u.pathname.startsWith("/mail") && (this.listSeen || now() - this.movedAt > SETTLED);
    } catch {
      return false;
    }
  }
  /** Microsoft wants a password (or anything else from the user). */
  get atSignIn() {
    try {
      const u = new URL(this.url);
      return u.host !== this.home.host && (this.anyHost || HOSTS.some((d) => u.hostname === d || u.hostname.endsWith("." + d)));
    } catch {
      return false;
    }
  }

  private event(method: string, p: Params) {
    if (method === "Fetch.requestPaused") {
      const url = (p.request as { url: string }).url;
      const ok = mayOpen(url, p.frameId === this.target, this.home, this.anyHost);
      void this.cmd(ok ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId: p.requestId, ...(ok ? {} : { errorReason: "Aborted" }) }).catch(() => undefined);
    } else if (method === "Page.frameNavigated") {
      const f = p.frame as { id: string; parentId?: string; url: string };
      if (!f.parentId) this.moved(f.url);
    } else if (method === "Page.navigatedWithinDocument") {
      if (p.frameId === this.target) this.moved(String(p.url));
    } else if (method === "Page.javascriptDialogOpening") {
      void this.cmd("Page.handleJavaScriptDialog", { accept: p.type === "beforeunload" }).catch(() => undefined);
    } else if (method === "Page.screencastFrame") {
      const m = p.metadata as { deviceWidth: number; deviceHeight: number };
      const done = () => void this.cmd("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => undefined);
      // The next picture comes only after this one has gone out: a slow connection gets fewer pictures, not a backlog.
      void this.picture(String(p.data), m.deviceWidth, m.deviceHeight).then(done, done);
    } else if (method === "Network.responseReceived") {
      const r = p.response as { url: string; mimeType: string; status: number };
      if (r.status === 200 && r.url.startsWith(this.home.origin + "/") && /json|text\/plain/.test(r.mimeType)) this.answers.set(String(p.requestId), r.url);
    } else if (method === "Network.loadingFinished") {
      const url = this.answers.get(String(p.requestId));
      if (url && this.answers.delete(String(p.requestId))) void this.read(String(p.requestId), url);
    } else if (method === "Network.loadingFailed") this.answers.delete(String(p.requestId));
    else if (method === "Inspector.targetCrashed") void this.close();
  }

  /** Chrome's live pictures come in CSS pixels, blurred on a phone. So they only say that something changed; the sharp one is taken extra. */
  private async picture(data: string, width: number, height: number) {
    const v = this.viewer;
    if (!v || data === this.lastPicture) return;
    this.lastPicture = data;
    const sharp = this.density > 1 ? await this.cmd<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 70 }).catch(() => null) : null;
    await v.frame({ data: sharp?.data ?? data, width, height });
  }

  private moved(url: string) {
    if (new URL(url).host !== hostOf(this.url)) this.movedAt = now();
    this.url = url;
    this.viewer?.state();
    this.ping();
  }

  private async read(requestId: string, url: string) {
    let data: unknown;
    try {
      const r = await this.cmd<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", { requestId });
      data = JSON.parse(r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body);
    } catch {
      return;
    }
    const u = new URL(url);
    const action = u.searchParams.get("action") ?? "";
    this.shapes.push({ path: u.pathname.split("/").map((x) => (x.length > 30 || /@|\d{4}/.test(x) ? "?" : x)).join("/") + (/^\w{1,60}$/.test(action) ? `?action=${action}` : ""), shape: shape(data) });
    if (this.shapes.length > 60) this.shapes.shift();
    const f = readAnswer(data);
    this.mails.push(...f.mails);
    if (this.mails.length > 200) this.mails.splice(0, this.mails.length - 200);
    // Only the inbox: other folders the user opens in the live picture are not mixed in.
    if (f.listSeen && !f.mails.length && this.inInbox()) {
      this.listSeen = true;
      for (const m of f.list) this.list.set(m.conversation || m.item, m);
      clearTimeout(this.listTimer);
      this.listTimer = setTimeout(() => this.onList?.(), 1500);
    }
    this.ping();
  }
  private inInbox() {
    try {
      const p = new URL(this.url).pathname;
      return /^\/mail(\/\d+)?\/?(inbox(\/|$).*)?$/.test(p);
    } catch {
      return false;
    }
  }

  private ping() {
    for (const fn of [...this.changed]) fn();
  }
  /** Waits until the check gives something. */
  until<T>(check: () => T | null | undefined | false, ms: number): Promise<T | null> {
    return new Promise((ok) => {
      const end = (v: T | null) => {
        clearTimeout(timer);
        this.changed.delete(look);
        ok(v);
      };
      const look = () => {
        const v = check();
        if (v) end(v);
        else if (this.closed) end(null);
      };
      const timer = setTimeout(() => end(null), ms);
      this.changed.add(look);
      look();
    });
  }

  async watch(v: Viewer, { density, ...size }: Size & { density: number }) {
    this.viewer = v;
    this.size = size;
    this.density = density;
    this.lastPicture = "";
    this.used = now();
    await this.metrics();
    await this.cmd("Page.stopScreencast").catch(() => undefined);
    await this.cmd("Page.startScreencast", { format: "jpeg", quality: 70 });
  }
  async unwatch(v: Viewer) {
    if (this.viewer !== v) return;
    this.viewer = null;
    this.used = now();
    if (!this.closed) await this.cmd("Page.stopScreencast").catch(() => undefined);
  }

  async input(events: InputEvent[]) {
    this.used = now();
    for (const e of events) {
      if (e.type === "tap") {
        const at = { x: e.x, y: e.y, button: "left", clickCount: 1 };
        await this.cmd("Input.dispatchMouseEvent", { type: "mouseMoved", x: e.x, y: e.y });
        await this.cmd("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
        await this.cmd("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
      } else if (e.type === "wheel") await this.cmd("Input.dispatchMouseEvent", { type: "mouseWheel", x: e.x, y: e.y, deltaX: e.dx, deltaY: e.dy });
      else if (e.type === "text") await this.cmd("Input.insertText", { text: e.text });
      else {
        const k = KEYS[e.key];
        if (!k) continue;
        const base = { key: e.key, code: k.code, windowsVirtualKeyCode: k.vk };
        await this.cmd("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, ...(k.text ? { text: k.text } : {}) });
        await this.cmd("Input.dispatchKeyEvent", { type: "keyUp", ...base });
      }
    }
    // Is a text field active now? Then the app offers its own field (keyboard on the iPhone, hidden for passwords).
    const r = await this.cmd<{ result: { value?: string } }>("Runtime.evaluate", {
      expression: `(() => { const a = document.activeElement; if (!a) return ""; if (a.tagName === "INPUT") return /^(button|submit|checkbox|radio|image|reset)$/.test(a.type) ? "" : a.type === "password" ? "password" : "text"; return a.tagName === "TEXTAREA" || a.isContentEditable ? "text" : ""; })()`,
      returnByValue: true,
    }).catch(() => null);
    this.editable = String(r?.result?.value ?? "");
    return { editable: this.editable };
  }

  async cookies(): Promise<WebCookie[]> {
    const r = await this.b.send<{ cookies: WebCookie[] }>("Storage.getCookies", { browserContextId: this.context });
    return r.cookies.map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({
      name, value, domain, path, httpOnly, secure, ...(sameSite ? { sameSite } : {}), ...(expires && expires > 0 ? { expires } : {}),
    }));
  }

  /** The connection to the browser is gone. */
  dropped() {
    this.closed = true;
    clearTimeout(this.listTimer);
    open.delete(this);
    this.viewer?.state();
    this.ping();
  }
  async close() {
    if (this.closed) return;
    this.dropped();
    if (!this.b?.open) return;
    this.b.off(this.sid);
    if (this.context) await this.b.send("Target.disposeBrowserContext", { browserContextId: this.context }).catch(() => undefined);
  }
}

// ---------- Mailboxes ----------
interface Run {
  state: "connecting" | "ready" | "error";
  error: string;
  timer?: NodeJS.Timeout;
  busy: Promise<void> | null;
  page: Page | null;
  opening: Promise<Page> | null;
}
const running = new Map<number, Run>();
const acct = (id: number) => one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND provider = 'outlookweb'", id);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function savedCookies(a: AccountRow): WebCookie[] {
  const s = readSecret(a);
  return s.kind === "webmail" ? s.cookies : [];
}
// Which Outlook a saved mailbox belongs to. Older mailboxes have no base stored: those are private (outlook.live.com).
function savedBase(a: AccountRow): string {
  const s = readSecret(a);
  return s.kind === "webmail" && s.base ? s.base : LIVE;
}
async function keepCookies(page: Page) {
  if (!page.accountId || page.closed) return;
  const cookies = await page.cookies().catch(() => null);
  if (cookies?.length) run("UPDATE accounts SET secret_enc = ? WHERE id = ? AND provider = 'outlookweb'", sealSecret({ kind: "webmail", cookies, base: page.base }), page.accountId);
}

async function pageOf(id: number): Promise<Page> {
  const z = running.get(id);
  const a = acct(id);
  if (!z || !a) throw new MailError("mailbox_disconnected", 409);
  if (z.page && !z.page.closed) return z.page;
  z.opening ??= (async () => {
    const p = new Page(a.user_id, a.id, a.email, a.name, savedBase(a));
    p.onList = () => {
      if (z.page === p) importList(a, p);
    };
    z.page = p;
    return Page.start(p, savedCookies(a));
  })().finally(() => (z.opening = null));
  return z.opening;
}

function setState(a: AccountRow, state: Run["state"], error = "") {
  const z = running.get(a.id);
  if (!z || (z.state === state && z.error === error)) return;
  z.state = state;
  z.error = error;
  emit({ type: "account", userId: a.user_id, accountId: a.id });
}

const recount = (folderId: number) =>
  run(
    "UPDATE folders SET synced_at = ?, total = (SELECT count(*) FROM messages WHERE folder_id = ?), unread = (SELECT count(*) FROM messages WHERE folder_id = ? AND seen = 0) WHERE id = ?",
    now(), folderId, folderId, folderId,
  );

/** One entry per conversation and delivery: a new answer in a conversation shows up as a new mail in the same thread. */
export function importList(a: { id: number; user_id: string; created_at: number }, page: { list: Map<string, ListMail> }) {
  const folder = one<{ id: number }>("SELECT id FROM folders WHERE account_id = ? AND role = 'inbox'", a.id);
  if (!folder) return;
  const fresh: NewMail[] = [];
  let changed = false;
  tx(() => {
    const first = !one("SELECT 1 FROM messages WHERE folder_id = ?", folder.id);
    for (const m of [...page.list.values()].sort((x, y) => x.date - y.date)) {
      const key = crypto.createHash("sha256").update(`${m.conversation || m.item}|${m.date}`).digest("hex").slice(0, 32);
      const msgid = `<${key}@outlook-web>`;
      const known = one<{ id: number; seen: number }>("SELECT id, seen FROM messages WHERE account_id = ? AND msgid = ?", a.id, msgid);
      if (known) {
        // Read in Outlook means read here; what was read only here stays read.
        if (m.seen && !known.seen) {
          run("UPDATE messages SET seen = 1 WHERE id = ?", known.id);
          changed = true;
        }
        continue;
      }
      const uid = (one<{ u: number | null }>("SELECT max(uid) AS u FROM messages WHERE folder_id = ?", folder.id)?.u || 0) + 1;
      const thread = m.conversation ? `<${crypto.createHash("sha256").update(m.conversation).digest("hex").slice(0, 32)}@outlook-web>` : msgid;
      const r = run(
        `INSERT INTO messages (account_id, folder_id, uid, msgid, subject, from_name, from_addr, to_json, date, seen, size, preview, has_attachments, thread, structure)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 0, ?, ?, ?, ?)`,
        a.id, folder.id, uid, msgid, m.subject, m.fromName, m.fromAddr, m.date, m.seen ? 1 : 0, m.preview.slice(0, 300), m.attachments ? 1 : 0, thread,
        JSON.stringify({ type: "text/html", webmail: { conversation: m.conversation, item: m.item } }),
      );
      const id = Number(r.lastInsertRowid);
      searchIndex(id, m.subject, `${m.fromName} ${m.fromAddr}`, m.preview);
      changed = true;
      if (!first) fresh.push({ id, from: m.fromAddr, fromName: m.fromName, subject: m.subject, preview: m.preview, seen: m.seen, date: m.date, category: "", list: false, thread });
    }
    recount(folder.id);
  });
  if (changed) emit({ type: "messages", userId: a.user_id, accountId: a.id, folderId: folder.id });
  const news = fresh.filter((m) => !m.seen);
  if (news.length) emit({ type: "new", userId: a.user_id, accountId: a.id, folderId: folder.id, mails: news });
}

async function round(id: number) {
  const z = running.get(id);
  const a = acct(id);
  if (!z || !a) return;
  try {
    const was = z.page && !z.page.closed ? z.page : null;
    const page = await pageOf(id);
    // An open page keeps itself up to date while somebody looks at it; otherwise load it again.
    if (was && page.viewer) return;
    if (was) {
      page.listSeen = false;
      await page.go();
    }
    const end = await page.until(() => (page.listSeen ? "list" : null), 45_000);
    if (page.viewer) return;
    page.used = now();
    if (end) {
      await sleep(2000);
      importList(a, page);
      setState(a, "ready");
      await keepCookies(page);
    } else if (page.closed) setState(a, "error", "webmail_unreachable");
    else setState(a, "error", page.signedIn ? "webmail_unreadable" : "webmail_signin");
  } catch (e) {
    setState(a, "error", e instanceof MailError ? e.code : "webmail_unreachable");
  }
}

function sync(id: number): Promise<void> {
  const z = running.get(id);
  if (!z) return Promise.resolve();
  z.busy ??= round(id).finally(() => (z.busy = null));
  return z.busy;
}
function plan(id: number) {
  const z = running.get(id);
  if (!z) return;
  if (!acct(id)) return stop(id);
  z.timer = setTimeout(() => void sync(id).then(() => plan(id)), EVERY);
}
function start(id: number) {
  const old = running.get(id);
  clearTimeout(old?.timer);
  const page = old?.page && !old.page.closed ? old.page : null;
  running.set(id, { state: "connecting", error: "", busy: null, page, opening: null });
  const a = acct(id);
  if (a && page) page.onList = () => importList(a, page);
  void sync(id).then(() => {
    if (running.has(id)) plan(id);
  });
}
function stop(id: number) {
  const z = running.get(id);
  clearTimeout(z?.timer);
  void z?.page?.close();
  running.delete(id);
}

// Pages nobody uses are closed: the browser needs a few hundred MB for each.
setInterval(() => {
  for (const p of [...open]) if (!p.viewer && p.used < now() - (p.accountId ? IDLE_CLOSE : SIGNIN_CLOSE) && !(p.accountId && running.get(p.accountId)?.busy)) void p.close();
}, 30_000).unref();

foreign.outlookweb = {
  start,
  stop,
  state: (id) => {
    const z = running.get(id);
    return z ? { state: z.state, error: z.error, push: false } : { state: "off", error: "", push: false };
  },
  now: sync,
  // Outlook marks a mail as read by itself when Photon opens it there; everything else stays local.
  async markSeen() {},
  async remove() {
    throw new MailError("webmail_readonly", 409);
  },
  async body(accountId, id) {
    const m = one<{ structure: string; date: number; subject: string; from_name: string; from_addr: string }>(
      "SELECT structure, date, subject, from_name, from_addr FROM messages WHERE id = ? AND account_id = ?", id, accountId,
    );
    if (!m) throw new MailError("not_found", 404);
    const w = (JSON.parse(m.structure || "{}") as { webmail?: { conversation: string; item: string } }).webmail;
    const want = { conversation: w?.conversation ?? "", item: w?.item ?? "", date: m.date };
    const page = await pageOf(accountId);
    page.used = now();
    let hit = pickMail(page.mails, want);
    if (!hit) {
      // Never take the page away from somebody who is working in it.
      if (page.viewer) throw new MailError("webmail_in_use", 409);
      await page.go(`/mail/0/inbox/id/${encodeURIComponent(want.conversation || want.item)}`);
      hit = await page.until(() => pickMail(page.mails, want), 25_000);
    }
    if (!hit) throw new MailError(page.atSignIn ? "webmail_signin" : "webmail_unreadable", 502);
    const text = hit.text || htmlToText(hit.html);
    run(
      "INSERT OR REPLACE INTO bodies (message_id, text, html, attachments, headers, fetched_at) VALUES (?, ?, ?, '[]', '{}', ?)",
      id, text, hit.html, now(),
    );
    run(
      "UPDATE messages SET from_name = ?, from_addr = ?, to_json = ?, preview = CASE WHEN preview = '' THEN ? ELSE preview END WHERE id = ?",
      hit.fromName || m.from_name, hit.fromAddr || m.from_addr, JSON.stringify(hit.to), previewFrom(text), id,
    );
    searchIndex(id, m.subject, `${hit.fromName} ${hit.fromAddr}`, text);
    return one<BodyRow>("SELECT * FROM bodies WHERE message_id = ?", id)!;
  },
  async part() {
    throw new MailError("webmail_readonly", 409);
  },
  async dispose(accountId) {
    stop(accountId);
  },
};

// ---------- The live picture ----------
export interface Size {
  width: number;
  height: number;
}

/** Opens the sign-in for a new mailbox, or the page of an existing one. */
export async function view(userId: string, o: { email: string; name: string; accountId?: number; variant?: WebmailVariant }, size: Size) {
  if (o.accountId) {
    const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ? AND provider = 'outlookweb'", o.accountId, userId);
    if (!a) throw new MailError("not_found", 404);
    if (!running.has(a.id)) throw new MailError("mailbox_disconnected", 409);
    return (await pageOf(a.id)).id;
  }
  for (const p of [...open]) if (p.userId === userId && !p.accountId) await p.close();
  return (await Page.start(new Page(userId, null, o.email.toLowerCase(), o.name, baseFor(o.variant ?? "private")), [], size)).id;
}

export function pageFor(userId: string, id: string): Page {
  const p = [...open].find((x) => x.id === id && x.userId === userId);
  if (!p) throw new MailError("webmail_closed", 410);
  return p;
}

/** Signed in: keeps the cookies and turns the page into a mailbox (or renews the one it belongs to). */
export async function finish(page: Page, create: (o: { email: string; name: string; secret: { kind: "webmail"; cookies: WebCookie[]; base: string } }) => number) {
  if (!page.signedIn) throw new MailError("webmail_signin", 409);
  let id = page.accountId;
  if (id) await keepCookies(page);
  else {
    const cookies = await page.cookies();
    id = create({ email: page.email, name: page.name, secret: { kind: "webmail", cookies, base: page.base } });
    run("INSERT INTO folders (account_id, path, name, role, complete) VALUES (?, 'INBOX', 'INBOX', 'inbox', 1)", id);
  }
  await page.close();
  start(id);
  return id;
}

export const leave = async (page: Page) => {
  if (page.viewer) await page.unwatch(page.viewer);
  if (page.accountId) {
    await keepCookies(page);
    const a = acct(page.accountId);
    if (a && page.signedIn && page.listSeen) setState(a, "ready");
    else if (a) void sync(a.id);
  } else await page.close();
};

/** Shapes of the last answers (no contents), to adapt the reader when Outlook changes. */
export async function diagnosis(userId: string, accountId: number) {
  const a = one<AccountRow>("SELECT * FROM accounts WHERE id = ? AND user_id = ? AND provider = 'outlookweb'", accountId, userId);
  if (!a) throw new MailError("not_found", 404);
  const p = running.get(a.id)?.page;
  const where = (() => {
    try {
      const u = new URL(p?.url ?? "");
      return u.host + u.pathname.split("/").map((x) => (x.length > 24 ? "?" : x)).join("/");
    } catch {
      return "";
    }
  })();
  return {
    state: running.get(a.id)?.state ?? "off", error: running.get(a.id)?.error ?? "", at: where, listSeen: !!p?.listSeen, entries: p?.list.size ?? 0,
    withBody: p?.mails.length ?? 0, stored: all("SELECT id FROM messages WHERE account_id = ?", a.id).length, answers: p?.shapes ?? [],
  };
}
