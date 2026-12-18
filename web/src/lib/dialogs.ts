import { useSyncExternalStore } from "react";
import type { EventTarget } from "@/pages/calendar/EventDialog";

/** App-wide dialogs that any page can open (a mail → new event / new task). <DialogHost /> in the Shell draws them. */
export type TaskTarget = { id?: number; summary?: string; description?: string; due?: number | null; dueAllDay?: boolean; collectionId?: number; url?: string };
export type Dialog = { kind: "event"; target: EventTarget } | { kind: "task"; target: TaskTarget } | null;

let current: Dialog = null;
const listeners = new Set<() => void>();
export function openDialog(d: Dialog) {
  current = d;
  listeners.forEach((l) => l());
}
export const closeDialog = () => openDialog(null);
export function useDialog() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
