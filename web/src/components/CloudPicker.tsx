import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ChevronLeft, File, FileImage, FileText, Folder, FolderPlus, Home } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { askText } from "./Prompt";
import { Button, Modal, Spinner, cn } from "./ui";

export interface CloudEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  type: string;
  modified: number;
}

export function useCloudSources() {
  return useQuery({ queryKey: ["files", "sources"], queryFn: () => api<{ id: number; label: string }[]>("/files/sources"), staleTime: 60_000 });
}

const icon = (e: CloudEntry) => (e.dir ? Folder : /^image\//.test(e.type) ? FileImage : /pdf|text|word|document/.test(e.type) ? FileText : File);

/**
 * Browse a Nextcloud: pick files (mode "files") or a folder (mode "folder").
 * Remembers the last folder per purpose, so storing mails lands in the same place next time.
 */
export function CloudPicker({ mode, title, confirm, remember, onPick, onClose }: {
  mode: "files" | "folder";
  title: string;
  confirm: string;
  remember: string;
  onPick: (sourceId: number, picked: { path: string; entries: CloudEntry[] }) => void | Promise<void>;
  onClose: () => void;
}) {
  const { t, locale } = useT();
  const navigate = useNavigate();
  const sources = useCloudSources();
  const [sid, setSid] = useState<number | null>(null);
  const source = sid ?? sources.data?.[0]?.id ?? null;
  const [path, setPath] = useState(() => {
    try {
      return localStorage.getItem(`photon.cloud.${remember}`) || "";
    } catch {
      return "";
    }
  });
  const [sel, setSel] = useState<CloudEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const list = useQuery({
    queryKey: ["files", source, path],
    queryFn: () => api<CloudEntry[]>(`/files/${source}/list?path=${encodeURIComponent(path)}`),
    enabled: !!source,
    retry: false,
  });
  const go = (p: string) => {
    setPath(p);
    setSel([]);
  };
  const parts = path.split("/").filter(Boolean);
  const done = async () => {
    if (!source) return;
    try {
      localStorage.setItem(`photon.cloud.${remember}`, path);
    } catch {
      /* ignore */
    }
    setBusy(true);
    try {
      await onPick(source, { path, entries: sel });
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={title}>
      {sources.isLoading ? (
        <div className="flex justify-center py-8"><Spinner /></div>
      ) : !sources.data?.length ? (
        <div className="space-y-4">
          <p className="text-[14.5px] text-muted">{t("cloud.none")}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                navigate("/settings/files");
              }}
            >
              {t("paperless.setUp")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {sources.data.length > 1 && (
            <select value={source ?? ""} onChange={(e) => { setSid(Number(e.target.value)); go(""); }} className="h-10 w-full rounded-xl border border-line bg-surface-2 px-3 text-[14.5px]">
              {sources.data.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          )}
          <div className="flex items-center gap-1 overflow-x-auto text-[13.5px] font-semibold whitespace-nowrap text-muted">
            {parts.length > 0 && (
              <button onClick={() => go(parts.slice(0, -1).join("/"))} className="rounded-lg p-1 hover:bg-surface-2"><ChevronLeft className="size-4" /></button>
            )}
            <button onClick={() => go("")} className="rounded-lg p-1 hover:bg-surface-2"><Home className="size-4" /></button>
            {parts.map((p, i) => (
              <span key={i} className="flex items-center gap-1">
                /<button onClick={() => go(parts.slice(0, i + 1).join("/"))} className="rounded px-1 hover:bg-surface-2">{p}</button>
              </span>
            ))}
            <span className="flex-1" />
            {mode === "folder" && (
              <button
                onClick={async () => {
                  const n = await askText({ title: t("cloud.newFolder"), label: t("mail.folder.name"), value: "" });
                  if (n) go([...parts, n.replace(/\//g, "-")].join("/"));
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-accent hover:bg-accent-soft"
              >
                <FolderPlus className="size-4" /> {t("cloud.newFolder")}
              </button>
            )}
          </div>
          <div className="h-[46vh] overflow-y-auto rounded-2xl border border-line">
            {list.isLoading ? (
              <div className="flex justify-center py-10"><Spinner /></div>
            ) : list.isError ? (
              <p className="p-4 text-[14px] text-subtle">{(list.error as { status?: number })?.status === 404 ? t("cloud.newHere") : errorMessage(t, list.error)}</p>
            ) : !list.data?.length ? (
              <p className="p-4 text-[14px] text-subtle">{t("cloud.empty")}</p>
            ) : (
              list.data
                .filter((e) => mode === "files" || e.dir)
                .map((e) => {
                  const I = icon(e);
                  const on = sel.some((x) => x.path === e.path);
                  return (
                    <button
                      key={e.path}
                      onClick={() => (e.dir ? go(e.path) : setSel(on ? sel.filter((x) => x.path !== e.path) : [...sel, e]))}
                      className={cn("flex w-full items-center gap-3 border-b border-line px-3 py-2 text-left last:border-0", on ? "bg-accent-soft" : "hover:bg-surface-2")}
                    >
                      <I className={cn("size-5 shrink-0", e.dir ? "text-accent" : "text-subtle")} />
                      <span className="min-w-0 flex-1 truncate text-[14.5px]">{e.name}</span>
                      {!e.dir && <span className="shrink-0 text-[12px] text-subtle">{(e.size / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB</span>}
                    </button>
                  );
                })
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            {mode === "files" && sel.length > 0 && <span className="mr-auto text-[13px] text-muted">{t("cloud.selected", { n: sel.length })}</span>}
            <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={busy} disabled={mode === "files" && !sel.length} onClick={() => void done()}>
              {confirm}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
