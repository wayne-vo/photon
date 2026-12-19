import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { Archive, Clock, CornerUpLeft, CornerUpRight, Mail, MailOpen, Paperclip, Star, Trash2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { accountName, displayName, initials, listDate, senderColor, type Account, type MessageSummary } from "@/lib/mail";
import { cn } from "@/components/ui";
import { usePref } from "@/lib/prefs";
import { EASE_OUT_FAST, haptic, SPRING } from "@/lib/motion";
import { dropTargetVisible, longPressDragHandlers, touchDragging, touchLifted } from "@/lib/touchDrag";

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
 * The row follows the finger 1:1, gets heavier past the end (rubber band), and a quick flick counts
 * as much as a long pull. Released past the mark, the row flies out in the direction it was going,
 * then the list closes the gap (see useFlipList); otherwise it springs back.
 */
function useSwipe(onLeft: (() => void) | undefined, onRight: (() => void) | undefined) {
  const [dx, setDx] = useState(0);
  const [mode, setMode] = useState<"drag" | "back" | "fly">("back");
  const [armed, setArmed] = useState(false);
  /** Which side's background shows; stays while the row springs back. */
  const [side, setSide] = useState<-1 | 0 | 1>(0);
  const settle = useRef<number | undefined>(undefined);
  const justSwiped = useRef(false);
  const start = useRef<{ x: number; y: number; id: number; locked?: "x" | "y"; dx: number; samples: { t: number; x: number }[]; armed: boolean } | null>(null);
  const width = useRef(360);
  const flyTimer = useRef<number[]>([]);
  useEffect(() => () => flyTimer.current.forEach((h) => window.clearTimeout(h)), []);
  const threshold = () => Math.min(120, width.current * 0.32);

  const rubber = (x: number, limit: number) => {
    // Free up to the limit, then increasingly heavy.
    const a = Math.abs(x);
    if (a <= limit) return x;
    const over = a - limit;
    return Math.sign(x) * (limit + (over * 0.35) / (1 + over / 300));
  };
  const reset = () => {
    setMode("back");
    setDx(0);
    setArmed(false);
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => setSide(0), 520);
  };

  const handlers = {
    onPointerDown: (e: RPointerEvent) => {
      if (e.pointerType !== "touch" || mode === "fly") return;
      start.current = { x: e.clientX, y: e.clientY, id: e.pointerId, dx: 0, samples: [{ t: e.timeStamp, x: e.clientX }], armed: false };
      width.current = (e.currentTarget as HTMLElement).offsetWidth || 360;
    },
    onPointerMove: (e: RPointerEvent) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      // A long press lifted the row for dragging onto a folder: no swipe.
      if (touchLifted()) {
        start.current = null;
        if (s.locked === "x") reset();
        return;
      }
      const x = e.clientX - s.x;
      const y = e.clientY - s.y;
      if (!s.locked) {
        if (Math.abs(x) > 8 && Math.abs(x) > Math.abs(y) * 1.2 && ((x < 0 && onLeft) || (x > 0 && onRight))) {
          s.locked = "x";
          s.x = e.clientX - Math.sign(x) * 8; // no jump when the lock kicks in
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          setMode("drag");
        } else if (Math.abs(y) > 10) s.locked = "y";
      }
      if (s.locked !== "x") return;
      s.samples.push({ t: e.timeStamp, x: e.clientX });
      if (s.samples.length > 6) s.samples.shift();
      const raw = e.clientX - s.x;
      let v = raw < 0 ? (onLeft ? rubber(raw, width.current * 0.75) : raw / 6) : onRight ? rubber(raw, width.current * 0.45) : raw / 6;
      v = Math.max(-width.current, Math.min(width.current, v));
      s.dx = v;
      if (v !== 0) {
        window.clearTimeout(settle.current);
        setSide(v < 0 ? -1 : 1);
      }
      const isArmed = Math.abs(v) > threshold() && (v < 0 ? !!onLeft : !!onRight);
      if (isArmed !== s.armed) {
        s.armed = isArmed;
        setArmed(isArmed);
        if (isArmed) haptic();
      }
      setDx(v);
    },
    onPointerUp: (e: RPointerEvent) => {
      const s = start.current;
      start.current = null;
      if (!s || s.locked !== "x") return;
      // The click that follows this pointerup must not open the mail.
      justSwiped.current = true;
      window.setTimeout(() => (justSwiped.current = false), 350);
      const d = s.dx;
      // Speed over the last few moves (px per ms); a flick counts like a long pull.
      const first = s.samples[0];
      const dt = Math.max(1, e.timeStamp - first.t);
      const vel = (e.clientX - first.x) / dt;
      const flickLeft = vel < -0.55 && d < -36;
      const flickRight = vel > 0.55 && d > 36;
      if (onLeft && d < 0 && (d < -threshold() || flickLeft)) {
        if (!s.armed) haptic();
        setMode("fly");
        setDx(-width.current - 24);
        // The action runs while the row is still on its way out; the list then closes the gap.
        flyTimer.current.push(window.setTimeout(onLeft, 170));
        // Safety net: if the row is still here much later (action failed), bring it back.
        flyTimer.current.push(window.setTimeout(reset, 5000));
        return;
      }
      if (onRight && d > 0 && (d > threshold() * 0.75 || flickRight)) {
        if (!s.armed) haptic();
        onRight();
      }
      reset();
    },
    onPointerCancel: () => {
      start.current = null;
      reset();
    },
  };
  return { dx, mode, armed, side, handlers, swiping: () => start.current?.locked === "x" || justSwiped.current };
}

