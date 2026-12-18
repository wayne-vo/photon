import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Minus, Plus } from "lucide-react";
import { useT } from "@/lib/i18n";
import { Spinner, cn } from "./ui";

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
export function loadPdfjs() {
  pdfjsPromise ??= Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return pdfjsPromise;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const DOUBLE_TAP_ZOOM = 2.5;
/** Fit width is capped like before (max-w-4xl). */
const MAX_FIT = 896;
/** Spacing scales with the zoom so a point on the page maps linearly – keeps the pinch anchor exact. */
const PAD = 8;
const GAP = 12;
/** Upper bound for one page canvas (iOS refuses very large canvases and runs out of memory). */
const MAX_CANVAS_PIXELS = 8_000_000;

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/**
 * Scrollable, lazily rendered PDF (pdf.js), so it works the same in iOS home-screen apps.
 * Zoom: pinch, double tap, ctrl/trackpad pinch on the desktop, or the − / + buttons. Zooming changes
 * the real page width (pages are re-rendered sharply); the scroll container does the panning.
 */
export function PdfView({ url, className, scrollClassName }: { url: string; className?: string; scrollClassName?: string }) {
  const { t } = useT();
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [error, setError] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  /** Where to scroll after a zoom: the column point (before zooming) that must end up at a screen point. */
  const anchor = useRef<{ fx: number; fy: number; r: number; sx: number; sy: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    setDoc(null);
    setError(false);
    setZoom(1);
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const loading = pdfjs.getDocument({ url, withCredentials: true });
        task = loading;
        const loaded = await loading.promise;
        if (cancelled) return;
        const s: { w: number; h: number }[] = [];
        for (let i = 1; i <= loaded.numPages; i++) {
          const page = await loaded.getPage(i);
          const vp = page.getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
        if (cancelled) return;
        setSizes(s);
        setDoc(loaded);
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [url]);

  // Fit width follows the container (rotation, window size).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setFit(Math.max(120, Math.min(MAX_FIT, el.clientWidth - 2 * PAD)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  /** Column coordinates of a point given relative to the scroller's visible box. */
  const toColumn = useCallback((sx: number, sy: number) => {
    const el = scroller.current!;
    const col = column.current!;
    return { fx: el.scrollLeft + sx - col.offsetLeft, fy: el.scrollTop + sy - col.offsetTop };
  }, []);
  const local = useCallback((clientX: number, clientY: number) => {
    const r = scroller.current!.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  }, []);

  /** Live feedback while a gesture runs: scale the column around the anchor without re-rendering. */
  const preview = useCallback((fx: number, fy: number, r: number, dx = 0, dy = 0) => {
    const col = column.current;
    if (!col) return;
    col.style.transformOrigin = `${fx}px ${fy}px`;
    col.style.transform = `translate(${dx}px, ${dy}px) scale(${r})`;
  }, []);

  const commit = useCallback((target: number, fx: number, fy: number, sx: number, sy: number) => {
    const next = clampZoom(target);
    const r = next / zoomRef.current;
    anchor.current = { fx, fy, r, sx, sy };
    if (next === zoomRef.current) {
      if (column.current) column.current.style.transform = "";
      anchor.current = null;
      return;
    }
    setZoom(next);
  }, []);

  // After the layout changed: drop the live transform and scroll so the anchor stays under the finger.
  useLayoutEffect(() => {
    const el = scroller.current;
    const col = column.current;
    if (!el || !col) return;
    col.style.transform = "";
    const a = anchor.current;
    anchor.current = null;
    if (!a) return;
    el.scrollLeft = col.offsetLeft + a.fx * a.r - a.sx;
    el.scrollTop = col.offsetTop + a.fy * a.r - a.sy;
  }, [zoom]);

  /** Zoom around the middle of the visible area (buttons). */
  const zoomCentered = (target: number) => {
    const el = scroller.current;
    if (!el) return;
    const sx = el.clientWidth / 2;
    const sy = el.clientHeight / 2;
    const { fx, fy } = toColumn(sx, sy);
    commit(target, fx, fy, sx, sy);
  };

  // Gestures
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    let pinch: { d0: number; fx: number; fy: number; mx: number; my: number; r: number; dx: number; dy: number } | null = null;
    let tap: { x: number; y: number; t: number; moved: boolean } | null = null;
    let lastTap: { x: number; y: number; t: number } | null = null;

    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => local((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        const m = mid(e.touches);
        const { fx, fy } = toColumn(m.x, m.y);
        pinch = { d0: dist(e.touches), fx, fy, mx: m.x, my: m.y, r: 1, dx: 0, dy: 0 };
        tap = null;
      } else {
        tap = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), moved: false };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (tap && Math.hypot(e.touches[0].clientX - tap.x, e.touches[0].clientY - tap.y) > 10) tap.moved = true;
      if (!pinch || e.touches.length < 2) return;
      e.preventDefault();
      const m = mid(e.touches);
      const z = zoomRef.current;
      // A little beyond the limits while pinching for feedback; commit() clamps.
      pinch.r = Math.min(MAX_ZOOM * 1.15, Math.max(MIN_ZOOM * 0.85, (z * dist(e.touches)) / pinch.d0)) / z;
      pinch.dx = m.x - pinch.mx;
      pinch.dy = m.y - pinch.my;
      preview(pinch.fx, pinch.fy, pinch.r, pinch.dx, pinch.dy);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (pinch) {
        if (e.touches.length < 2) {
          const p = pinch;
          pinch = null;
          commit(zoomRef.current * p.r, p.fx, p.fy, p.mx + p.dx, p.my + p.dy);
        }
        return;
      }
      if (e.touches.length > 0 || !tap) return;
      const now = Date.now();
      if (!tap.moved && now - tap.t < 300) {
        if (lastTap && now - lastTap.t < 320 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 40) {
          e.preventDefault();
          const p = local(tap.x, tap.y);
          const { fx, fy } = toColumn(p.x, p.y);
          commit(zoomRef.current > 1 ? 1 : DOUBLE_TAP_ZOOM, fx, fy, p.x, p.y);
          lastTap = null;
        } else lastTap = { x: tap.x, y: tap.y, t: now };
      }
      tap = null;
    };

    // ctrl + wheel = trackpad pinch or ctrl + mouse wheel. Plain wheel keeps scrolling.
    let wheel: { fx: number; fy: number; sx: number; sy: number; r: number } | null = null;
    let wheelTimer = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!wheel) {
        const p = local(e.clientX, e.clientY);
        const { fx, fy } = toColumn(p.x, p.y);
        wheel = { fx, fy, sx: p.x, sy: p.y, r: 1 };
      }
      const z = zoomRef.current;
      const step = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.01));
      wheel.r = clampZoom(z * wheel.r * step) / z;
      preview(wheel.fx, wheel.fy, wheel.r);
      window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => {
        const w = wheel!;
        wheel = null;
        commit(zoomRef.current * w.r, w.fx, w.fy, w.sx, w.sy);
      }, 180);
    };
    const onDblClick = (e: MouseEvent) => {
      const p = local(e.clientX, e.clientY);
      const { fx, fy } = toColumn(p.x, p.y);
      commit(zoomRef.current > 1 ? 1 : DOUBLE_TAP_ZOOM, fx, fy, p.x, p.y);
    };

    const opts = { passive: false } as const;
    el.addEventListener("touchstart", onTouchStart, opts);
    el.addEventListener("touchmove", onTouchMove, opts);
    el.addEventListener("touchend", onTouchEnd, opts);
    el.addEventListener("touchcancel", onTouchEnd, opts);
    el.addEventListener("wheel", onWheel, opts);
    el.addEventListener("dblclick", onDblClick);
    return () => {
      window.clearTimeout(wheelTimer);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("dblclick", onDblClick);
    };
  }, [doc, commit, preview, toColumn, local]);

  if (error) return <div className="p-8 text-center text-muted">PDF konnte nicht geladen werden.</div>;

  const width = fit * zoom;
  return (
    <div className={className ?? "relative"}>
      <div ref={scroller} className={cn("relative size-full overflow-auto overscroll-contain", scrollClassName)}>
        {!doc ? (
          <div className="flex h-full min-h-40 items-center justify-center p-8">
            <Spinner className="text-white/70" />
          </div>
        ) : (
          fit > 0 && (
            <div
              ref={column}
              className="mx-auto flex flex-col items-center will-change-transform"
              style={{ width: width + 2 * PAD * zoom, padding: `${2 * PAD * zoom}px ${PAD * zoom}px`, gap: GAP * zoom }}
            >
              {sizes.map((s, i) => (
                <PdfPage key={i} doc={doc} index={i + 1} ratio={s.h / s.w} width={width} root={scroller} />
              ))}
            </div>
          )
        )}
      </div>
      {doc && (
        <div className="pointer-events-none absolute right-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 flex justify-end">
          <div className="pointer-events-auto flex items-center rounded-full bg-black/60 p-1 text-white shadow-lg backdrop-blur">
            <button onClick={() => zoomCentered(zoom / 1.25)} disabled={zoom <= MIN_ZOOM} className="rounded-full p-2 hover:bg-white/15 disabled:opacity-40" aria-label={t("viewer.zoomOut")}>
              <Minus className="size-4" />
            </button>
            <button
              onClick={() => zoomCentered(1)}
              className="min-w-[3.25rem] rounded-full px-1 py-1.5 text-center text-[12.5px] font-semibold tabular-nums hover:bg-white/15"
              aria-label={t("viewer.zoomReset")}
            >
              {Math.round(zoom * 100)} %
            </button>
            <button onClick={() => zoomCentered(zoom * 1.25)} disabled={zoom >= MAX_ZOOM} className="rounded-full p-2 hover:bg-white/15 disabled:opacity-40" aria-label={t("viewer.zoomIn")}>
              <Plus className="size-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function PdfPage({ doc, index, ratio, width, root }: { doc: PDFDocumentProxy; index: number; ratio: number; width: number; root: RefObject<HTMLDivElement | null> }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)), { root: root.current, rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  // Pages far away give their memory back (zoomed pages are large).
  useEffect(() => {
    if (visible || !canvas.current) return;
    canvas.current.width = 0;
    canvas.current.height = 0;
  }, [visible]);

  useEffect(() => {
    if (!visible || width <= 0) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    // Re-render after zooming settles; render off-screen first so the old picture stays until the new one is ready.
    const timer = window.setTimeout(async () => {
      const page = await doc.getPage(index);
      if (cancelled || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      const cssScale = width / base.width;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const fitPixels = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * cssScale * base.height * cssScale));
      const vp = page.getViewport({ scale: cssScale * Math.min(dpr, fitPixels) });
      const off = document.createElement("canvas");
      off.width = Math.floor(vp.width);
      off.height = Math.floor(vp.height);
      task = page.render({ canvas: off, viewport: vp });
      const ok = await task.promise.then(
        () => true,
        () => false,
      );
      const c = canvas.current;
      if (ok && !cancelled && c) {
        c.width = off.width;
        c.height = off.height;
        c.getContext("2d")?.drawImage(off, 0, 0);
      }
      off.width = 0;
      off.height = 0;
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [visible, doc, index, width]);

  return (
    <div ref={holder} className="shrink-0 overflow-hidden rounded-lg bg-white shadow-lg" style={{ width, aspectRatio: `1 / ${ratio}` }}>
      <canvas ref={canvas} className="block size-full" />
    </div>
  );
}
