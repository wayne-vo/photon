// A small client for the Chrome DevTools Protocol: just what the server browser (webmail.ts) needs, no extra dependency.
import dns from "node:dns/promises";
import net from "node:net";

export type Params = Record<string, unknown>;
type Listener = (method: string, params: Params) => void;

export class Cdp {
  private n = 0;
  private waiting = new Map<number, { ok: (r: Params) => void; no: (e: Error) => void; timer: NodeJS.Timeout }>();
  private listeners = new Map<string, Set<Listener>>();
  private closers = new Set<() => void>();
  open = true;

  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (e) => this.receive(String(e.data)));
    ws.addEventListener("close", () => this.gone());
    ws.addEventListener("error", () => this.gone());
  }

  /** Connects to the browser behind http://host:port. */
  static async connect(base: string): Promise<Cdp> {
    const u = new URL(base);
    // Chrome answers only when it is called by address: names are refused as a guard against DNS rebinding.
    if (!net.isIP(u.hostname) && u.hostname !== "localhost") u.hostname = (await dns.lookup(u.hostname, { family: 4 })).address;
    const r = await fetch(new URL("/json/version", u), { signal: AbortSignal.timeout(8000) });
    const d = (await r.json()) as { webSocketDebuggerUrl: string };
    const target = new URL(d.webSocketDebuggerUrl);
    target.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    target.host = u.host;
    const ws = new WebSocket(target);
    await new Promise<void>((ok, no) => {
      const timer = setTimeout(() => {
        no(new Error("browser timeout"));
        ws.close();
      }, 8000);
      ws.addEventListener("open", () => (clearTimeout(timer), ok()), { once: true });
      ws.addEventListener("error", () => (clearTimeout(timer), no(new Error("browser unreachable"))), { once: true });
    });
    return new Cdp(ws);
  }

  private receive(raw: string) {
    let m: { id?: number; method?: string; params?: Params; result?: Params; error?: { message: string }; sessionId?: string };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.id) {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.no(new Error(m.error.message));
      else w.ok(m.result ?? {});
    } else if (m.method) for (const fn of [...(this.listeners.get(m.sessionId ?? "") ?? [])]) fn(m.method, m.params ?? {});
  }

  private gone() {
    if (!this.open) return;
    this.open = false;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.no(new Error("browser gone"));
    }
    this.waiting.clear();
    for (const fn of this.closers) fn();
  }

  send<T = Params>(method: string, params: Params = {}, sessionId?: string, timeout = 20000): Promise<T> {
    if (!this.open) return Promise.reject(new Error("browser gone"));
    const id = ++this.n;
    return new Promise<T>((ok, no) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        no(new Error(`${method}: no answer`));
      }, timeout);
      this.waiting.set(id, { ok: ok as (r: Params) => void, no, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** Events of one page (its session id) or of the browser itself (""). */
  on(sessionId: string, fn: Listener) {
    if (!this.listeners.has(sessionId)) this.listeners.set(sessionId, new Set());
    this.listeners.get(sessionId)!.add(fn);
  }
  off(sessionId: string) {
    this.listeners.delete(sessionId);
  }
  onClose(fn: () => void) {
    this.closers.add(fn);
  }
}
