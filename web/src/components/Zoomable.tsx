import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";

/**
 * Pinch, double-tap, wheel and drag zoom for a single picture.
 * The page itself has a fixed scale (see main.tsx), so zooming happens here with a transform.
 *
 * Touch:  two fingers pinch, one finger pans while zoomed, double tap zooms in/out.
 * Mouse:  wheel or trackpad pinch zooms at the pointer, drag pans while zoomed, double click toggles.
 */

/** True while a zoom gesture runs or a picture is zoomed in – viewers then skip their swipe navigation. */
let swipeBlocked = false;
export function zoomBlocksSwipe() {
  return swipeBlocked;
}

const DOUBLE_TAP_ZOOM = 2.5;

export function Zoomable({
  children,
  className,
  max = 6,
  onZoomChange,
  onTap,
}: {
  children: ReactNode;
  className?: string;
  max?: number;
  /** Called with the new scale when a gesture ends (e.g. to load a sharper image). */
  onZoomChange?: (scale: number) => void;
  /** A single tap or click (not part of a double tap or a drag) – e.g. to show/hide the viewer's bars. */
  onTap?: () => void;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const view = useRef({ s: 1, x: 0, y: 0 });
  const [zoomed, setZoomed] = useState(false);
  const onZoomRef = useRef(onZoomChange);
  onZoomRef.current = onZoomChange;
  const onTapRef = useRef(onTap);
  onTapRef.current = onTap;

  useEffect(() => {
    const el = outer.current;
    const content = inner.current;
    if (!el || !content) return;

    const clamp = (s: number, x: number, y: number) => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      s = Math.min(max, Math.max(1, s));
      return { s, x: Math.min(0, Math.max(w - w * s, x)), y: Math.min(0, Math.max(h - h * s, y)) };
    };
    const apply = (next: { s: number; x: number; y: number }, animate = false) => {
      view.current = next;
      content.style.transition = animate ? "transform 220ms ease-out" : "";
      content.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.s})`;
    };
    const settle = () => {
      const v = view.current;
      if (v.s < 1.02) apply({ s: 1, x: 0, y: 0 }, true);
      const isZoomed = view.current.s > 1;
      setZoomed(isZoomed);
      onZoomRef.current?.(view.current.s);
    };
    /** Zoom to scale s keeping the point (px, py) – relative to the container – in place. */
    const zoomAt = (s: number, px: number, py: number, animate = false) => {
      const v = view.current;
      const cx = (px - v.x) / v.s;
      const cy = (py - v.y) / v.s;
      const ns = Math.min(max, Math.max(1, s));
      apply(clamp(ns, px - cx * ns, py - cy * ns), animate);
    };
    const local = (clientX: number, clientY: number) => {
      const r = el.getBoundingClientRect();
      return { x: clientX - r.left, y: clientY - r.top };
    };

    // ---- touch --------------------------------------------------------------------------
    let pinch: { d0: number; s0: number; cx: number; cy: number } | null = null;
    let pan: { px: number; py: number; x0: number; y0: number } | null = null;
    let tap: { x: number; y: number; t: number; moved: boolean } | null = null;
    let lastTap: { x: number; y: number; t: number } | null = null;
    let tapTimer = 0;
    let lastTouch = 0;

    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => local((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);

    const startPan = (t: Touch) => {
      pan = { px: t.clientX, py: t.clientY, x0: view.current.x, y0: view.current.y };
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1 && view.current.s <= 1 && !pinch) swipeBlocked = false;
      if (e.touches.length >= 2) {
        const m = mid(e.touches);
        const v = view.current;
        pinch = { d0: dist(e.touches), s0: v.s, cx: (m.x - v.x) / v.s, cy: (m.y - v.y) / v.s };
        pan = null;
        tap = null;
        swipeBlocked = true;
        content.style.transition = "";
      } else {
        const t = e.touches[0];
        tap = { x: t.clientX, y: t.clientY, t: Date.now(), moved: false };
        if (view.current.s > 1) {
          swipeBlocked = true;
          startPan(t);
        }
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (tap && e.touches.length === 1 && Math.hypot(e.touches[0].clientX - tap.x, e.touches[0].clientY - tap.y) > 10) tap.moved = true;
      if (pinch && e.touches.length >= 2) {
        e.preventDefault();
        const m = mid(e.touches);
        // Allow a little below 1 while pinching for feedback; settle() springs back.
        const s = Math.min(max, Math.max(0.85, (pinch.s0 * dist(e.touches)) / pinch.d0));
        const next = { s, x: m.x - pinch.cx * s, y: m.y - pinch.cy * s };
        apply(s >= 1 ? clamp(s, next.x, next.y) : next);
      } else if (pan && e.touches.length === 1) {
        e.preventDefault();
        const t = e.touches[0];
        apply(clamp(view.current.s, pan.x0 + t.clientX - pan.px, pan.y0 + t.clientY - pan.py));
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      lastTouch = Date.now();
      if (pinch && e.touches.length < 2) {
        pinch = null;
        if (e.touches.length === 1 && view.current.s > 1) startPan(e.touches[0]);
        if (e.touches.length === 0) settle();
        return;
      }
      if (e.touches.length > 0) return;
      if (pan) {
        pan = null;
        settle();
      }
      // Double tap
      if (tap && !tap.moved && Date.now() - tap.t < 300) {
        const now = Date.now();
        if (lastTap && now - lastTap.t < 320 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 40) {
          window.clearTimeout(tapTimer);
          const p = local(tap.x, tap.y);
          if (view.current.s > 1) apply({ s: 1, x: 0, y: 0 }, true);
          else zoomAt(DOUBLE_TAP_ZOOM, p.x, p.y, true);
          swipeBlocked = view.current.s > 1;
          lastTap = null;
          settle();
        } else {
          lastTap = { x: tap.x, y: tap.y, t: now };
          // Wait whether a second tap follows before treating it as a single tap.
          window.clearTimeout(tapTimer);
          tapTimer = window.setTimeout(() => onTapRef.current?.(), 300);
        }
      }
      tap = null;
    };

    // ---- mouse / trackpad -------------------------------------------------------------------
    let settleTimer = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e.clientX, e.clientY);
      const v = view.current;
      // Trackpad pinch arrives as ctrl+wheel; a mouse wheel has big steps; a trackpad scroll has small ones.
      const mouseWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50);
      if (e.ctrlKey || mouseWheel) {
        zoomAt(v.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002) * (e.deltaMode === 1 ? 33 : 1)), p.x, p.y);
      } else if (v.s > 1) {
        apply(clamp(v.s, v.x - e.deltaX, v.y - e.deltaY));
      } else return;
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(settle, 150);
    };
    let dragged = false;
    let drag: { px: number; py: number; x0: number; y0: number; moved: boolean } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      dragged = false;
      if (e.pointerType !== "mouse" || e.button !== 0 || view.current.s <= 1) return;
      drag = { px: e.clientX, py: e.clientY, x0: view.current.x, y0: view.current.y, moved: false };
      el.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!drag) return;
      if (Math.hypot(e.clientX - drag.px, e.clientY - drag.py) > 3) drag.moved = true;
      apply(clamp(view.current.s, drag.x0 + e.clientX - drag.px, drag.y0 + e.clientY - drag.py));
    };
    const onPointerUp = () => {
      dragged = !!drag?.moved;
      drag = null;
    };
    // Clicks are handled here: touch taps above (with the double-tap delay), mouse clicks unless they ended a drag.
    const onClickCapture = (e: MouseEvent) => {
      e.stopPropagation();
      if (Date.now() - lastTouch < 800 || dragged) return;
      onTapRef.current?.();
    };
    const onDblClick = (e: MouseEvent) => {
      const p = local(e.clientX, e.clientY);
      if (view.current.s > 1) apply({ s: 1, x: 0, y: 0 }, true);
      else zoomAt(DOUBLE_TAP_ZOOM, p.x, p.y, true);
      settle();
    };
    const onResize = () => apply(clamp(view.current.s, view.current.x, view.current.y));

    const opts = { passive: false } as const;
    el.addEventListener("touchstart", onTouchStart, opts);
    el.addEventListener("touchmove", onTouchMove, opts);
    el.addEventListener("touchend", onTouchEnd, opts);
    el.addEventListener("touchcancel", onTouchEnd, opts);
    el.addEventListener("wheel", onWheel, opts);
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerUp);
    el.addEventListener("click", onClickCapture, true);
    el.addEventListener("dblclick", onDblClick);
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(settleTimer);
      window.clearTimeout(tapTimer);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("click", onClickCapture, true);
      el.removeEventListener("dblclick", onDblClick);
      window.removeEventListener("resize", onResize);
      swipeBlocked = false;
    };
  }, [max]);

  return (
    <div ref={outer} className={cn("absolute inset-0 touch-none overflow-hidden select-none", zoomed && "cursor-grab active:cursor-grabbing", className)}>
      <div ref={inner} className="absolute inset-0 flex origin-top-left items-center justify-center will-change-transform">
        {children}
      </div>
    </div>
  );
}
