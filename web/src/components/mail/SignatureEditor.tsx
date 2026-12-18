import { useEffect, useRef } from "react";
import { Bold, Image as ImageIcon, Italic, Link2, Underline } from "lucide-react";
import { useT } from "@/lib/i18n";
import { textToHtml } from "@/lib/compose";
import { askText } from "@/components/Prompt";
import { toast } from "@/components/Toast";

/** Shrinks a picture to at most `max` px wide and returns it as a data: URL (sent as an inline attachment). */
async function pictureDataUrl(file: File, max = 480) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = no;
      i.src = url;
    });
    const scale = Math.min(1, max / img.naturalWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const png = file.type === "image/png" || file.type === "image/gif";
    return { src: c.toDataURL(png ? "image/png" : "image/jpeg", 0.88), width: c.width };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Small rich-text editor for signatures: bold, italic, underline, links and a picture (logo). */
export function SignatureEditor({ value, onChange, placeholder }: { value: string; onChange: (html: string) => void; placeholder?: string }) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const html = /<[a-z][\s\S]*>/i.test(value) ? value : textToHtml(value);
    if (el.innerHTML !== html && document.activeElement !== el) el.innerHTML = html;
  }, [value]);
  const emit = () => onChange(ref.current?.innerHTML === "<br>" ? "" : ref.current?.innerHTML ?? "");
  const cmd = (c: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(c, false, arg);
    emit();
  };
  const btn = (icon: React.ReactNode, title: string, on: () => void) => (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={on} title={title} className="rounded-lg p-1.5 text-muted hover:bg-surface hover:text-fg">
      {icon}
    </button>
  );
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface-2 focus-within:border-accent">
      <div className="flex items-center gap-0.5 border-b border-line px-1.5 py-1">
        {btn(<Bold className="size-4" />, t("sig.bold"), () => cmd("bold"))}
        {btn(<Italic className="size-4" />, t("sig.italic"), () => cmd("italic"))}
        {btn(<Underline className="size-4" />, t("sig.underline"), () => cmd("underline"))}
        {btn(<Link2 className="size-4" />, t("sig.link"), async () => {
          const sel = window.getSelection();
          const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
          const u = await askText({ title: t("sig.link"), label: "URL", value: "https://" });
          if (!u) return;
          ref.current?.focus();
          if (range) {
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
          cmd("createLink", /^(https?:|mailto:|tel:)/i.test(u) ? u : `https://${u}`);
        })}
        {btn(<ImageIcon className="size-4" />, t("sig.image"), () => file.current?.click())}
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            if (f.size > 8 * 1024 * 1024) return toast({ text: t("sig.tooBig"), tone: "danger" });
            const { src, width } = await pictureDataUrl(f);
            cmd("insertHTML", `<img src="${src}" width="${Math.min(width, 240)}" alt="">`);
          }}
        />
      </div>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        onInput={emit}
        onBlur={emit}
        data-placeholder={placeholder}
        className="compose-editor min-h-[110px] px-3.5 py-2.5 text-[15px] outline-none empty:before:text-subtle empty:before:content-[attr(data-placeholder)] [&_img]:inline-block [&_img]:max-w-[240px]"
      />
    </div>
  );
}
