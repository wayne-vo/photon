// Finding the servers for an address: known providers, MX records of own domains, the Thunderbird directory.
import dns from "node:dns/promises";

export type Server = [host: string, port: number, tls: 0 | 1];
export interface Provider {
  name: string;
  imap: Server;
  smtp: Server;
  /** The provider files sent mails into "Sent" by itself (iCloud, Gmail). */
  savesSent?: 0 | 1;
  color: string;
  /** Sign-in is a device code with Microsoft instead of a password (personal Outlook accounts). */
  oauth?: "microsoft";
  /** The password is an app-specific password (the UI shows the steps). */
  appPassword?: boolean;
  /** Supports extra sender addresses (aliases, own domains). */
  aliases?: boolean;
}

export const PROVIDERS: Record<string, Provider> = {
  icloud: { name: "iCloud", imap: ["imap.mail.me.com", 993, 1], smtp: ["smtp.mail.me.com", 587, 0], savesSent: 1, color: "#3b82f6", appPassword: true, aliases: true },
  gmail: { name: "Gmail", imap: ["imap.gmail.com", 993, 1], smtp: ["smtp.gmail.com", 465, 1], savesSent: 1, color: "#ea4335", appPassword: true, aliases: true },
  outlook: { name: "Outlook", imap: ["outlook.office365.com", 993, 1], smtp: ["smtp.office365.com", 587, 0], savesSent: 1, color: "#0a64d6", oauth: "microsoft" },
  gmx: { name: "GMX", imap: ["imap.gmx.net", 993, 1], smtp: ["mail.gmx.net", 587, 0], color: "#1c449b" },
  webde: { name: "WEB.DE", imap: ["imap.web.de", 993, 1], smtp: ["smtp.web.de", 587, 0], color: "#f5c400" },
  tonline: { name: "T-Online", imap: ["secureimap.t-online.de", 993, 1], smtp: ["securesmtp.t-online.de", 465, 1], color: "#e20074" },
  yahoo: { name: "Yahoo", imap: ["imap.mail.yahoo.com", 993, 1], smtp: ["smtp.mail.yahoo.com", 465, 1], savesSent: 1, color: "#6001d2", appPassword: true },
  ionos: { name: "IONOS", imap: ["imap.ionos.de", 993, 1], smtp: ["smtp.ionos.de", 587, 0], color: "#003d8f" },
  strato: { name: "Strato", imap: ["imap.strato.de", 993, 1], smtp: ["smtp.strato.de", 465, 1], color: "#ff8800" },
  posteo: { name: "Posteo", imap: ["posteo.de", 993, 1], smtp: ["posteo.de", 587, 0], color: "#3c8f3c" },
  mailbox: { name: "mailbox.org", imap: ["imap.mailbox.org", 993, 1], smtp: ["smtp.mailbox.org", 465, 1], color: "#0f7fd2" },
};

/** Personal Microsoft accounts send through their own server, Microsoft 365 keeps the one of the provider above. */
export const OUTLOOK_PERSONAL_SMTP: Server = ["smtp-mail.outlook.com", 587, 0];

const DOMAINS: Record<string, string> = {
  "icloud.com": "icloud", "me.com": "icloud", "mac.com": "icloud", "gmail.com": "gmail", "googlemail.com": "gmail",
  "outlook.com": "outlook", "outlook.de": "outlook", "hotmail.com": "outlook", "hotmail.de": "outlook", "live.com": "outlook",
  "live.de": "outlook", "msn.com": "outlook", "gmx.de": "gmx", "gmx.net": "gmx", "gmx.at": "gmx", "gmx.ch": "gmx", "web.de": "webde",
  "t-online.de": "tonline", "magenta.de": "tonline", "yahoo.com": "yahoo", "yahoo.de": "yahoo", "posteo.de": "posteo",
  "posteo.net": "posteo", "mailbox.org": "mailbox",
};
const MX: [RegExp, string][] = [
  [/\.mail\.icloud\.com\.?$|\.icloud\.com\.?$/i, "icloud"],
  [/google(mail)?\.com\.?$/i, "gmail"],
  [/\.protection\.outlook\.com\.?$/i, "outlook"],
  [/\.gmx\.net\.?$/i, "gmx"],
  [/\.web\.de\.?$/i, "webde"],
  [/\.(kundenserver|ionos)\.de\.?$/i, "ionos"],
  [/\.strato\.de\.?$/i, "strato"],
  [/\.mailbox\.org\.?$/i, "mailbox"],
];

