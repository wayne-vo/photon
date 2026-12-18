import { useEffect, useRef } from "react";
import { GLIDE, SPRING, haptic, reducedMotion } from "./motion";

/** How far from the left screen edge a swipe may start (px). */
const EDGE = 26;

/**
 * Swipe in from the left screen edge (phones): the page follows the finger and reveals a panel; once pulled far enough
 * or flicked, settles and `onCommit` runs (e.g. navigate to the mailboxes). Otherwise it springs back.
 *
 * Works together with the tab bar not adding history entries: where the page has nothing to go "back" to,
 * iOS leaves the edge swipe to the page. Touch only; the row swipes below don't start from the edge.
 *
 * Refs: `area` (where the swipe can start), `panel` (beneath the page, hidden until the swipe starts),
 * `under` (the page, moves with the finger), `shade` (darkens the panel at first), `extra` (fades out, e.g. a floating button).
 */
export function useEdgeSwipe(enabled: boolean, onCommit: () => void) {
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const under = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const extra = useRef<HTMLButtonElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;

  useEffect(() => {
    const el = area.current;
    if (!el || !enabled) return;
    type S = { id: number; x: number; y: number; w: number; dx: number; locked?: "x" | "y"; samples: { t: number; x: number }[] };
    let s: S | null = null;
    let timer = 0;

    const paint = (dx: number, w: number, ease: string | null, ms = 0) => {
      const t = ease && !reducedMotion() ? `${ms}ms ${ease}` : "";
      const p = Math.max(0, Math.min(1, dx / w));
      // Like the iOS back gesture: the page follows the finger, the panel comes out from underneath.
      if (panel.current) {
        panel.current.style.transition = t && `transform ${t}`;
        panel.current.style.visibility = "visible";
        panel.current.style.transform = `translate3d(${(dx - w) * 0.3}px,0,0)`;
      }
      if (under.current) {
        under.current.style.transition = t && `transform ${t}`;
        under.current.style.transform = `translate3d(${dx}px,0,0)`;
        under.current.style.background = "var(--bg)";
        under.current.style.boxShadow = "-10px 0 28px -8px rgb(0 0 0 / 0.22)";
      }
      if (shade.current) {
        shade.current.style.transition = t && `opacity ${t}`;
        shade.current.style.opacity = String((1 - p) * 0.14);
      }
      if (extra.current) {
        extra.current.style.transition = t && `opacity ${t}`;
        extra.current.style.opacity = String(1 - p);
      }
    };
    const clear = () => {
      for (const n of [panel.current, under.current, shade.current, extra.current]) {
        if (!n) continue;
        n.style.transition = "";
        n.style.transform = "";
        n.style.opacity = "";
        n.style.background = "";
        n.style.boxShadow = "";
      }
      if (panel.current) panel.current.style.visibility = "hidden";
    };

    const down = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || e.clientX > EDGE || s) return;
      window.clearTimeout(timer);
      s = { id: e.pointerId, x: e.clientX, y: e.clientY, w: el.offsetWidth || window.innerWidth, dx: 0, samples: [{ t: e.timeStamp, x: e.clientX }] };
      // The rows' own swipe (archive/read …) must not start from the edge.
      e.stopPropagation();
    };
    const move = (e: PointerEvent) => {
      if (!s || s.id !== e.pointerId) return;
      e.stopPropagation();
      const x = e.clientX - s.x;
      const y = e.clientY - s.y;
      if (!s.locked) {
        if (x > 8 && x > Math.abs(y) * 1.2) {
          s.locked = "x";
          s.x = e.clientX - 8;
          try {
            el.setPointerCapture(e.pointerId);
          } catch {
            /* pointer already gone */
          }
        } else if (Math.abs(y) > 10 || x < -8) {
          s = null;
          return;
        }
      }
      if (s.locked !== "x") return;
      s.samples.push({ t: e.timeStamp, x: e.clientX });
      if (s.samples.length > 6) s.samples.shift();
      s.dx = Math.max(0, Math.min(s.w, e.clientX - s.x));
      paint(s.dx, s.w, null);
    };
    const up = (e: PointerEvent) => {
      if (!s || s.id !== e.pointerId) return;
      const g = s;
      s = null;
      e.stopPropagation();
      if (g.locked !== "x") return;
      // A click may follow the release – it must not open a mail under the finger.
      const swallow = (c: Event) => {
        c.stopPropagation();
        c.preventDefault();
      };
      el.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => el.removeEventListener("click", swallow, { capture: true }), 350);

      const first = g.samples[0];
      const vel = (e.clientX - first.x) / Math.max(1, e.timeStamp - first.t);
      const go = e.type === "pointerup" && (g.dx > g.w * 0.35 || (vel > 0.45 && g.dx > 30)) && vel > -0.3;
      if (go) {
        haptic();
        paint(g.w, g.w, GLIDE, 300);
        timer = window.setTimeout(
          () => {
            commit.current();
            // Normally the page has switched by now; if not, tidy up.
            timer = window.setTimeout(clear, 400);
          },
          reducedMotion() ? 0 : 280,
        );
      } else {
        paint(0, g.w, SPRING, 420);
        timer = window.setTimeout(clear, 440);
      }
    };

    el.addEventListener("pointerdown", down, true);
    el.addEventListener("pointermove", move, true);
    el.addEventListener("pointerup", up, true);
    el.addEventListener("pointercancel", up, true);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("pointermove", move, true);
      el.removeEventListener("pointerup", up, true);
      el.removeEventListener("pointercancel", up, true);
    };
  }, [enabled]);

  return { area, panel, under, shade, extra };
}
