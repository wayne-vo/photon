import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as RMouseEvent, type ReactNode, type TouchEvent as RTouchEvent } from "react";
import { createPortal } from "react-dom";
import { cn } from "./ui";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** A line above this item. */
  separator?: boolean;
  /** Sub-items open in place of the menu. */
  items?: MenuItem[];
}

/** Where a bubble menu points: it opens above this box, its tail on `tipX` (default: the box's middle). */
export interface MenuAnchor {
  left: number;
  right: number;
  top: number;
  tipX?: number;
}

/** Outline of a speech bubble: rounded box (w × h) with a soft tail under `tip` – one path, so frame and tail are one line. */
function bubblePath(w: number, h: number, tip: number) {
  const a = 0.5, R = 16, b = h - a, T = tip;
  return [
    `M ${R} ${a} H ${w - R}`,
    `A ${R - a} ${R - a} 0 0 1 ${w - a} ${R} V ${b - R + a}`,
    `A ${R - a} ${R - a} 0 0 1 ${w - R} ${b}`,
    `H ${T + 13} Q ${T + 7} ${b} ${T + 2.5} ${b + 8.5} Q ${T} ${b + 12} ${T - 2.5} ${b + 8.5} Q ${T - 7} ${b} ${T - 13} ${b}`,
    `H ${R} A ${R - a} ${R - a} 0 0 1 ${a} ${b - R + a} V ${R}`,
    `A ${R - a} ${R - a} 0 0 1 ${R} ${a} Z`,
  ].join(" ");
}

/**
 * A small popup menu at a point (right click, long press, "…" buttons).
 * With `anchor` it opens as a speech bubble above that box instead (tab bar: the thumb stays clear of it).
 */
export function Menu({ x, y, items, anchor, onClose }: { x: number; y: number; items: MenuItem[]; anchor?: MenuAnchor; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [list, setList] = useState(items);
  const [pos, setPos] = useState({ left: x, top: y, tip: 0, w: 0, h: 0 });
  useEffect(() => setList(items), [items]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // offsetWidth/Height: the real size – getBoundingClientRect would include the opening animation's scale.
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    if (anchor) {
      const tipX = anchor.tipX ?? (anchor.left + anchor.right) / 2;
      const left = Math.max(8, Math.min(tipX - r.width / 2, window.innerWidth - r.width - 8));
      setPos({
        left,
        top: Math.max(8, anchor.top - r.height - 18),
        // The tail stays on the finger even when the bubble is pushed in from the screen edge.
        tip: Math.max(22, Math.min(tipX - left, r.width - 22)),
        w: r.width,
        h: r.height,
      });
      return;
    }
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
      tip: 0,
      w: 0,
      h: 0,
    });
  }, [x, y, anchor, list]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[90]" onPointerDown={(e) => e.target === e.currentTarget && onClose()} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div
        ref={ref}
        style={{ left: pos.left, top: pos.top, transformOrigin: anchor ? `${pos.tip}px calc(100% + 10px)` : undefined }}
        className={cn("absolute min-w-[220px] max-w-[300px]", anchor ? "animate-bubble" : "animate-fade-up")}
      >
        {anchor && pos.w > 0 && (() => {
          // Speech bubble: glass clipped to the bubble shape, one outline drawn over it (no seam at the tail).
          const d = bubblePath(pos.w, pos.h, pos.tip);
          return (
            <>
              <div aria-hidden className="absolute inset-0 rounded-2xl shadow-float" />
              <div aria-hidden className="absolute left-0 top-0 glass" style={{ width: pos.w, height: pos.h + 14, clipPath: `path('${d}')` }} />
              <svg aria-hidden className="pointer-events-none absolute left-0 top-0 overflow-visible" width={pos.w} height={pos.h + 14}>
                <path d={d} fill="none" stroke="var(--line-strong)" strokeWidth={1} />
              </svg>
            </>
          );
        })()}
      <div
        role="menu"
        className={cn(
          "relative max-h-[70vh] overflow-y-auto rounded-2xl p-1.5",
          !anchor && "border border-line glass shadow-float",
        )}
      >
        {list.map((it, i) => (
          <div key={i}>
            {it.separator && <div className="my-1 h-px bg-line" />}
            <button
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                if (it.items) return setList(it.items);
                onClose();
                it.onClick?.();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[14px] font-medium disabled:opacity-40",
                it.danger ? "text-danger hover:bg-danger-soft" : "text-fg hover:bg-accent-soft",
              )}
            >
              {it.icon && <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted [&>svg]:size-4">{it.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
              {it.items && <span className="text-subtle">›</span>}
            </button>
          </div>
        ))}
      </div>
      </div>
    </div>,
    document.body,
  );
}

