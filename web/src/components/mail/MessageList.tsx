import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { Archive, Clock, CornerUpLeft, CornerUpRight, Mail, MailOpen, Paperclip, Star, Trash2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { accountName, displayName, initials, listDate, senderColor, type Account, type MessageSummary } from "@/lib/mail";
import { cn } from "@/components/ui";

export function SenderAvatar({ name, address, className }: { name: string; address: string; className?: string }) {
  return (
    <span
      className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-full text-[13px] font-bold text-white", className)}
      style={{ background: senderColor(address || name) }}
    >
      {initials(name || address)}
    </span>
  );
}

/** Swipe on touch screens: right = read/unread, left = archive (or delete). */
function useSwipe(onLeft: () => void, onRight: () => void) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; id: number; locked?: "x" | "y" } | null>(null);
  const handlers = {
    onPointerDown: (e: RPointerEvent) => {
      if (e.pointerType !== "touch") return;
      start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    },
    onPointerMove: (e: RPointerEvent) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      const x = e.clientX - s.x;
      const y = e.clientY - s.y;
      if (!s.locked) {
        if (Math.abs(x) > 10 && Math.abs(x) > Math.abs(y) * 1.4) {
          s.locked = "x";
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } else if (Math.abs(y) > 10) s.locked = "y";
      }
      if (s.locked === "x") setDx(Math.max(-160, Math.min(140, x)));
    },
    onPointerUp: () => {
      const s = start.current;
      start.current = null;
      if (s?.locked === "x") {
        if (dx < -90) onLeft();
        else if (dx > 80) onRight();
      }
      setDx(0);
    },
    onPointerCancel: () => {
      start.current = null;
      setDx(0);
    },
  };
  return { dx, handlers, swiping: () => !!start.current?.locked && start.current.locked === "x" };
}

export function MessageRow({
  m, account, allAccounts, active, selected, selecting, showAccount, onOpen, onToggleSelect, onSwipeLeft, onSwipeRight, onContext, onDragStart,
}: {
  m: MessageSummary;
  account?: Account;
  allAccounts?: Account[];
  active: boolean;
  selected: boolean;
  selecting: boolean;
  showAccount: boolean;
  onOpen: () => void;
  onToggleSelect: (shift: boolean) => void;
  onSwipeLeft: () => void;
  onSwipeRight: () => void;
  onContext: (x: number, y: number) => void;
  /** Mouse/trackpad drag onto a folder. */
  onDragStart?: (e: React.DragEvent) => void;
}) {
  const { t, locale } = useT();
  const { dx, handlers, swiping } = useSwipe(onSwipeLeft, onSwipeRight);
  const ownSent = m.role === "sent" || m.role === "drafts";
  const who = ownSent ? (m.to[0] ? `${t("mail.to")} ${displayName(m.to[0])}` : t("mail.noRecipient")) : m.fromName || m.from;
  const unread = m.unreadCount > 0;
  const longPress = useRef<number | undefined>(undefined);
  return (
    <div className="relative overflow-hidden">
      {dx !== 0 && (
        <div className={cn("absolute inset-0 flex items-center px-5 text-white", dx > 0 ? "justify-start bg-[#3b82f6]" : "justify-end bg-accent-2")}>
          {dx > 0 ? (unread ? <MailOpen className="size-5" /> : <Mail className="size-5" />) : <Archive className="size-5" />}
        </div>
      )}
      <div
        {...handlers}
        role="button"
        tabIndex={-1}
        data-id={m.id}
        draggable={!!onDragStart}
        onDragStart={onDragStart}
        onClick={(e) => {
          if (swiping()) return;
          if (selecting || e.metaKey || e.ctrlKey || e.shiftKey) onToggleSelect(e.shiftKey);
          else onOpen();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onContext(e.clientX, e.clientY);
        }}
        onTouchStart={(e) => {
          const p = e.touches[0];
          longPress.current = window.setTimeout(() => onContext(p.clientX, p.clientY), 550);
        }}
        onTouchMove={() => window.clearTimeout(longPress.current)}
        onTouchEnd={() => window.clearTimeout(longPress.current)}
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? "none" : "transform .2s ease-out", WebkitTouchCallout: "none" }}
        className={cn(
          "relative flex cursor-default gap-3 py-2.5 pr-4 pl-4 select-none",
          active ? "bg-accent-soft" : selected ? "bg-accent-soft/60" : "bg-surface hover:bg-surface-2",
        )}
      >
        <div className="relative mt-0.5">
          {selecting ? (
            <span className={cn("inline-flex size-9 items-center justify-center rounded-full border-2", selected ? "border-accent bg-accent text-white" : "border-line-strong")}>
              {selected && <span className="text-[15px] font-bold">✓</span>}
            </span>
          ) : (
            <SenderAvatar name={ownSent ? m.to[0]?.name || "" : m.fromName} address={ownSent ? m.to[0]?.address || "" : m.from} />
          )}
          {unread && !selecting && <span className="absolute -top-0.5 -left-0.5 size-3 rounded-full border-2 border-surface bg-accent" />}
        </div>
        <div className="min-w-0 flex-1">
          <span className="pointer-events-none absolute right-0 bottom-0 left-[64px] h-px bg-line" aria-hidden />
          <div className="flex items-baseline gap-2">
            <span className={cn("min-w-0 flex-1 truncate text-[15px]", unread ? "font-bold" : "font-semibold")}>
              {m.vip && <Star className="mr-1 mb-0.5 inline size-3.5 fill-[#eab308] text-[#eab308]" />}
              {who}
            </span>
            <span className={cn("shrink-0 text-[12.5px] tabular-nums", unread ? "font-semibold text-accent" : "text-subtle")}>{listDate(m.date, locale)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className={cn("min-w-0 flex-1 truncate text-[14px]", unread ? "font-semibold text-fg" : "text-fg/90")}>{m.subject || t("mail.noSubject")}</span>
            {m.count > 1 && <span className="shrink-0 rounded-md bg-surface-2 px-1.5 text-[11.5px] font-bold text-muted">{m.count}</span>}
            {m.answered && <CornerUpLeft className="size-3.5 shrink-0 text-subtle" />}
            {m.forwarded && <CornerUpRight className="size-3.5 shrink-0 text-subtle" />}
            {m.attachments && <Paperclip className="size-3.5 shrink-0 text-subtle" />}
            {m.snoozedUntil && <Clock className="size-3.5 shrink-0 text-accent-2" />}
            {m.flaggedAny && <FlagDot />}
          </div>
          <div className="mt-0.5 line-clamp-2 text-[13.5px] leading-snug text-muted">{m.preview || "\u00a0"}</div>
          {showAccount && account && (
            <div className="mt-1 flex items-center gap-1.5 text-[11.5px] font-semibold text-subtle">
              <span className="size-2 rounded-full" style={{ background: account.color }} />
              <span className="truncate">{accountName(account, allAccounts)}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FlagDot() {
  return <span className="inline-block size-2.5 shrink-0 rounded-full bg-[#f97316]" />;
}

/** Infinite scrolling: calls onMore when the sentinel comes into view. */
export function LoadMore({ onMore, active }: { onMore: () => void; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active || !ref.current) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && onMore(), { rootMargin: "600px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [active, onMore]);
  return <div ref={ref} className="h-6" />;
}

export const SwipeIcons = { Archive, Trash2, Mail, MailOpen };
