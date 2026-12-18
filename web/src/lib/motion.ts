import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Motion helpers: one spring curve for the whole app, FLIP for lists (rows glide to their new
 * place when others leave or arrive) and a small haptic tick. Everything respects
 * "reduce motion" in the system settings.
 */

export const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A damped spring sampled into a CSS `linear()` curve (slight overshoot, settles softly). */
function springCurve(stiffness = 170, damping = 19, samples = 40) {
  const w0 = Math.sqrt(stiffness);
  const zeta = damping / (2 * w0);
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  // Find when the spring has settled, so the curve fills the whole duration.
  let end = 0.1;
  for (let t = 0.1; t < 4; t += 0.01) {
    if (Math.exp(-zeta * w0 * t) < 0.002) {
      end = t;
      break;
    }
  }
  const pts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = (i / samples) * end;
    const v = 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
    pts.push((i === samples ? 1 : v).toFixed(4));
  }
  return `linear(${pts.join(",")})`;
}

const supportsLinear = typeof CSS !== "undefined" && CSS.supports?.("transition-timing-function", "linear(0, 1)");
/** Springy ease (snap back, rows sliding into place). */
export const SPRING = supportsLinear ? springCurve() : "cubic-bezier(.2,.9,.25,1.1)";
/** Calm spring without visible overshoot (layout shifts). */
export const GLIDE = supportsLinear ? springCurve(210, 28) : "cubic-bezier(.22,1,.36,1)";
/** Accelerating out (things leaving the screen). */
export const EASE_OUT_FAST = "cubic-bezier(.3,.7,.4,1)";

let tick: HTMLLabelElement | null = null;
/**
 * A short haptic tick: vibration on Android; on iOS 18+ the native switch gives a tick when toggled
 * (only inside a user gesture – otherwise nothing happens, which is fine).
 */
export function haptic() {
  try {
    if (navigator.vibrate?.(8)) return;
    if (!tick) {
      tick = document.createElement("label");
      tick.ariaHidden = "true";
      tick.style.cssText = "position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("switch", "");
      input.tabIndex = -1;
      tick.appendChild(input);
      document.body.appendChild(tick);
    }
    tick.click();
  } catch {
    /* no haptics */
  }
}

type Snapshot = { tops: Map<string, { top: number; height: number; node: HTMLElement }>; count: number };

function measure(container: HTMLElement): Snapshot {
  const base = container.getBoundingClientRect().top;
  const tops: Snapshot["tops"] = new Map();
  let count = 0;
  for (const el of container.children) {
    const key = (el as HTMLElement).dataset?.flip;
    if (!key) continue;
    const r = el.getBoundingClientRect();
    tops.set(key, { top: r.top - base, height: r.height, node: el as HTMLElement });
    count++;
  }
  return { tops, count };
}

/**
 * FLIP for a list whose direct children carry `data-flip="<key>"`:
 * - rows that stay glide from their old to their new place,
 * - a row that left collapses where it was (a copy of it, behind the others), so the rows below slide up into the gap,
 * - new rows (not appended at the end) fade in.
 * `resetKey` changes (other mailbox, new search …) switch the animation off for that change.
 * The container must be `position: relative`; rows should have an opaque background.
 */
export function useFlipList(ref: RefObject<HTMLElement | null>, keys: (string | number)[], resetKey: string) {
  const idKey = keys.join(",");
  const last = useRef({ idKey: "", resetKey });
  const snap = useRef<Snapshot | null>(null);
  // Measured during render, i.e. before React touches the DOM – the only moment the old layout still exists.
  if (ref.current && last.current.idKey && last.current.idKey !== idKey && last.current.resetKey === resetKey && !snap.current && !reducedMotion()) {
    snap.current = measure(ref.current);
  }
  useLayoutEffect(() => {
    const el = ref.current;
    const before = snap.current;
    snap.current = null;
    const prevKey = last.current.idKey;
    last.current = { idKey, resetKey };
    if (!el || !before || prevKey === idKey) return;
    const base = el.getBoundingClientRect().top;
    const viewTop = -base - 200;
    const viewBottom = window.innerHeight - base + 200;
    const visible = (top: number, h: number) => top + h > viewTop && top < viewBottom;
    const now = new Set<string>();
    let index = 0;
    const newOnes: HTMLElement[] = [];
    for (const child of el.children) {
      const c = child as HTMLElement;
      const key = c.dataset?.flip;
      if (!key) continue;
      now.add(key);
      const old = before.tops.get(key);
      for (const a of c.getAnimations()) if (a.id === "flip") a.cancel();
      const r = c.getBoundingClientRect();
      const top = r.top - base;
      if (old) {
        const delta = old.top - top;
        if (Math.abs(delta) > 0.5 && (visible(top, r.height) || visible(old.top, r.height))) {
          const a = c.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }], { duration: 420, easing: GLIDE });
          a.id = "flip";
        }
      } else if (index < before.count && visible(top, r.height)) newOnes.push(c);
      index++;
    }
    if (newOnes.length && newOnes.length <= 5) {
      newOnes.forEach((c, i) => {
        const a = c.animate(
          [
            { opacity: 0, transform: "translateY(-10px) scale(.98)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 360, delay: i * 40, easing: GLIDE, fill: "backwards" },
        );
        a.id = "flip";
      });
    }
    // Rows that left: a copy collapses in place, behind the rows that move up.
    const gone = [...before.tops].filter(([k]) => !now.has(k));
    if (gone.length && gone.length <= 12) {
      for (const [, g] of gone) {
        if (!visible(g.top, g.height)) continue;
        const ghost = g.node.cloneNode(true) as HTMLElement;
        ghost.removeAttribute("data-flip");
        ghost.setAttribute("aria-hidden", "true");
        Object.assign(ghost.style, {
          position: "absolute",
          left: "0",
          right: "0",
          top: `${g.top}px`,
          height: `${g.height}px`,
          zIndex: "0",
          pointerEvents: "none",
          overflow: "hidden",
        });
        el.appendChild(ghost);
        const a = ghost.animate(
          [
            { height: `${g.height}px`, opacity: 1 },
            { height: "0px", opacity: 0.6 },
          ],
          { duration: 420, easing: GLIDE, fill: "forwards" },
        );
        a.onfinish = a.oncancel = () => ghost.remove();
      }
    }
  }, [idKey, resetKey, ref]);
}
