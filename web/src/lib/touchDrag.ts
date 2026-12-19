/**
 * Drag & drop with a finger (iPad, also phones), driving the same HTML drag handlers that mouse
 * and trackpad use. After a long press the item "lifts"; moving the finger then starts a drag:
 * a synthetic `dragstart` on the item fills a DataTransfer through its own onDragStart, and the
 * elements under the finger get `dragenter`/`dragover`/`dragleave`/`drop` like with a mouse.
 * So every drop target (folders, breadcrumbs, sidebar shortcuts, drives) works without changes.
 * Lifting the finger without moving keeps the old behaviour: the item menu opens.
 */

const MOVE_THRESHOLD = 8;
const EDGE = 70;

/** Synthetic drag events need the DragEvent and DataTransfer constructors (Safari ≥ 14.1). */
function supported() {
  try {
    new DragEvent("dragover", { dataTransfer: new DataTransfer() });
    return true;
  } catch {
    return false;
  }
}

let active: Session | null = null;

/** Finger movement allowed during the long press before it counts as scrolling. */
export const HOLD_SLOP = 10;

if (typeof document !== "undefined") {
  // Remember whether the finger or a mouse/trackpad is in use: CSS switches off iPadOS' native
  // drag for touch only (see .touch-input in index.css).
  document.addEventListener(
    "pointerdown",
    (e) => document.documentElement.classList.toggle("touch-input", e.pointerType === "touch"),
    { capture: true, passive: true },
  );
  // Must exist before the touch starts: WebKit decides at touchstart whether touchmove can be
  // cancelled at all. Listeners added later (and React's passive ones) cannot stop the page from
  // scrolling under a lifted item.
  document.addEventListener(
    "touchmove",
    (e) => {
      if (active && e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
}

/** True from the long press on (item lifted), also before the finger moves – gestures like swipe stand back. */
export function touchLifted() {
  return !!active;
}

/** Is any element marked `data-drop` (a place to drop onto) on screen right now? */
export function dropTargetVisible() {
  for (const el of document.querySelectorAll<HTMLElement>("[data-drop]")) {
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight)) continue;
    // Really on top, not hidden behind another layer (e.g. the folders under the phone's list).
    const hit = document.elementFromPoint(Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(window.innerHeight - 1, Math.max(0, r.top + r.height / 2)));
    if (hit && el.contains(hit)) return true;
  }
  return false;
}

/** True while a finger drag is running (lets click handlers ignore the release). */
export function touchDragging() {
  return !!active?.dragging;
}

interface Session {
  source: HTMLElement;
  start: { x: number; y: number };
  point: { x: number; y: number };
  dragging: boolean;
  dt: DataTransfer | null;
  target: Element | null;
  accepted: boolean;
  ghost: HTMLElement | null;
  raf: number;
  label: () => string;
  onHoldEnd: (x: number, y: number) => void;
  cleanup: () => void;
}

/**
 * Called when a long press fires on `source`. Takes over the rest of the touch: either a drag
 * (finger moves) or `onHoldEnd` (finger lifts in place). Returns false when not possible.
 */
export function liftForTouchDrag(source: HTMLElement, x: number, y: number, opts: { label: () => string; onHoldEnd: (x: number, y: number) => void }) {
  if (active || !supported()) return false;
  source.classList.add("touch-lifted");

  const onMove = (e: TouchEvent) => {
    const s = active;
    const t = e.touches[0];
    if (!s || !t) return;
    s.point = { x: t.clientX, y: t.clientY };
    // Once lifted the page must not scroll, also before the drag starts.
    if (e.cancelable) e.preventDefault();
    if (!s.dragging) {
      if (Math.hypot(t.clientX - s.start.x, t.clientY - s.start.y) < MOVE_THRESHOLD) return;
      begin(s);
    }
    // Edge scrolling is done by hand (tick in begin).
    hover(s);
  };
  const onEnd = (e: TouchEvent) => {
    const s = active;
    if (!s) return;
    if (s.dragging) {
      if (e.cancelable) e.preventDefault();
      finish(s, e.type === "touchend");
    } else if (e.type === "touchend") {
      s.onHoldEnd(s.point.x, s.point.y);
    }
    s.cleanup();
  };
  // A native drag (iPad lifts draggable elements by itself) would fight with this one.
  const blockNative = (e: DragEvent) => e.isTrusted && e.preventDefault();

  document.addEventListener("touchmove", onMove, { passive: false });
  document.addEventListener("touchend", onEnd, { passive: false });
  document.addEventListener("touchcancel", onEnd);
  document.addEventListener("dragstart", blockNative, true);

  active = {
    source,
    start: { x, y },
    point: { x, y },
    dragging: false,
    dt: null,
    target: null,
    accepted: false,
    ghost: null,
    raf: 0,
    label: opts.label,
    onHoldEnd: opts.onHoldEnd,
    cleanup: () => {
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
      document.removeEventListener("dragstart", blockNative, true);
      source.classList.remove("touch-lifted");
      const s = active;
      if (s) {
        cancelAnimationFrame(s.raf);
        s.ghost?.remove();
      }
      // Clicks that the release may still produce should see the drag as running.
      window.setTimeout(() => (active = null), 0);
    },
  };
  return true;
}

function fire(type: string, el: Element, s: Session, related?: Element | null) {
  const ev = new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    dataTransfer: s.dt,
    clientX: s.point.x,
    clientY: s.point.y,
    relatedTarget: related ?? null,
  });
  return el.dispatchEvent(ev);
}

