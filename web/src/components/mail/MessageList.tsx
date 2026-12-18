import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { Archive, Clock, CornerUpLeft, CornerUpRight, Mail, MailOpen, Paperclip, Star, Trash2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { accountName, displayName, initials, listDate, senderColor, type Account, type MessageSummary } from "@/lib/mail";
import { cn } from "@/components/ui";
import { usePref } from "@/lib/prefs";

/** Addresses without a picture this session (no second request). */
const noPicture = new Set<string>();

export function SenderAvatar({ name, address, className }: { name: string; address: string; className?: string }) {
  const [on] = usePref<boolean>("mail.senderImages", true);
  const key = address.toLowerCase();
  const [failed, setFailed] = useState(() => noPicture.has(key));
  if (on && key && !failed)
    return (
      <img
        src={`/api/mail/avatar?address=${encodeURIComponent(key)}`}
        alt=""
        loading="lazy"
        onError={() => {
          noPicture.add(key);
          setFailed(true);
        }}
        className={cn("inline-block size-9 shrink-0 rounded-full border border-line bg-white object-contain", className)}
      />
    );
  return (
    <span
      className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-full text-[13px] font-bold text-white", className)}
      style={{ background: senderColor(address || name) }}
    >
      {initials(name || address)}
    </span>
  );
}

export type SwipeKind = "delete" | "archive" | "read" | "flag" | "none";

/**
 * Swipe on touch screens. Rows carry `touch-action: pan-y`, so a sideways finger stays with the row
 * (iOS would otherwise take the gesture and cancel it) while vertical scrolling still works.
 * Far enough → the row flies out and the action runs.
 */
function useSwipe(onLeft: (() => void) | undefined, onRight: (() => void) | undefined) {
  const [dx, setDx] = useState(0);
  const [flying, setFlying] = useState<0 | 1 | -1>(0);
  const start = useRef<{ x: number; y: number; id: number; locked?: "x" | "y"; dx: number } | null>(null);
  const width = useRef(360);
  const handlers = {
    onPointerDown: (e: RPointerEvent) => {
      if (e.pointerType !== "touch" || flying) return;
      start.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dx: 0 };
      width.current = (e.currentTarget as HTMLElement).offsetWidth || 360;
    },
    onPointerMove: (e: RPointerEvent) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      const x = e.clientX - s.x;
      const y = e.clientY - s.y;
      if (!s.locked) {
        if (Math.abs(x) > 8 && Math.abs(x) > Math.abs(y) * 1.2) {
          s.locked = "x";
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } else if (Math.abs(y) > 10) s.locked = "y";
      }
      if (s.locked === "x") {
        const v = Math.max(onLeft ? -width.current : 0, Math.min(onRight ? width.current * 0.6 : 0, x));
        s.dx = v;
        setDx(v);
      }
    },
    onPointerUp: () => {
      const s = start.current;
      start.current = null;
      const d = s?.dx ?? 0;
      if (s?.locked === "x" && d < -Math.min(110, width.current * 0.3) && onLeft) {
        // Flies out to the left, then the list drops it.
        setFlying(-1);
        setDx(-width.current);
        window.setTimeout(onLeft, 180);
        window.setTimeout(() => {
          setFlying(0);
          setDx(0);
        }, 900);
        return;
      }
      if (s?.locked === "x" && d > 80 && onRight) onRight();
      setDx(0);
    },
    onPointerCancel: () => {
      start.current = null;
      setDx(0);
    },
  };
  return { dx, flying, handlers, swiping: () => start.current?.locked === "x" };
}

function SwipeBack({ kind, dx, unread, flagged }: { kind: SwipeKind; dx: number; unread: boolean; flagged: boolean }) {
  const icon = {
    delete: <Trash2 className="size-5" />,
    archive: <Archive className="size-5" />,
    read: unread ? <MailOpen className="size-5" /> : <Mail className="size-5" />,
    flag: <Star className={cn("size-5", !flagged && "fill-white")} />,
    none: null,
  }[kind];
  const bg = { delete: "bg-danger", archive: "bg-accent-2", read: "bg-accent", flag: "bg-[#f97316]", none: "bg-surface-2" }[kind];
  return (
    <div className={cn("absolute inset-0 flex items-center px-6 text-white", dx > 0 ? "justify-start" : "justify-end", bg)}>
      <span style={{ transform: `scale(${Math.min(1.15, 0.7 + Math.abs(dx) / 260)})` }} className="transition-transform">
        {icon}
      </span>
    </div>
  );
}

export function MessageRow({
  m, account, allAccounts, active, selected, selecting, showAccount, onOpen, onToggleSelect, onSwipeLeft, onSwipeRight, swipeLeft = "delete", swipeRight = "read", onContext, onDragStart,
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
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  /** What the swipe does (icon and colour behind the row). */
  swipeLeft?: SwipeKind;
  swipeRight?: SwipeKind;
  onContext: (x: number, y: number) => void;
  /** Mouse/trackpad drag onto a folder. */
  onDragStart?: (e: React.DragEvent) => void;
}) {
  const { t, locale } = useT();
  const { dx, flying, handlers, swiping } = useSwipe(selecting || swipeLeft === "none" ? undefined : onSwipeLeft, selecting || swipeRight === "none" ? undefined : onSwipeRight);
  const ownSent = m.role === "sent" || m.role === "drafts";
  const who = ownSent ? (m.to[0] ? `${t("mail.to")} ${displayName(m.to[0])}` : t("mail.noRecipient")) : m.fromName || m.from;
  const unread = m.unreadCount > 0;
  const longPress = useRef<number | undefined>(undefined);
  return (
    <div className="relative overflow-hidden">
      {dx !== 0 && <SwipeBack kind={dx > 0 ? swipeRight : swipeLeft} dx={dx} unread={unread} flagged={m.flaggedAny} />}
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
        onTouchCancel={() => window.clearTimeout(longPress.current)}
        onTouchEnd={() => window.clearTimeout(longPress.current)}
        style={{
          transform: dx ? `translateX(${dx}px)` : undefined,
          transition: flying ? "transform .18s ease-in" : dx ? "none" : "transform .2s ease-out",
          WebkitTouchCallout: "none",
          touchAction: "pan-y",
        }}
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

