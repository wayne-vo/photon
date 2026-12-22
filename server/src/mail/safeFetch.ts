// Fetching addresses that strangers chose (pictures in mails, brand logos, unsubscribe links): only public hosts.
// The address is checked while connecting, not in a separate DNS question before – a name could otherwise answer
// with a public address first and with one in the home network a moment later (DNS rebinding).
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Readable } from "node:stream";
import zlib from "node:zlib";

const blocked = new net.BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [
  ["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const)
  blocked.addSubnet(ip, bits, "ipv6");

export function isPrivate(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return blocked.check(ip, "ipv4");
  if (kind !== 6) return true;
  // ::ffff:a.b.c.d is an IPv4 address in disguise; BlockList checks it against the IPv4 rules itself.
  return blocked.check(ip, "ipv6");
}

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

const publicLookup: net.LookupFunction = (host, options, done) => {
  dns.lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return done(err, "", 0);
    if (!list.length || list.some((x) => isPrivate(x.address))) return done(refuse(403, "forbidden") as NodeJS.ErrnoException, "", 0);
    if (options.all) (done as unknown as (e: null, l: dns.LookupAddress[]) => void)(null, list);
    else done(null, list[0].address, list[0].family);
  });
};

export interface SafeOptions {
  maxBytes: number;
  timeoutMs?: number;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  httpsOnly?: boolean;
  /** Redirects to follow (each target is checked again). */
  redirects?: number;
}

function request(u: URL, o: SafeOptions, signal: AbortSignal): Promise<http.IncomingMessage> {
  if (u.protocol !== "https:" && (o.httpsOnly || u.protocol !== "http:")) throw refuse(400, "forbidden");
  // No name to look up for literal addresses: check them here.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && isPrivate(host)) throw refuse(403, "forbidden");
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? https : http).request(
      u,
      { method: o.method ?? "GET", headers: { "accept-encoding": "identity", ...o.headers }, lookup: publicLookup, signal, agent: false },
      resolve,
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

function decoded(res: http.IncomingMessage): Readable {
  const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
  const z = enc === "gzip" || enc === "x-gzip" ? zlib.createGunzip() : enc === "deflate" ? zlib.createInflate() : enc === "br" ? zlib.createBrotliDecompress() : null;
  if (!z) return res;
  res.on("error", (e) => z.destroy(e));
  return res.pipe(z);
}

/** Answer with at most `maxBytes`; more is an error, and nothing beyond it is ever read into memory. */
export async function safeFetch(raw: string, o: SafeOptions): Promise<{ status: number; type: string; data: Buffer }> {
  let url = new URL(raw);
  const signal = AbortSignal.timeout(o.timeoutMs ?? 10_000);
  for (let hop = 0; hop <= (o.redirects ?? 0); hop++) {
    const res = await request(url, o, signal);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location && (o.redirects ?? 0) > 0) {
      res.destroy();
      url = new URL(res.headers.location, url);
      continue;
    }
    const chunks: Buffer[] = [];
    let n = 0;
    try {
      for await (const chunk of decoded(res)) {
        n += (chunk as Buffer).length;
        if (n > o.maxBytes) throw refuse(413, "too_large");
        chunks.push(chunk as Buffer);
      }
    } finally {
      res.destroy();
    }
    return { status, type: String(res.headers["content-type"] ?? ""), data: Buffer.concat(chunks) };
  }
  throw refuse(400, "too_many_redirects");
}