function SwipeBack({ kind, side, dx, armed, unread, flagged }: { kind: SwipeKind; side: -1 | 1; dx: number; armed: boolean; unread: boolean; flagged: boolean }) {
  const icon = {
    delete: <Trash2 className="size-[22px]" />,
    archive: <Archive className="size-[22px]" />,
    read: unread ? <MailOpen className="size-[22px]" /> : <Mail className="size-[22px]" />,
    flag: <Star className={cn("size-[22px]", !flagged && "fill-white")} />,
    none: null,
  }[kind];
  const bg = { delete: "bg-danger", archive: "bg-accent-2", read: "bg-accent", flag: "bg-[#f97316]", none: "bg-surface-2" }[kind];
  const a = Math.abs(dx);
  // The icon waits at the edge, then rides along with the row once the swipe is armed.
  const follow = armed ? Math.max(0, a - 76) : 0;
  return (
    <div className={cn("absolute inset-0 flex items-center px-7 text-white", side > 0 ? "justify-start" : "justify-end", bg)}>
      <span
        style={{
          transform: `translateX(${side > 0 ? follow : -follow}px) scale(${armed ? 1.12 : Math.min(0.95, 0.55 + a / 180)})`,
          opacity: Math.min(1, a / 60),
          transition: `transform .32s ${SPRING}, opacity .15s linear`,
        }}
      >
        {icon}
      </span>
    </div>
  );
}

export function MessageRow({
  m, account, allAccounts, active, selected, selecting, showAccount, onOpen, onToggleSelect, onSwipeLeft, onSwipeRight, swipeLeft = "delete", swipeRight = "read", onContext, onDragStart, dragLabel,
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
  /** Drag onto a folder – mouse/trackpad natively, a finger after a long press (lib/touchDrag.ts). */
  onDragStart?: (e: React.DragEvent) => void;
  /** Text of the bubble under the finger while dragging. */
  dragLabel?: () => string;
}) {
  const { t, locale } = useT();
  const { dx, mode, armed, side, handlers, swiping } = useSwipe(selecting || swipeLeft === "none" ? undefined : onSwipeLeft, selecting || swipeRight === "none" ? undefined : onSwipeRight);
  const ownSent = m.role === "sent" || m.role === "drafts";
  const who = ownSent ? (m.to[0] ? `${t("mail.to")} ${displayName(m.to[0])}` : t("mail.noRecipient")) : m.fromName || m.from;
  const unread = m.unreadCount > 0;
  // Long press: lifts the row for dropping onto a folder (iPad, wide windows); letting go without
  // moving – or on the iPhone, where no folder is in sight – opens the menu as before.
  const latest = useRef({ onContext, dragLabel, canDrag: !!onDragStart });
  latest.current = { onContext, dragLabel, canDrag: !!onDragStart };
  const press = useRef<ReturnType<typeof longPressDragHandlers> | null>(null);
  press.current ??= longPressDragHandlers({
    label: () => latest.current.dragLabel?.() ?? "",
    onHold: (x, y) => latest.current.onContext(x, y),
    // A folder in sight, or a mail view that opens its folders for the drop (iPad).
    canLift: () => latest.current.canDrag && (dropTargetVisible() || !!document.querySelector("[data-drop-drawer]")),
  });
  return (
    <div data-flip={m.id} className="relative z-[1] overflow-hidden bg-surface">
      {side !== 0 && <SwipeBack kind={side > 0 ? swipeRight : swipeLeft} side={side} dx={dx} armed={armed || mode === "fly"} unread={unread} flagged={m.flaggedAny} />}
      <div
        {...handlers}
        role="button"
        tabIndex={-1}
        data-id={m.id}
        draggable={!!onDragStart}
        onDragStart={onDragStart}
        onClick={(e) => {
          if (swiping() || touchDragging()) return;
          if (selecting || e.metaKey || e.ctrlKey || e.shiftKey) onToggleSelect(e.shiftKey);
          else onOpen();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onContext(e.clientX, e.clientY);
        }}
        onTouchStart={press.current.onTouchStart}
        onTouchMove={press.current.onTouchMove}
        onTouchCancel={press.current.onTouchCancel}
        onTouchEnd={press.current.onTouchEnd}
        style={{
          transform: dx ? `translate3d(${dx}px,0,0)` : undefined,
          transition: mode === "fly" ? `transform .26s ${EASE_OUT_FAST}` : mode === "drag" ? "none" : `transform .5s ${SPRING}, background-color .2s`,
          willChange: mode === "drag" ? "transform" : undefined,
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

