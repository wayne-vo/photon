import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { invalidateMail, useOverview } from "@/lib/mail";
import { Button, Field, Input, Modal, Notice } from "@/components/ui";

export function NewFolderDialog({ accountId, onClose }: { accountId: number; onClose: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const overview = useOverview();
  const [name, setName] = useState("");
  const [parent, setParent] = useState<number | "">("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const folders = overview.data?.folders.filter((f) => f.accountId === accountId && !["all", "flagged", "important"].includes(f.role)) ?? [];
  return (
    <Modal open onClose={onClose} title={t("mail.folder.new")}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr("");
          try {
            await api("/mail/folders", { body: { accountId, name, parentId: parent === "" ? null : parent } });
            void invalidateMail(qc);
            onClose();
          } catch (x) {
            setErr(errorMessage(t, x));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label={t("mail.folder.name")}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={80} />}</Field>
        <Field label={t("mail.folder.parent")} optional={t("common.optional")}>
          {(id) => (
            <select id={id} value={parent} onChange={(e) => setParent(e.target.value ? Number(e.target.value) : "")} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
              <option value="">{t("mail.folder.top")}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.path}
                </option>
              ))}
            </select>
          )}
        </Field>
        {err && <Notice tone="danger">{err}</Notice>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>
            {t("common.create")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
