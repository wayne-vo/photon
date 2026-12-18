/**
 * Scrollbars stay hidden until they are used: an element shows its bar while it scrolls (and a moment after),
 * and while the pointer rests near its edge so the bar can be grabbed. The look lives in index.css
 * (`.sb-show`); here we only toggle the class. Touch devices keep their own overlay bars.
 */
const HIDE_AFTER = 900;
const EDGE = 16;
const timers = new WeakMap<Element, number>();
let hovered: Element | null = null;

function show(el: Element, ms = HIDE_AFTER) {
  el.classList.add("sb-show");
  const old = timers.get(el);
  if (old) window.clearTimeout(old);
  timers.set(
    el,
    window.setTimeout(() => {
      if (el !== hovered && !el.matches(":active"))
        el.classList.remove("sb-show");
      timers.delete(el);
    }, ms),
  );
}

function scrollable(el: Element, axis: "y" | "x") {
  const s = getComputedStyle(el);
  const o = axis === "y" ? s.overflowY : s.overflowX;
  const isRoot = el === document.documentElement;
  if (!isRoot && o !== "auto" && o !== "scroll") return false;
  return axis === "y"
    ? el.scrollHeight > el.clientHeight + 1
    : el.scrollWidth > el.clientWidth + 1;
}

/** The scrolling element whose bar lies under the pointer, if any. */
function barUnder(x: number, y: number): Element | null {
  let el = document.elementFromPoint(x, y);
  while (el) {
    const r = el.getBoundingClientRect();
    if (scrollable(el, "y") && x >= r.right - EDGE && x <= r.right) return el;
    if (scrollable(el, "x") && y >= r.bottom - EDGE && y <= r.bottom) return el;
    el = el.parentElement;
  }
  const root = document.documentElement;
  if (scrollable(root, "y") && x >= window.innerWidth - EDGE) return root;
  return null;
}

export function installScrollbars() {
  const root = document.documentElement;
  root.classList.add("sb-auto");
  document.addEventListener(
    "scroll",
    (e) => {
      const t = e.target;
      show(t === document || !(t instanceof Element) ? root : t);
    },
    { capture: true, passive: true },
  );

  let frame = 0;
  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType !== "mouse" || frame) return;
      const { clientX: x, clientY: y, buttons } = e;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (buttons) return; // dragging a thumb: the scroll events keep it visible
        const el = barUnder(x, y);
        if (el === hovered) return;
        const prev = hovered;
        hovered = el;
        if (prev) show(prev, 400);
        if (el) {
          const old = timers.get(el);
          if (old) window.clearTimeout(old);
          timers.delete(el);
          el.classList.add("sb-show");
        }
      });
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", () => {
    if (hovered) show(hovered, 400);
    hovered = null;
  });
}
