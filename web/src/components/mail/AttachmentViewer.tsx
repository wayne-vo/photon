import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Cloud, Download, ExternalLink, FileStack, FileText, Share } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { fileNameFrom, isIOS, needsShareSheet } from "@/lib/download";
import { closeViewer, type ViewerFile } from "@/lib/viewer";
import { openPaperless } from "@/lib/paperless";
import type { MessageBody } from "@/lib/mail";
import { CloudPicker } from "@/components/CloudPicker";
import { PdfView } from "@/components/PdfView";
import { toast } from "@/components/Toast";
import { Spinner, cn } from "@/components/ui";

const kind = (type: string, name: string) =>
  /pdf/i.test(type) || /\.pdf$/i.test(name) ? "pdf" : /^image\/(png|jpe?g|gif|webp|avif|heic)/i.test(type) ? "image" : /^text\/plain/i.test(type) ? "text" : "other";

/**
 * Attachments and "mail as PDF" inside Photon: a full-screen view with a "Done" button, so an installed
 * iPhone/iPad app never ends up in iOS' file preview (which has no way back). Share/save goes through the
 * share sheet with the file already loaded, so the tap is never lost; Nextcloud and Paperless sit next to it.
 */
export function AttachmentViewer({ f }: { f: ViewerFile }) {
  const { t } = useT();
  const k = kind(f.type, f.name);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [cloud, setCloud] = useState(false);
  const shareSheet = needsShareSheet() || (isIOS() && typeof navigator.share === "function");

  // Load the file once: for sharing (iOS needs it ready within the tap) and for text/image display.
  useEffect(() => {
    let alive = true;
    fetch(f.url, { credentials: "same-origin" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const blob = await r.blob();
        const name = fileNameFrom(r.headers.get("content-disposition")) ?? f.name;
        if (!alive) return;
        setFile(new File([blob], name, { type: blob.type || f.type || "application/octet-stream" }));
        if (k === "text") setText(await blob.text());
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [f.url, f.name, f.type, k]);

  const [blobUrl, setBlobUrl] = useState("");
  useEffect(() => {
    if (!file || k !== "image") return;
    const u = URL.createObjectURL(file);
    setBlobUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file, k]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !cloud && closeViewer();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cloud]);

  const share = async () => {
    if (!file) return;
    if (shareSheet && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
      } catch {
        /* closed */
      }
      return;
    }
    const u = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = u;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 10000);
  };

  const toPaperless = async () => {
    if (!f.messageId) return;
    try {
      const b = await api<MessageBody>(`/mail/messages/${f.messageId}`);
      openPaperless({
        messageId: b.message.id,
        subject: b.message.subject,
        date: b.message.date,
        attachments: b.attachments.filter((a) => !a.inline).map(({ part, name, type, size }) => ({ part, name, type, size })),
        parts: f.part ? [f.part] : [],
        pdf: !f.part,
      });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };

  const btn = (icon: ReactNode, label: string, onClick: () => void, disabled = false) => (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-2 text-[13.5px] font-semibold text-accent hover:bg-accent-soft disabled:opacity-40 [&_svg]:size-[18px]"
    >
      {icon}
      <span className="max-sm:hidden">{label}</span>
    </button>
  );

  return createPortal(
    <div className="fixed inset-0 z-[77] flex flex-col bg-bg pt-[env(safe-area-inset-top)] animate-rise-in" role="dialog" aria-modal="true" aria-label={f.name}>
      <div className="flex shrink-0 items-center gap-1 border-b border-line bg-surface px-2 py-1.5">
        <button onClick={closeViewer} className="rounded-xl px-2.5 py-2 text-[15px] font-semibold text-accent hover:bg-accent-soft">
          {t("viewer.done")}
        </button>
        <div className="min-w-0 flex-1 truncate px-1 text-center text-[14.5px] font-semibold">{f.name}</div>
        {btn(shareSheet ? <Share /> : <Download />, shareSheet ? t("viewer.share") : t("common.download"), () => void share(), !file)}
        {f.messageId != null && btn(<Cloud />, "Nextcloud", () => setCloud(true))}
        {f.messageId != null && btn(<FileStack />, "Paperless", () => void toPaperless())}
        {!isIOS() && btn(<ExternalLink />, t("common.openInNewTab"), () => window.open(f.url.includes("?") ? f.url : `${f.url}?inline=1`, "_blank", "noopener"))}
      </div>
      <div className="min-h-0 flex-1">
        {failed ? (
          <p className="p-6 text-center text-[14.5px] text-muted">{t("error.generic")}</p>
        ) : k === "pdf" ? (
          <PdfView url={f.inlineUrl ?? f.url} className="relative h-full bg-surface-2" scrollClassName="h-full" />
        ) : k === "image" ? (
          blobUrl ? (
            <div className="flex h-full items-center justify-center overflow-auto p-3">
              <img src={blobUrl} alt={f.name} className="max-h-full max-w-full object-contain" />
            </div>
          ) : (
            <div className="flex h-full items-center justify-center"><Spinner /></div>
          )
        ) : k === "text" ? (
          text === null ? (
            <div className="flex h-full items-center justify-center"><Spinner /></div>
          ) : (
            <pre className="h-full overflow-auto p-4 text-[13.5px] leading-relaxed whitespace-pre-wrap">{text}</pre>
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <FileText className="size-12 text-subtle" />
            <p className="text-[14.5px] text-muted">{t("viewer.noPreview")}</p>
            <button onClick={() => void share()} disabled={!file} className={cn("rounded-xl bg-accent-soft px-4 py-2 text-[14.5px] font-semibold text-accent", !file && "opacity-50")}>
              {shareSheet ? t("viewer.share") : t("common.download")}
            </button>
          </div>
        )}
      </div>
      {cloud && f.messageId != null && (
        <CloudPicker
          mode="folder"
          title={t("cloud.storeOne")}
          confirm={t("cloud.storeHereOne")}
          remember="store"
          onPick={async (sid, x) => {
            try {
              const r = await api<{ saved: string[] }>(`/mail/messages/${f.messageId}/cloud`, {
                body: f.part ? { sourceId: sid, folder: x.path, pdf: false, attachments: true, parts: [f.part] } : { sourceId: sid, folder: x.path, pdf: true, attachments: false },
              });
              toast({ text: t("cloud.stored", { n: r.saved.length }) });
            } catch (e) {
              toast({ text: errorMessage(t, e), tone: "danger" });
            }
          }}
          onClose={() => setCloud(false)}
        />
      )}
    </div>,
    document.body,
  );
}
