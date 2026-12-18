import { useCallback, useState } from "react";
import { contextMenu, type MenuItem } from "@/components/Menu";
import { cn } from "@/components/ui";

/** Widths of the mail columns on this device (localStorage). nav = mailbox column, list = message list. */
export type MailCols = { nav: number; list: number; navHidden: boolean };
const KEY = "photon.mail.cols";
export const COL_DEFAULT: MailCols = { nav: 270, list: 400, navHidden: false };
export const NAV_MIN = 190;
export const NAV_MAX = 440;
export const LIST_MIN = 280;
/** The reader keeps at least this much room. */
export const READER_MIN = 380;

function load(): MailCols {
  try {
    return {
      ...COL_DEFAULT,
      ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<MailCols>),
    };
  } catch {
    return COL_DEFAULT;
  }
}

export function useMailCols() {
  const [cols, setCols] = useState(load);
  const update = useCallback((patch: Partial<MailCols>) => {
    setCols((c) => {
      const n = { ...c, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(n));
      } catch {
        /* private mode */
      }
      return n;
    });
  }, []);
  return [cols, update] as const;
}

/**
 * A drag handle on the border between two columns. Reports the new width live while dragging;
 * the caller clamps it. Double click resets, right click offers the same as a menu.
 */
export function ColumnDivider({
  width,
  onResize,
  onEnd,
  onReset,
  menu,
  label,
}: {
  width: number;
  onResize: (w: number) => void;
  onEnd?: (w: number) => void;
  onReset: () => void;
  menu?: () => MenuItem[];
  label: string;
}) {
  const [drag, setDrag] = useState(false);
  const ctx = menu ? contextMenu(menu) : undefined;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      tabIndex={0}
      {...ctx}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const x0 = e.clientX;
        let last = width;
        setDrag(true);
        document.documentElement.classList.add("col-resizing");
        const move = (ev: PointerEvent) => {
          last = width + ev.clientX - x0;
          onResize(last);
        };
        const up = () => {
          setDrag(false);
          document.documentElement.classList.remove("col-resizing");
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
          onEnd?.(last);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        if (e.key === "ArrowLeft") onEnd?.(width - step);
        else if (e.key === "ArrowRight") onEnd?.(width + step);
        else return;
        e.preventDefault();
      }}
      className="group relative z-10 -mx-[5px] w-[11px] shrink-0 cursor-col-resize touch-none outline-none"
      style={ctx?.style}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-[5px] w-px bg-line transition-[background-color,width,left] duration-150",
          "group-hover:left-1 group-hover:w-[3px] group-hover:bg-accent/60 group-focus-visible:left-1 group-focus-visible:w-[3px] group-focus-visible:bg-accent",
          drag && "left-1 w-[3px] bg-accent",
        )}
      />
    </div>
  );
}
