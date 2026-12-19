import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { api, ApiError, useMe } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { AuthFrame } from "@/pages/Auth";
import { ScopeList, type Scope } from "@/pages/settings/Remote";
import { Button, Notice, Spinner } from "@/components/ui";

interface Request {
  client: { name: string; host: string };
  scopes: Scope[];
}

/** /oauth/authorize: an AI app (e.g. the Claude app) asks for access over MCP. The user picks the permissions. */
export function OAuthConsentPage() {
  const { t } = useT();
  const { user } = useMe();
  const { search } = useLocation();
  const params = Object.fromEntries(new URLSearchParams(search));
  const [req, setReq] = useState<Request | null>(null);
  const [scopes, setScopes] = useState<Scope[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);

  useEffect(() => {
    api<Request>(`/mcp/authorize${search}`)
      .then((r) => {
        setReq(r);
        setScopes(r.scopes);
      })
      .catch((e: unknown) => {
        // Some errors go back to the app that asked (it shows its own message).
        void e;
        setError(true);
      });
  }, [search]);

  const decide = async (approve: boolean) => {
    setBusy(approve ? "allow" : "deny");
    try {
      const r = await api<{ redirect: string }>("/mcp/authorize", { body: { params, approve, scopes } });
      window.location.href = r.redirect;
    } catch (e) {
      setBusy(null);
      if (e instanceof ApiError) setError(true);
    }
  };

  if (error) {
    return (
      <AuthFrame title="Photon" subtitle="">
        <Notice tone="danger">{t("consent.invalid")}</Notice>
      </AuthFrame>
    );
  }
  if (!req) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <AuthFrame title={t("consent.title", { name: req.client.name })} subtitle={t("consent.as", { name: user.displayName || user.username })}>
      <div className="space-y-4">
        <div className="text-[13px] font-bold tracking-[0.08em] text-subtle uppercase">{t("consent.choose")}</div>
        <ScopeList value={scopes} onChange={setScopes} disabled={!!busy} />
        <p className="text-[12.5px] text-muted">
          {t("consent.from", { host: req.client.host })} {t("consent.later")}
        </p>
        <div className="flex gap-2">
          <Button className="flex-1" loading={busy === "deny"} disabled={!!busy} onClick={() => void decide(false)}>
            {t("consent.deny")}
          </Button>
          <Button className="flex-1" variant="primary" loading={busy === "allow"} disabled={!!busy} onClick={() => void decide(true)}>
            {t("consent.allow")}
          </Button>
        </div>
      </div>
    </AuthFrame>
  );
}