export function useMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  return {
    open: (x: number, y: number, items: MenuItem[]) => setMenu({ x, y, items }),
    openAt: (el: HTMLElement, items: MenuItem[]) => {
      const r = el.getBoundingClientRect();
      setMenu({ x: r.right - 220, y: r.bottom + 6, items });
    },
    node: menu ? <Menu {...menu} onClose={() => setMenu(null)} /> : null,
  };
}

// ---- One app-wide context menu ---------------------------------------------------------
// Every place with a right-click menu calls `showMenu` (or spreads `contextMenu(...)` onto an element);
// <MenuHost /> in the Shell draws it. New features: think about what a right click (long press on touch) should offer.

type MenuState = { x: number; y: number; items: MenuItem[]; anchor?: MenuAnchor } | null;
let menuState: MenuState = null;
const menuListeners = new Set<() => void>();
export function showMenu(x: number, y: number, items: MenuItem[], anchor?: MenuAnchor) {
  menuState = items.length ? { x, y, items, anchor } : null;
  menuListeners.forEach((l) => l());
}
export function hideMenu() {
  showMenu(0, 0, []);
}
export function MenuHost() {
  const m = useSyncExternalStore(
    (cb) => {
      menuListeners.add(cb);
      return () => menuListeners.delete(cb);
    },
    () => menuState,
  );
  return m ? <Menu {...m} onClose={hideMenu} /> : null;
}

/**
 * Handlers for an element: right click on a computer, long press on touch screens.
 * `above`: open as a bubble above the element (or above the closest element matching the selector,
 * e.g. the whole tab bar), pointing at the element – for things at the bottom edge under the thumb.
 */
export function contextMenu(items: () => MenuItem[] | null | undefined, opts?: { above?: boolean | string }) {
  let timer: number | undefined;
  let fired = false;
  const open = (x: number, y: number, el?: Element) => {
    const list = items();
    if (!list?.length) return;
    let anchor: MenuAnchor | undefined;
    if (opts?.above && el) {
      const r = el.getBoundingClientRect();
      const box = typeof opts.above === "string" ? el.closest(opts.above)?.getBoundingClientRect() : undefined;
      anchor = { left: r.left, right: r.right, top: Math.min(r.top, box?.top ?? r.top) };
    }
    showMenu(x, y, list, anchor);
  };
  return {
    onContextMenu: (e: RMouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      open(e.clientX, e.clientY, e.currentTarget);
    },
    onTouchStart: (e: RTouchEvent) => {
      fired = false;
      const p = e.touches[0];
      const el = e.currentTarget;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        fired = true;
        // iOS starts selecting the word under the finger at the same moment – the menu wins.
        window.getSelection()?.removeAllRanges();
        open(p.clientX, p.clientY, el);
      }, 550);
    },
    onTouchMove: () => window.clearTimeout(timer),
    onTouchEnd: (e: RTouchEvent) => {
      window.clearTimeout(timer);
      // The long press opened the menu: no click/navigation afterwards.
      if (fired && e.cancelable) e.preventDefault();
    },
    style: { WebkitTouchCallout: "none" } as const,
  };
}

/** Copies text and confirms it. */
export async function copyText(text: string, done: () => void) {
  try {
    await navigator.clipboard.writeText(text);
    done();
  } catch {
    /* clipboard not allowed */
  }
}
