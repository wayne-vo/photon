import { Component, type ReactNode } from "react";
import { AlertTriangle, Home, RotateCw } from "lucide-react";
import { I18nContext } from "@/lib/i18n";

const RELOAD_KEY = "photon.chunkReload";

/** A lazily loaded page could not be fetched – usually because Photon was updated while the app was open. */
export function isChunkError(err: unknown) {
  const msg = String((err as Error)?.message ?? err);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported|Failed to fetch dynamically|ChunkLoadError|Unable to preload CSS/i.test(msg);
}

/** Reloads once per minute at most, so a broken deployment cannot cause a reload loop. */
export function reloadForNewVersion() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
  window.location.reload();
  return true;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  static contextType = I18nContext;
  declare context: React.ContextType<typeof I18nContext>;
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[photon]", error);
    if (isChunkError(error)) reloadForNewVersion();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const t = this.context.t;
    const chunk = isChunkError(error);
    return (
      <div className="mx-auto max-w-lg py-10">
        <div className="rounded-3xl border border-line bg-surface p-6 shadow-card">
          <AlertTriangle className="mb-3 size-8 text-warning" />
          <h2 className="font-display text-xl font-bold">{chunk ? t("crash.updateTitle") : t("crash.title")}</h2>
          <p className="mt-1.5 text-[14.5px] text-muted">{chunk ? t("crash.updateText") : t("crash.text")}</p>
          {!chunk && <pre className="mt-4 max-h-40 overflow-auto rounded-xl bg-surface-2 p-3 text-[12px] whitespace-pre-wrap text-muted">{error.message}</pre>}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              onClick={() => window.location.reload()}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-accent-gradient px-4 text-sm font-semibold text-white"
            >
              <RotateCw className="size-4" /> {t("crash.reload")}
            </button>
            <a href="/" className="inline-flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-2 px-4 text-sm font-semibold">
              <Home className="size-4" /> {t("nav.mail")}
            </a>
          </div>
        </div>
      </div>
    );
  }
}
