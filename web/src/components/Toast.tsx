import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { cn } from "./ui";

/** Small notes at the bottom ("Archived · Undo"). One at a time; a new one replaces the old. */
export interface ToastData {
  id: number;
  text: string;
  action?: { label: string; run: () => void | Promise<void> };
  tone?: "info" | "danger";
  ms?: number;
}

let current: ToastData | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function toast(t: Omit<ToastData, "id">) {
  current = { ...t, id: ++seq };
  notify();
  return current.id;
}
export function dismissToast(id?: number) {
  if (!current || (id && current.id !== id)) return;
  current = null;
  notify();
}

export function Toaster() {
  const t = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
  useEffect(() => {
    if (!t) return;
    const h = window.setTimeout(() => dismissToast(t.id), t.ms ?? 6000);
    return () => window.clearTimeout(h);
  }, [t]);
  if (!t) return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] z-[80] flex justify-center px-4 md:bottom-6">
      <div
        key={t.id}
        role="status"
        className={cn(
          "pointer-events-auto flex max-w-md items-center gap-3 rounded-2xl border border-line glass px-4 py-2.5 text-[14px] font-semibold shadow-float animate-fade-up",
          t.tone === "danger" && "text-danger",
        )}
      >
        <span className="min-w-0 flex-1">{t.text}</span>
        {t.action && (
          <button
            className="shrink-0 rounded-lg px-2 py-1 text-accent hover:bg-accent-soft"
            onClick={() => {
              const a = t.action!;
              dismissToast(t.id);
              void a.run();
            }}
          >
            {t.action.label}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
