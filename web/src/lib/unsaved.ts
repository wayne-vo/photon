/**
 * Guard for unsaved editor changes. The text editor registers a check while it is open;
 * the viewer asks before closing or switching files.
 */
let check: (() => boolean) | null = null;

export function setUnsavedCheck(fn: (() => boolean) | null) {
  check = fn;
}

export function hasUnsaved() {
  return check?.() ?? false;
}

/** True when it is fine to leave (nothing unsaved, or the user agreed to discard). */
export function confirmLeave(question: string) {
  return !hasUnsaved() || confirm(question);
}
