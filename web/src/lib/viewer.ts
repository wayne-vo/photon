import { useSyncExternalStore } from "react";

/** A file shown in Photon's own viewer (attachment or "mail as PDF"). <ViewerGate /> in the Shell draws it. */
export interface ViewerFile {
  /** Where to fetch the file. Not needed when `blob` is given (a file taken out of a ZIP or a forwarded mail). */
  url?: string;
  blob?: Blob;
  /** For the PDF renderer, if the download URL forces "attachment". */
  inlineUrl?: string;
  name: string;
  type: string;
  /** Set for files of a mail: Nextcloud / Paperless buttons. Without part = the mail itself as PDF. */
  messageId?: number;
  part?: string;
  /** The file this one was opened from (ZIP, mail in a mail): "Done" goes back there. */
  back?: ViewerFile;
}

let current: ViewerFile | null = null;
const listeners = new Set<() => void>();
export function openViewer(f: ViewerFile | null) {
  current = f;
  listeners.forEach((l) => l());
}
export const closeViewer = () => openViewer(null);
export function useViewer() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

/** A mail attachment in the viewer. */
export function viewAttachment(messageId: number, a: { part: string; name: string; type: string }) {
  const base = `/api/mail/messages/${messageId}/parts/${encodeURIComponent(a.part)}`;
  openViewer({ url: base, inlineUrl: `${base}?inline=1`, name: a.name, type: a.type, messageId, part: a.part });
}

/** The mail itself as PDF in the viewer. */
export function viewMailPdf(messageId: number, subject: string) {
  openViewer({ url: `/api/mail/messages/${messageId}/pdf`, name: `${(subject || "Mail").slice(0, 80)}.pdf`, type: "application/pdf", messageId });
}
