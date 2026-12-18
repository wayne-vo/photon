import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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

/** A small popup menu at a point (right click, long press, "…" buttons). */
export function Menu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [list, setList] = useState(items);
  const [pos, setPos] = useState({ left: x, top: y });
  useEffect(() => setList(items), [items]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y, list]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[90]" onPointerDown={(e) => e.target === e.currentTarget && onClose()} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div
        ref={ref}
        role="menu"
        style={{ left: pos.left, top: pos.top }}
        className="absolute max-h-[70vh] min-w-[220px] max-w-[300px] overflow-y-auto rounded-2xl border border-line glass p-1.5 shadow-float animate-fade-up"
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
