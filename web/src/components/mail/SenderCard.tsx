import { dateText } from "@/lib/intl";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookUser, Filter, Mail, PenSquare, Search, Star, X } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { useContactByAddress } from "@/lib/dav";
import { boxPath, invalidateMail } from "@/lib/mail";
import { openCompose } from "@/lib/compose";
import { SenderAvatar } from "./MessageList";
import { cn } from "@/components/ui";

/** Who wrote this: picture, contact, how often, last subjects – with the usual actions. One at a time; <SenderCardHost /> in the Shell. */
type Card = { x: number; y: number; name: string; address: string } | null;
let current: Card = null;
const listeners = new Set<() => void>();
export function showSenderCard(x: number, y: number, p: { name: string; address: string }) {
  current = { x, y, ...p };
  listeners.forEach((l) => l());
}
const hide = () => {
  current = null;
  listeners.forEach((l) => l());
};

interface SenderInfo {
  address: string;
  name: string;
  vip: boolean;
  blocked: boolean;
  received: number;
  unread: number;
  first: number | null;
  last: number | null;
  sent: number;
  recent: { id: number; subject: string; date: number }[];
}

function CardView({ c }: { c: NonNullable<Card> }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: c.x, top: c.y });
  const info = useQuery({ queryKey: ["mail", "sender", c.address], queryFn: () => api<SenderInfo>(`/mail/sender?address=${encodeURIComponent(c.address)}`) });
  const contact = useContactByAddress(c.address);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(c.x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(c.y + 8, window.innerHeight - r.height - 8)) });
  }, [c.x, c.y, info.data, contact.data]);
  useEffect(() => {
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && hide();
    const key = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, []);
  const d = info.data;
  const name = contact.data?.name || c.name || d?.name || c.address;
  const go = (path: string, state?: unknown) => {
    hide();
    navigate(path, state ? { state } : undefined);
  };
  const btn = (icon: React.ReactNode, label: string, on: () => void, active = false) => (
    <button onClick={on} className={cn("flex flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11.5px] font-semibold hover:bg-surface-2", active ? "text-accent" : "text-muted")}>
      <span className="[&>svg]:size-[18px]">{icon}</span>
      {label}
    </button>
  );
  return (
    <div ref={ref} className="fixed z-[70] w-[320px] max-w-[calc(100vw-16px)] rounded-3xl border border-line bg-surface p-4 shadow-float animate-fade-up" style={pos}>
      <button onClick={hide} className="absolute top-3 right-3 rounded-lg p-1 text-subtle hover:text-fg"><X className="size-4" /></button>
      <div className="flex items-center gap-3">
        <SenderAvatar name={name} address={c.address} className="size-14 text-[18px]" />
        <div className="min-w-0 flex-1 pr-5">
          <div className="truncate text-[16px] font-bold">{name}</div>
          <div className="truncate text-[13px] text-muted">{c.address}</div>
          {contact.data?.org && <div className="truncate text-[12.5px] text-subtle">{contact.data.org}</div>}
        </div>
      </div>
      {d && (
        <div className="mt-3 grid grid-cols-3 gap-2 rounded-2xl bg-surface-2 p-2 text-center">
          <div><div className="text-[16px] font-bold">{d.received}</div><div className="text-[11px] text-subtle">{t("sender.received")}</div></div>
          <div><div className="text-[16px] font-bold">{d.sent}</div><div className="text-[11px] text-subtle">{t("sender.sent")}</div></div>
          <div>
            <div className="text-[13px] leading-6 font-bold">{d.first ? dateText(new Date(d.first), locale, { month: "short", year: "numeric" }) : "–"}</div>
            <div className="text-[11px] text-subtle">{t("sender.since")}</div>
          </div>
        </div>
      )}
      {contact.data?.phones[0] && (
        <a href={`tel:${contact.data.phones[0].value.replace(/[^\d+]/g, "")}`} className="mt-2 block text-[13.5px] font-semibold text-accent">{contact.data.phones[0].value}</a>
      )}
      <div className="mt-3 grid grid-cols-5 gap-1">
        {btn(<PenSquare />, t("sender.write"), () => { hide(); openCompose({ to: [{ name, address: c.address }] }); })}
        {btn(<Search />, t("sender.all"), () => {
          hide();
          const inMail = location.pathname === "/" || location.pathname.startsWith("/m/");
          if (!inMail) navigate("/");
          window.setTimeout(() => window.dispatchEvent(new CustomEvent("photon:search", { detail: c.address })), inMail ? 0 : 400);
        })}
        {btn(<BookUser />, contact.data ? t("sender.contact") : t("sender.addContact"), () => {
          if (contact.data) return go(`/contacts/${contact.data.id}`);
          const parts = name.split(/\s+/);
          go("/contacts/new", { prefill: { given: parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0], family: parts.length > 1 ? parts.at(-1) : "", emails: [{ type: "home", value: c.address }] } });
        })}
        {btn(<Star />, "VIP", async () => {
          await api("/mail/contacts", { method: "PATCH", body: { address: c.address, name, vip: !d?.vip } }).catch(() => undefined);
          void qc.invalidateQueries({ queryKey: ["mail", "sender", c.address] });
          void invalidateMail(qc);
        }, !!d?.vip)}
        {btn(<Filter />, t("sender.rule"), () => go("/settings/rules", { prefill: { name, conditions: [{ field: "from", op: "contains", value: c.address }], actions: { read: false } } }))}
      </div>
      {!!d?.recent.length && (
        <div className="mt-3 border-t border-line pt-2">
          {d.recent.map((r) => (
            <button key={r.id} onClick={() => go(boxPath("inbox", r.id))} className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left hover:bg-surface-2">
              <Mail className="size-3.5 shrink-0 text-subtle" />
              <span className="min-w-0 flex-1 truncate text-[13px]">{r.subject || t("mail.noSubject")}</span>
              <span className="shrink-0 text-[11.5px] text-subtle">{dateText(new Date(r.date), locale, { day: "numeric", month: "short" })}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SenderCardHost() {
  const c = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
  return c ? <CardView key={c.address + c.x} c={c} /> : null;
}