export interface Detected {
  provider: string;
  name: string;
  color: string;
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpTls: boolean;
  username: string;
  savesSent: 0 | 1 | null;
  oauth: "microsoft" | null;
  appPassword: boolean;
  aliases: boolean;
  /** known | mx | directory | guessed */
  source: string;
}

function fromProvider(key: string, email: string, source: string): Detected {
  const p = PROVIDERS[key];
  return {
    provider: key,
    name: p.name,
    color: p.color,
    imapHost: p.imap[0],
    imapPort: p.imap[1],
    imapTls: !!p.imap[2],
    smtpHost: p.smtp[0],
    smtpPort: p.smtp[1],
    smtpTls: !!p.smtp[2],
    username: email,
    savesSent: p.savesSent ?? null,
    // Business Microsoft 365 behind an own domain also signs in with Microsoft.
    oauth: p.oauth ?? null,
    appPassword: !!p.appPassword,
    aliases: !!p.aliases,
    source,
  };
}

export async function detect(input: string): Promise<Detected> {
  const email = String(input || "").trim().toLowerCase();
  const domain = email.split("@")[1];
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw Object.assign(new Error("invalid_email"), { status: 400 });
  if (DOMAINS[domain]) return fromProvider(DOMAINS[domain], email, "known");
  // Own domain: recognise the provider by its MX records (e.g. an own domain in iCloud+).
  try {
    const mx = await Promise.race([dns.resolveMx(domain), new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), 5000))]);
    for (const m of mx) for (const [re, key] of MX) if (re.test(m.exchange)) return fromProvider(key, email, "mx");
  } catch {
    /* no MX or no answer */
  }
  // Thunderbird directory (only the domain is sent).
  try {
    const r = await fetch(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, { signal: AbortSignal.timeout(6000) });
    if (r.ok) {
      const x = await r.text();
      const srv = (type: string) => {
        const m = new RegExp(`<(?:incoming|outgoing)Server type="${type}">([\\s\\S]*?)</(?:incoming|outgoing)Server>`).exec(x);
        if (!m) return null;
        const f = (n: string) => (new RegExp(`<${n}>([^<]*)</${n}>`).exec(m[1]) || [])[1];
        return { host: f("hostname"), port: Number(f("port")), ssl: f("socketType"), user: f("username") };
      };
      const i = srv("imap");
      const s = srv("smtp");
      if (i?.host && s?.host) {
        const user = String(i.user || "%EMAILADDRESS%")
          .replace("%EMAILADDRESS%", email)
          .replace("%EMAILLOCALPART%", email.split("@")[0])
          .replace("%EMAILDOMAIN%", domain);
        return {
          provider: "imap", name: domain, color: "#5b6b8c",
          imapHost: i.host, imapPort: i.port || 993, imapTls: i.ssl === "SSL",
          smtpHost: s.host, smtpPort: s.port || 587, smtpTls: s.ssl === "SSL",
          username: user, savesSent: null, oauth: null, appPassword: false, aliases: false, source: "directory",
        };
      }
    }
  } catch {
    /* directory not reachable */
  }
  return {
    provider: "imap", name: domain, color: "#5b6b8c",
    imapHost: `imap.${domain}`, imapPort: 993, imapTls: true, smtpHost: `smtp.${domain}`, smtpPort: 587, smtpTls: false,
    username: email, savesSent: null, oauth: null, appPassword: false, aliases: false, source: "guessed",
  };
}
