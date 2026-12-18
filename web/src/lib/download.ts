import { useSyncExternalStore } from "react";

/**
 * Downloads without leaving the app.
 *
 * In an installed PWA on iPhone/iPad, following a link to a file (even with
 * `download`) replaces the app with iOS' file preview, which has no way back
 * because a standalone app has no browser chrome. There we fetch the file and
 * hand it to the share sheet instead ("Save Image", "Save to Files", …).
 * Everywhere else a hidden `<a download>` is enough and never navigates.
 */

export interface DownloadItem {
  url: string;
  /** Used when the server sends no file name. */
  name?: string;
}

/** Above this the file is not loaded into memory for the share sheet. */
const SHARE_LIMIT = 500 * 1024 * 1024;

export function isIOS() {
  const ua = navigator.userAgent;
  return /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export function isStandalone() {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches;
}

/** True where a plain link to a file would strand the user. */
export function needsShareSheet() {
  return isIOS() && isStandalone();
}

// ---- Status shown by <DownloadStatus /> ---------------------------------------

/** Why the share sheet opens: saving a file, or printing it (iOS has "Print" in the share sheet). */
export type SharePurpose = "save" | "print" | "share";

export type DownloadState =
  | { kind: "idle" }
  | { kind: "loading"; label: string; purpose: SharePurpose }
  /** The share sheet needs a fresh tap after a long fetch. */
  | { kind: "ready"; files: File[]; purpose: SharePurpose }
  | { kind: "error"; label: string; purpose: SharePurpose };

let state: DownloadState = { kind: "idle" };
const listeners = new Set<() => void>();
function set(next: DownloadState) {
  state = next;
  listeners.forEach((l) => l());
}
export function useDownloadState() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
export function dismissDownload() {
  set({ kind: "idle" });
}

// ---- Public API --------------------------------------------------------------

export function download(items: DownloadItem | DownloadItem[]) {
  const list = Array.isArray(items) ? items : [items];
  if (!list.length) return;
  if (needsShareSheet() && typeof navigator.share === "function") void viaShareSheet(list);
  else viaLinks(list);
}

/** Browsers allow several downloads in a row after one confirmation. */
function viaLinks(list: DownloadItem[]) {
  list.forEach((it, i) =>
    window.setTimeout(() => {
      const a = document.createElement("a");
      a.href = it.url;
      a.download = it.name ?? "";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, i * 400),
  );
}

/**
 * Printing on iPhone/iPad: window.print() does nothing in a home-screen app and is blocked in Safari
 * when it does not come straight from a tap. The share sheet has "Print" (AirPrint) – hand the file there.
 */
export function shareToPrint(item: DownloadItem) {
  void viaShareSheet([item], "print");
}

/** iPhone/iPad "Share" button: the file in the share sheet (Print, Save to Files, Messages, …). */
export function shareFile(item: DownloadItem) {
  void viaShareSheet([item], "share");
}

async function viaShareSheet(list: DownloadItem[], purpose: SharePurpose = "save") {
  const label = list.length === 1 ? (list[0].name ?? "") : String(list.length);
  set({ kind: "loading", label, purpose });
  let files: File[];
  try {
    files = await Promise.all(list.map(fetchFile));
  } catch (err) {
    if ((err as Error)?.message === "too large") {
      // Too big to hold in memory: a separate browser sheet that has a "Done" button.
      set({ kind: "idle" });
      list.forEach((it) => window.open(it.url, "_blank", "noopener"));
    } else set({ kind: "error", label, purpose });
    return;
  }
  if (!navigator.canShare?.({ files })) {
    // Very old iOS: last resort, a separate browser sheet that has a "Done" button.
    set({ kind: "idle" });
    list.forEach((it) => window.open(it.url, "_blank", "noopener"));
    return;
  }
  await shareFiles(files, purpose);
}

/** Called from the "Save" button when the first attempt lost the tap. */
export async function shareFiles(files: File[], purpose: SharePurpose = "save") {
  try {
    await navigator.share({ files });
    set({ kind: "idle" });
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === "AbortError") set({ kind: "idle" });
    // The tap that started the download has expired while loading – ask for another.
    else if (name === "NotAllowedError") set({ kind: "ready", files, purpose });
    else set({ kind: "error", label: files[0]?.name ?? "", purpose });
  }
}

async function fetchFile(it: DownloadItem): Promise<File> {
  const res = await fetch(it.url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(String(res.status));
  const size = Number(res.headers.get("content-length") ?? 0);
  if (size > SHARE_LIMIT) throw new Error("too large");
  const blob = await res.blob();
  const name = fileNameFrom(res.headers.get("content-disposition")) ?? it.name ?? "download";
  return new File([blob], name, { type: blob.type || res.headers.get("content-type") || "application/octet-stream" });
}

export function fileNameFrom(disposition: string | null): string | undefined {
  if (!disposition) return undefined;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/.exec(disposition);
  return plain ? (plain[2] ?? plain[1]).trim() : undefined;
}
