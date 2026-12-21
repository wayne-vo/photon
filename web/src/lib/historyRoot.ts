/**
 * Phones: the mail list must have nothing to go "back" to. Only then does iOS leave the edge swipe to the page,
 * where it opens the mailboxes (`useEdgeSwipe`); with an entry behind the list, iOS takes the swipe as "back" and
 * lands somewhere else (the mail that was open, the page a notification interrupted, …).
 *
 * Browsers can't delete history entries, but they can go back: `makeRoot()` goes back to this document's first
 * entry and – before the router sees that step – rewrites it to the current page. The entries it skipped become
 * "forward" entries, which nothing in the app offers.
 */

type State = { usr?: unknown; key?: string; idx?: number } | null;

const index = () => (window.history.state as State)?.idx ?? 0;

/** The router's index of this document's first entry (history.state survives reloads, so it isn't always 0). */
let base = 0;
let pending: { state: State; url: string } | null = null;

/** Call once before the router is created: this popstate listener must run before the router's own. */
export function installHistoryRoot() {
  base = index();
  window.addEventListener("popstate", () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    window.history.replaceState(p.state, "", p.url);
  });
}

/** Whether there is an entry of this app session behind the current one. */
export function canGoBack() {
  return index() > base;
}

/** Turn the current page into the first history entry, without visibly leaving it. */
export function makeRoot() {
  const steps = index() - base;
  if (steps <= 0 || pending) return;
  pending = { state: { ...(window.history.state as object), idx: base }, url: location.pathname + location.search + location.hash };
  window.history.go(-steps);
}
