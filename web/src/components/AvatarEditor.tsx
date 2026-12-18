import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Camera, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { api, useMe } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { Button, Modal, Notice, Spinner } from "./ui";
import { MyAvatar } from "./Shell";

const OUT = 512;
const STAGE = 280;

/** Profile picture: upload from the device, then crop to a circle. */
export function AvatarEditor() {
  const { t } = useT();
  const { user } = useMe();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => api("/me/avatar", { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["status"] }),
  });

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <button onClick={() => fileInput.current?.click()} className="group relative shrink-0 rounded-full" aria-label={t("avatar.upload")}>
        <MyAvatar className="size-24 text-2xl" />
        <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white opacity-0 transition group-hover:opacity-100">
          <Camera className="size-6" />
        </span>
      </button>
      <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
        <Button size="sm" icon={<Camera className="size-3.5" />} onClick={() => fileInput.current?.click()}>
          {t("avatar.upload")}
        </Button>
        {user.avatar > 0 && (
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} loading={remove.isPending} onClick={() => remove.mutate()}>
            {t("avatar.remove")}
          </Button>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) setSource(URL.createObjectURL(f));
        }}
      />
      {source && (
        <CropDialog
          src={source}
          onClose={() => {
            if (source.startsWith("blob:")) URL.revokeObjectURL(source);
            setSource(null);
          }}
        />
      )}
    </div>
  );
}

function CropDialog({ src, onClose }: { src: string; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; s: number } | null>(null);

  useEffect(() => {
    const i = new Image();
    i.onload = () => {
      const s = Math.max(STAGE / i.naturalWidth, STAGE / i.naturalHeight);
      setView({ s, x: (STAGE - i.naturalWidth * s) / 2, y: (STAGE - i.naturalHeight * s) / 2 });
      setImg(i);
    };
    i.onerror = () => setFailed(true);
    i.src = src;
  }, [src]);

  const minS = img ? Math.max(STAGE / img.naturalWidth, STAGE / img.naturalHeight) : 1;
  const maxS = minS * 6;

  /** Keeps the picture covering the circle. */
  const clamp = (v: { s: number; x: number; y: number }) => {
    if (!img) return v;
    const s = Math.min(maxS, Math.max(minS, v.s));
    const w = img.naturalWidth * s;
    const h = img.naturalHeight * s;
    return { s, x: Math.min(0, Math.max(STAGE - w, v.x)), y: Math.min(0, Math.max(STAGE - h, v.y)) };
  };

  /** Zoom around a point of the stage (the centre by default). */
  const zoomTo = (s: number, cx = STAGE / 2, cy = STAGE / 2) =>
    setView((v) => {
      const ns = Math.min(maxS, Math.max(minS, s));
      return clamp({ s: ns, x: cx - ((cx - v.x) * ns) / v.s, y: cy - ((cy - v.y) * ns) / v.s });
    });

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), s: view.s };
    }
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const r = e.currentTarget.getBoundingClientRect();
      zoomTo((pinch.current.s * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.current.dist, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      return;
    }
    setView((v) => clamp({ ...v, x: v.x + e.clientX - prev.x, y: v.y + e.clientY - prev.y }));
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!img) return;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = OUT;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, OUT, OUT);
      ctx.imageSmoothingQuality = "high";
      const side = STAGE / view.s;
      ctx.drawImage(img, -view.x / view.s, -view.y / view.s, side, side, 0, 0, OUT, OUT);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
      if (!blob) throw new Error("encode");
      const res = await fetch("/api/me/avatar", { method: "PUT", headers: { "x-photon": "1", "content-type": "image/jpeg" }, body: blob, credentials: "same-origin" });
      if (!res.ok) throw Object.assign(new Error("upload"), { code: ((await res.json().catch(() => ({}))) as { error?: string }).error });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["status"] });
      onClose();
    },
  });

  return (
    <Modal open onClose={onClose} title={t("avatar.crop")}>
      <div className="flex flex-col items-center gap-4">
        <div
          className="relative touch-none overflow-hidden rounded-3xl bg-surface-2 select-none"
          style={{ width: STAGE, height: STAGE, cursor: img ? "grab" : undefined }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onWheel={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            zoomTo(view.s * (e.deltaY < 0 ? 1.08 : 1 / 1.08), e.clientX - r.left, e.clientY - r.top);
          }}
        >
          {failed ? (
            <div className="flex size-full items-center justify-center p-6 text-center text-[13.5px] text-muted">{t("avatar.loadFailed")}</div>
          ) : !img ? (
            <div className="flex size-full items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <img
              src={src}
              alt=""
              draggable={false}
              className="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left"
              style={{ width: img.naturalWidth, height: img.naturalHeight, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
            />
          )}
          {/* Circle mask */}
          <div className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgba(0,0,0,0.45)] ring-2 ring-white/80" />
        </div>
        {img && (
          <div className="flex w-full max-w-[280px] items-center gap-3 text-muted">
            <ZoomOut className="size-4 shrink-0" />
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.round(((Math.log(view.s) - Math.log(minS)) / (Math.log(maxS) - Math.log(minS))) * 1000)}
              onChange={(e) => zoomTo(Math.exp(Math.log(minS) + (Number(e.target.value) / 1000) * (Math.log(maxS) - Math.log(minS))))}
              className="w-full accent-[var(--accent)]"
              aria-label={t("avatar.zoom")}
            />
            <ZoomIn className="size-4 shrink-0" />
          </div>
        )}
        <p className="text-center text-[12.5px] text-subtle">{t("avatar.cropHint")}</p>
        {save.error && <Notice tone="danger">{errorMessage(t, save.error)}</Notice>}
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!img} loading={save.isPending} onClick={() => save.mutate()}>
            {t("common.save")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
