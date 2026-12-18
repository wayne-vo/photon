import { useSyncExternalStore } from "react";

/**
 * The order of the mail list the user last looked at. The reader uses it to step to the previous/next
 * mail and to show the next one after deleting or archiving – also on the phone, where the list isn't
 * mounted while a mail is open.
 */
let order: number[] = [];
const listeners = new Set<() => void>();

export function setListOrder(ids: number[]) {
  if (ids.length === order.length && ids.every((x, i) => x === order[i])) return;
  order = ids;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Neighbours of a mail in the list (null at the ends or when it isn't in the list). */
export function neighbours(id: number) {
  const i = order.indexOf(id);
  if (i < 0) return { prev: null as number | null, next: null as number | null, index: -1, total: order.length };
  return { prev: order[i - 1] ?? null, next: order[i + 1] ?? null, index: i, total: order.length };
}

export function useNeighbours(id: number | null) {
  useSyncExternalStore(subscribe, () => order);
  return id ? neighbours(id) : { prev: null, next: null, index: -1, total: order.length };
}

/** Position of a mail in the list, -1 when it isn't (or no longer) in it. */
export const indexInList = (id: number) => order.indexOf(id);

/** After a mail left the list: the one below it, else the one above. Removes it from the order. */
export function successor(id: number) {
  const { prev, next } = neighbours(id);
  setListOrder(order.filter((x) => x !== id));
  return next ?? prev;
}
