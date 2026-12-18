import { useState, useSyncExternalStore } from "react";
import { useT } from "@/lib/i18n";
import { Button, Field, Input, Modal } from "./ui";

/** App-wide small dialogs: ask for a text (rename …) or confirm something. One at a time; <PromptHost /> sits in the Shell. */
type Ask =
  | { kind: "text"; title: string; label: string; value: string; placeholder?: string; confirm?: string; resolve: (v: string | null) => void }
  | { kind: "confirm"; title: string; text: string; confirm?: string; danger?: boolean; resolve: (v: boolean) => void };

let current: Ask | null = null;
const listeners = new Set<() => void>();
const set = (a: Ask | null) => {
  current = a;
  listeners.forEach((l) => l());
};

export function askText(o: { title: string; label: string; value?: string; placeholder?: string; confirm?: string }) {
  return new Promise<string | null>((resolve) => set({ kind: "text", value: "", ...o, resolve }));
}
export function askConfirm(o: { title: string; text: string; confirm?: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) => set({ kind: "confirm", ...o, resolve }));
}

function TextAsk({ a }: { a: Extract<Ask, { kind: "text" }> }) {
  const { t } = useT();
  const [v, setV] = useState(a.value);
  const close = (r: string | null) => {
    set(null);
    a.resolve(r);
  };
  return (
    <Modal open onClose={() => close(null)} title={a.title}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          close(v.trim());
        }}
      >
        <Field label={a.label}>{(id) => <Input id={id} value={v} onChange={(e) => setV(e.target.value)} placeholder={a.placeholder} autoFocus onFocus={(e) => e.currentTarget.select()} maxLength={120} />}</Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => close(null)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary">
            {a.confirm ?? t("common.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ConfirmAsk({ a }: { a: Extract<Ask, { kind: "confirm" }> }) {
  const { t } = useT();
  const close = (r: boolean) => {
    set(null);
    a.resolve(r);
  };
  return (
    <Modal open onClose={() => close(false)} title={a.title}>
      <p className="text-[14.5px] text-muted">{a.text}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => close(false)}>
          {t("common.cancel")}
        </Button>
        <Button variant={a.danger ? "danger" : "primary"} onClick={() => close(true)}>
          {a.confirm ?? t("common.ok")}
        </Button>
      </div>
    </Modal>
  );
}

export function PromptHost() {
  const a = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
  if (!a) return null;
  return a.kind === "text" ? <TextAsk key={a.title} a={a} /> : <ConfirmAsk key={a.title} a={a} />;
}
