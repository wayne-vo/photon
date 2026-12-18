import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { describeUserAgent, formatRelative } from "@/lib/format";
import { errorMessage, useT } from "@/lib/i18n";
import { addPasskey, isAbort, passkeysSupported } from "@/lib/passkey";
import { Badge, Button, Card, Notice, cn } from "@/components/ui";

interface Passkey {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

/** Settings → Security: passkeys for signing in with Face ID / Touch ID. */
export function PasskeysCard() {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["passkeys"], queryFn: () => api<Passkey[]>("/me/passkeys") });
  const [error, setError] = useState<unknown>(null);
  const add = useMutation({
    mutationFn: () => addPasskey(describeUserAgent(navigator.userAgent)),
    onMutate: () => setError(null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["passkeys"] }),
    onError: (err) => !isAbort(err) && setError(err),
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/me/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["passkeys"] }),
  });
  const items = list.data ?? [];
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-display text-[17px] font-bold">
          <Fingerprint className="size-5 text-accent" />
          {t("passkeys.title")}
        </h2>
        {items.length > 0 && <Badge tone="success">{items.length}</Badge>}
      </div>
      <p className="text-[14px] text-muted">{t("passkeys.intro")}</p>
      {items.length > 0 && (
        <div className="mt-4 overflow-hidden rounded-2xl border border-line">
          {items.map((p, i) => (
            <div key={p.id} className={cn("flex items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-line")}>
              <Fingerprint className="size-5 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14.5px] font-semibold">{p.name}</div>
                <div className="truncate text-[12.5px] text-subtle">
                  {t("passkeys.added", { when: formatRelative(p.createdAt, locale) })}
                  {p.lastUsedAt ? ` · ${t("passkeys.used", { when: formatRelative(p.lastUsedAt, locale) })}` : ""}
                </div>
              </div>
              <button
                className="rounded-lg p-2 text-subtle hover:bg-surface-2 hover:text-danger"
                aria-label={t("common.delete")}
                onClick={() => confirm(t("passkeys.deleteConfirm", { name: p.name })) && del.mutate(p.id)}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
        </div>
      )}
      {!passkeysSupported() ? (
        <div className="mt-4">
          <Notice tone="info">{t("passkeys.unsupported")}</Notice>
        </div>
      ) : (
        <Button variant={items.length ? "secondary" : "primary"} className="mt-4" icon={<Plus className="size-4" />} loading={add.isPending} onClick={() => add.mutate()}>
          {t("passkeys.add")}
        </Button>
      )}
      {error != null && (
        <div className="mt-3">
          <Notice tone="danger">{errorMessage(t, error)}</Notice>
        </div>
      )}
    </Card>
  );
}