function begin(s: Session) {
  s.dt = new DataTransfer();
  fire("dragstart", s.source, s);
  s.dragging = true;
  s.source.classList.add("touch-dragging");
  navigator.vibrate?.(8);

  const ghost = document.createElement("div");
  ghost.className = "touch-drag-ghost";
  ghost.textContent = s.label();
  document.body.appendChild(ghost);
  s.ghost = ghost;

  // Scroll the page while the finger rests near the top or bottom edge.
  const tick = () => {
    const y = s.point.y;
    const h = window.innerHeight;
    const dy = y < EDGE ? -Math.ceil((EDGE - y) / 6) : y > h - EDGE ? Math.ceil((y - (h - EDGE)) / 6) : 0;
    if (dy) {
      window.scrollBy(0, dy);
      hover(s);
    }
    s.raf = requestAnimationFrame(tick);
  };
  s.raf = requestAnimationFrame(tick);
}

function hover(s: Session) {
  if (s.ghost) s.ghost.style.transform = `translate(${s.point.x + 14}px, ${s.point.y - 44}px)`;
  const el = document.elementFromPoint(s.point.x, s.point.y);
  if (el !== s.target) {
    if (s.target) fire("dragleave", s.target, s, el);
    if (el) fire("dragenter", el, s, s.target);
    s.target = el;
  }
  // A handler that calls preventDefault() on dragover accepts the drop.
  s.accepted = !!el && !fire("dragover", el, s);
}

function finish(s: Session, dropped: boolean) {
  if (s.target) {
    if (dropped && s.accepted) fire("drop", s.target, s);
    else fire("dragleave", s.target, s);
  }
  fire("dragend", s.source, s);
  s.source.classList.remove("touch-dragging");
}

/**
 * Touch handlers for an element that has onDragStart: long press lifts it for a finger drag,
 * holding without moving calls `onHold` (e.g. the context menu). Spread onto the draggable element.
 */
export function longPressDragHandlers(opts: {
  label: () => string;
  onHold: (x: number, y: number) => void;
  /** When false at the long press, nothing lifts and `onHold` runs at once (e.g. no drop target on screen). */
  canLift?: () => boolean;
}) {
  let timer = 0;
  let fired = false;
  let pt = { x: 0, y: 0 };
  return {
    onTouchStart: (e: { currentTarget: EventTarget; touches: ArrayLike<{ clientX: number; clientY: number }> }) => {
      fired = false;
      const el = e.currentTarget as HTMLElement;
      pt = { x: e.touches[0]?.clientX ?? 0, y: e.touches[0]?.clientY ?? 0 };
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        fired = true;
        navigator.vibrate?.(10);
        if (opts.canLift && !opts.canLift()) return opts.onHold(pt.x, pt.y);
        if (!liftForTouchDrag(el, pt.x, pt.y, { label: opts.label, onHoldEnd: opts.onHold })) opts.onHold(pt.x, pt.y);
      }, 480);
    },
    onTouchMove: (e: { touches: ArrayLike<{ clientX: number; clientY: number }> }) => {
      const t = e.touches[0];
      if (!t || Math.hypot(t.clientX - pt.x, t.clientY - pt.y) > HOLD_SLOP) window.clearTimeout(timer);
    },
    onTouchCancel: () => window.clearTimeout(timer),
    onTouchEnd: (e: { preventDefault: () => void }) => {
      window.clearTimeout(timer);
      if (fired) e.preventDefault();
    },
  };
}
