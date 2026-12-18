import { useSyncExternalStore } from "react";
import type { T } from "./i18n";
import { newDraftId, type Account, type Attachment, type MessageBody, type Person } from "./mail";

export interface ComposeAttachment {
  key: string;
  name: string;
  size: number;
  type: string;
  /** Uploaded file id, or a part of an existing mail (forwarding). */
  upload?: string;
  message?: number;
  part?: string;
  uploading?: boolean;
  failed?: boolean;
}

export interface ComposeState {
  draftId: string;
  accountId?: number;
  from?: string;
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  html: string;
  attachments: ComposeAttachment[];
  replyToId?: number;
  kind: "new" | "reply" | "forward";
  /** A mail from a Drafts folder that this composer continues (removed after sending). */
  fromDraftMessage?: number;
  /** Let Claude write the text right after opening (reply idea, "draft with Claude"). */
  ai?: { instruction?: string };
}

let current: ComposeState | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function openCompose(init: Partial<ComposeState> = {}) {
  current = { draftId: newDraftId(), to: [], cc: [], bcc: [], subject: "", html: "", attachments: [], kind: "new", ...init };
  notify();
}
export function closeCompose() {
  current = null;
  notify();
}
export function useCompose() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const textToHtml = (s: string) => esc(s).replace(/\r?\n/g, "<br>");

/** The signature for a sender: its own (alias) signature, else the mailbox's. "" = none. */
export function signatureFor(a?: Account, from?: string) {
  const id = from ? a?.identities.find((i) => i.email.toLowerCase() === from.toLowerCase()) : a?.identities.find((i) => i.isDefault);
  const raw = id?.signature?.trim() ? id.signature : a?.signature ?? "";
  if (!raw.trim()) return "";
  return /<[a-z][\s\S]*>/i.test(raw) ? raw : textToHtml(raw);
}
/** Always leaves a (maybe empty) signature box, so switching "From" can fill it at the right place. */
export function signatureHtml(a?: Account, from?: string) {
  const sig = signatureFor(a, from);
  return sig ? `<div><br></div><div class="photon-signature">${sig}</div>` : `<div class="photon-signature"></div>`;
}

/** Every own address of the user (mailboxes + aliases). */
export function ownAddresses(accounts: Account[]) {
  const s = new Set<string>();
  for (const a of accounts) {
    s.add(a.email.toLowerCase());
    for (const i of a.identities) s.add(i.email.toLowerCase());
  }
  return s;
}

/** The sender for a reply: the alias the mail was sent to, otherwise the mailbox's default. */
export function replySender(a: Account | undefined, body: MessageBody) {
  if (!a) return undefined;
  const to = [...body.message.to, ...body.message.cc].map((p) => p.address.toLowerCase());
  const hit = a.identities.find((i) => to.includes(i.email.toLowerCase()));
  return (hit ?? a.identities.find((i) => i.isDefault))?.email ?? a.email;
}

function quote(body: MessageBody, t: T, locale: string) {
  const m = body.message;
  const when = new Date(m.date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const head = t("mail.quoteHeader", { date: when, name: m.fromName || m.from });
  const inner = body.html ?? textToHtml(body.text);
  return `<div><br></div><div>${esc(head)}</div><blockquote type="cite">${inner}</blockquote>`;
}

const prefixed = (subject: string, p: string) => (new RegExp(`^\\s*${p}:`, "i").test(subject) ? subject : `${p}: ${subject}`);

export function replyFrom(body: MessageBody, accounts: Account[], all: boolean, t: T, locale: string): Partial<ComposeState> {
  const m = body.message;
  const a = accounts.find((x) => x.id === m.accountId);
  const own = ownAddresses(accounts);
  const sentByMe = own.has(m.from.toLowerCase());
  let to: Person[] = sentByMe ? m.to : [{ name: m.fromName, address: m.replyTo || m.from }];
  let cc: Person[] = [];
  if (all) {
    const seen = new Set(to.map((p) => p.address.toLowerCase()));
    cc = [...(sentByMe ? [] : m.to), ...m.cc].filter((p) => {
      const k = p.address.toLowerCase();
      if (own.has(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  to = to.filter((p) => p.address);
  return {
    kind: "reply",
    accountId: m.accountId,
    from: replySender(a, body),
    to,
    cc,
    subject: prefixed(m.subject, "Re"),
    html: `<div><br></div>${signatureHtml(a, replySender(a, body))}${quote(body, t, locale)}`,
    replyToId: m.id,
  };
}

export function forwardFrom(body: MessageBody, accounts: Account[], t: T, locale: string): Partial<ComposeState> {
  const m = body.message;
  const a = accounts.find((x) => x.id === m.accountId);
  const when = new Date(m.date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const head =
    `<div><br></div>${signatureHtml(a, replySender(a, body))}<div><br></div><div>${esc(t("mail.forwardHeader"))}</div>` +
    `<div>${esc(t("mail.field.from"))}: ${esc(m.fromName ? `${m.fromName} <${m.from}>` : m.from)}</div>` +
    `<div>${esc(t("mail.field.date"))}: ${esc(when)}</div>` +
    `<div>${esc(t("mail.field.subject"))}: ${esc(m.subject)}</div>` +
    `<div>${esc(t("mail.field.to"))}: ${esc(m.to.map((p) => p.address).join(", "))}</div><div><br></div>`;
  return {
    kind: "forward",
    accountId: m.accountId,
    from: replySender(a, body),
    subject: prefixed(m.subject, "Fwd"),
    html: head + (body.html ?? textToHtml(body.text)),
    replyToId: m.id,
    attachments: body.attachments.map((x: Attachment) => ({ key: `${m.id}-${x.part}`, name: x.name, size: x.size, type: x.type, message: m.id, part: x.part })),
  };
}

export function draftFrom(body: MessageBody): Partial<ComposeState> {
  const m = body.message;
  return {
    kind: "new",
    accountId: m.accountId,
    from: m.from,
    to: m.to,
    cc: m.cc,
    subject: m.subject,
    html: body.html ?? textToHtml(body.text),
    fromDraftMessage: m.id,
    attachments: body.attachments.map((x) => ({ key: `${m.id}-${x.part}`, name: x.name, size: x.size, type: x.type, message: m.id, part: x.part })),
  };
}
