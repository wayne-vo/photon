import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CornerDownLeft, Delete, Lock, X } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { invalidateMail } from "@/lib/mail";
import { openWebmail, useWebmailRequest, type WebmailRequest } from "@/lib/webmail";
import { toast } from "@/components/Toast";
import { Button, Input, Notice, Spinner } from "@/components/ui";

type InputEvent =
  | { type: "tap"; x: number; y: number }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string };
const KEYS = ["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];

/** The page in the server's browser as a live picture: taps, scrolling and text go there, pictures come back. */
function WebmailView({ req, onClose }: { req: WebmailRequest; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const area = useRef<HTMLDivElement>(null);
  const [id, setId] = useState("");
  const [frame, setFrame] = useState<{ data: string; width: number; height: number } | null>(null);
  const [host, setHost] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [field, setField] = useState("");
  const [text, setText] = useState("");
  const [attempt, setAttempt] = useState(0);
  const isNew = !req.accountId;
  const fallbackName = req.variant === "work" ? "Microsoft 365" : "Outlook.com";

  useEffect(() => {
    let es: EventSource | null = null;
    let gone = false;
    let session = "";
    const r = area.current!.getBoundingClientRect();
    const size = { width: Math.min(1600, Math.max(300, Math.round(r.width))), height: Math.min(1400, Math.max(300, Math.round(r.height))) };
    const leave = () => void api(`/mail/webmail/${session}`, { method: "DELETE" }).then(() => invalidateMail(qc)).catch(() => undefined);
    setErr("");
    setFrame(null);
    void api<{ id: string }>("/mail/webmail", { body: { email: req.email || undefined, name: req.name, accountId: req.accountId, variant: req.variant, ...size } })
      .then((x) => {
        session = x.id;
        if (gone) return leave();
        setId(x.id);
        es = new EventSource(`/api/mail/webmail/${x.id}/events?width=${size.width}&height=${size.height}&density=${window.devicePixelRatio > 1 ? 2 : 1}`);
        es.addEventListener("frame", (e) => setFrame(JSON.parse((e as MessageEvent<string>).data)));
        es.addEventListener("state", (e) => {
          const s = JSON.parse((e as MessageEvent<string>).data) as { host: string; signedIn: boolean; closed: boolean };
          setHost(s.host);
          setSignedIn(s.signedIn);
          if (s.closed) {
            es?.close();
            if (!gone) setErr(errorMessage(t, { code: "webmail_closed" }));
          }
        });
      })
      .catch((e) => !gone && setErr(errorMessage(t, e)));
    return () => {
      gone = true;
      es?.close();
      if (session) leave();
    };
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new mailbox is taken over as soon as Outlook shows the inbox.
  useEffect(() => {
    if (!isNew || !signedIn || !id || saving) return;
    setSaving(true);
    api(`/mail/webmail/${id}/finish`, { method: "POST" })
      .then(() => {
        toast({ text: t("webmail.connected") });
        void invalidateMail(qc);
        onClose();
      })
      .catch((e) => setErr(errorMessage(t, e)));
  }, [isNew, signedIn, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // One request at a time, in order; what comes in meanwhile goes out together.
  const queue = useRef<InputEvent[]>([]);
  const sending = useRef(false);
  const send = (...events: InputEvent[]) => {
    for (const e of events) {
      const last = queue.current.at(-1);
      if (e.type === "wheel" && last?.type === "wheel") Object.assign(last, { x: e.x, y: e.y, dx: last.dx + e.dx, dy: last.dy + e.dy });
      else if (e.type === "text" && last?.type === "text") last.text += e.text;
      else queue.current.push(e);
    }
    if (sending.current || !id) return;
    sending.current = true;
    void (async () => {
      while (queue.current.length) {
        const batch = queue.current.splice(0, 100);
        try {
          const r = await api<{ editable: string }>(`/mail/webmail/${id}/input`, { body: { events: batch } });
          setField(r.editable);
        } catch (e) {
          queue.current = [];
          toast({ text: errorMessage(t, e), tone: "danger" });
        }
      }
      sending.current = false;
    })();
  };

  const img = useRef<HTMLImageElement>(null);
  const at = (x: number, y: number) => {
    const r = img.current?.getBoundingClientRect();
    if (!r || !frame) return null;
    const p = { x: ((x - r.left) / r.width) * frame.width, y: ((y - r.top) / r.height) * frame.height };
    return p.x >= 0 && p.y >= 0 && p.x <= frame.width && p.y <= frame.height ? p : null;
  };
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const down = (e: PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerType === "mouse") return;
    const dx = d.x - e.clientX;
    const dy = d.y - e.clientY;
    if (!d.moved && Math.hypot(dx, dy) < 8) return;
    const p = at(e.clientX, e.clientY);
    drag.current = { x: e.clientX, y: e.clientY, moved: true };
    if (p) send({ type: "wheel", ...p, dx, dy });
  };
  const up = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const p = at(e.clientX, e.clientY);
    if (p) send({ type: "tap", ...p });
  };
  // Not passive, or the page behind would scroll along.
  useEffect(() => {
    const el = area.current;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = at(e.clientX, e.clientY);
      if (p) send({ type: "wheel", ...p, dx: e.deltaX, dy: e.deltaY });
    };
    el?.addEventListener("wheel", wheel, { passive: false });
    return () => el?.removeEventListener("wheel", wheel);
  });
  const key = (e: KeyboardEvent) => {
    if (KEYS.includes(e.key)) send({ type: "key", key: e.key });
    else if (e.key.length === 1 && !e.metaKey && (!e.ctrlKey || e.altKey)) send({ type: "text", text: e.key });
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(...(text ? [{ type: "text", text } as const] : []), { type: "key", key: "Enter" });
    setText("");
  };

  return createPortal(
    <div className="kb-fit fixed inset-0 z-[78] flex items-center justify-center md:p-6" role="dialog" aria-modal="true" aria-label={fallbackName}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
      <div className="relative flex h-full w-full flex-col overflow-hidden bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:max-w-[1200px] md:rounded-[24px] md:border md:border-line md:py-0 md:shadow-float">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Lock className="size-4 shrink-0 text-subtle" />
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{host || fallbackName}</span>
          <button onClick={onClose} className="rounded-full p-2 text-muted hover:bg-surface-2 hover:text-fg" aria-label={t("common.close")}>
            <X className="size-5" />
          </button>
        </div>
        <div
          ref={area}
          tabIndex={0}
          onKeyDown={key}
          onPaste={(e) => send({ type: "text", text: e.clipboardData.getData("text/plain") })}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => (drag.current = null)}
          onContextMenu={(e) => e.preventDefault()}
          data-testid="webmail-area"
          className="relative min-h-0 flex-1 touch-none overflow-hidden bg-surface-2 outline-none"
        >
          {frame && <img ref={img} src={`data:image/jpeg;base64,${frame.data}`} alt="" draggable={false} className="pointer-events-none block w-full select-none" />}
          {(!frame || saving) && !err && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface-2/80 text-[14px] text-muted">
              <Spinner /> {saving ? t("webmail.saving") : t("webmail.loading")}
            </div>
          )}
          {err && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface p-6">
              <Notice tone="danger">{err}</Notice>
              <Button
                onClick={() => {
                  setSaving(false);
                  setSignedIn(false);
                  setAttempt(attempt + 1);
                }}
              >
                {t("webmail.retry")}
              </Button>
            </div>
          )}
        </div>
        <form onSubmit={submit} className="flex items-center gap-2 border-t border-line p-2">
          <Input
            type={field === "password" ? "password" : "text"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={field ? t(field === "password" ? "webmail.typePassword" : "webmail.type") : t("webmail.tapFirst")}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            data-1p-ignore
            className="min-w-0 flex-1"
          />
          <Button
            type="button"
            disabled={!text}
            onClick={() => {
              send({ type: "text", text });
              setText("");
            }}
          >
            {t("webmail.insert")}
          </Button>
          <Button type="button" aria-label={t("webmail.backspace")} title={t("webmail.backspace")} onClick={() => send({ type: "key", key: "Backspace" })} icon={<Delete className="size-4" />} />
          <Button type="submit" variant="primary" aria-label="Enter" title="Enter" icon={<CornerDownLeft className="size-4" />} />
        </form>
      </div>
    </div>,
    document.body,
  );
}

export function WebmailHost() {
  const req = useWebmailRequest();
  if (!req) return null;
  return <WebmailView key={`${req.accountId ?? ""}:${req.email}`} req={req} onClose={() => openWebmail(null)} />;
}
