import { ChevronDown, Languages, X } from "lucide-react";
import { useNavigate } from "react-router";
import { errorMessage, useT } from "@/lib/i18n";
import { LANGUAGES, languageName, type Language, type useTranslation } from "@/lib/translate";
import { useMenu, type MenuItem } from "@/components/Menu";
import { Spinner } from "@/components/ui";

/** One entry per target language. */
export function languageItems(locale: string, onPick: (l: Language) => void, current?: Language | null): MenuItem[] {
  return LANGUAGES.map((l) => ({ label: languageName(l, locale), disabled: l === current, onClick: () => onPick(l) }));
}

/** Above a translated mail: state, target language, back to the original. */
export function TranslateBar({
  tr, to, from, original, onOriginal, onLanguage, onClose,
}: {
  tr: ReturnType<typeof useTranslation>;
  to: Language;
  from: Language | null;
  original: boolean;
  onOriginal: (v: boolean) => void;
  onLanguage: (l: Language) => void;
  onClose: () => void;
}) {
  const { t, locale } = useT();
  const menu = useMenu();
  const navigate = useNavigate();
  const link = "font-semibold text-accent hover:underline";
  return (
    <div className="mt-3 flex items-start gap-2 rounded-2xl border border-accent/25 bg-accent-soft py-1.5 pr-2 pl-3 text-[13px]">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-1">
        {tr.loading ? <Spinner className="size-4" /> : <Languages className="size-4 shrink-0 text-accent" />}
        {tr.error && !tr.loading ? (
          <>
            <span className="text-danger">{errorMessage(t, tr.error)}</span>
            {(tr.error as { code?: string }).code === "ai_no_key" ? (
              <button onClick={() => navigate("/settings/claude")} className={link}>{t("ai.setup")}</button>
            ) : (
              <button onClick={tr.retry} className={link}>{t("ai.tr.retry")}</button>
            )}
          </>
        ) : (
          <>
            <span>
              {tr.loading
                ? `${t("ai.tr.working")}${tr.progress > 0 ? ` ${Math.round(tr.progress * 100)} %` : ""}`
                : from && from !== to
                  ? t("ai.tr.from", { from: languageName(from, locale) })
                  : t("ai.tr.done")}
            </span>
            <button onClick={(e) => menu.openAt(e.currentTarget, languageItems(locale, onLanguage, to))} title={t("ai.tr.language")} className="inline-flex items-center gap-0.5 font-semibold text-accent">
              {languageName(to, locale)} <ChevronDown className="size-3.5" />
            </button>
            {tr.result && (
              <button onClick={() => onOriginal(!original)} className={link}>
                {original ? t("ai.tr.show") : t("ai.tr.original")}
              </button>
            )}
          </>
        )}
        {tr.partial && !tr.loading && <p className="w-full text-[12.5px] text-muted">{t("ai.tr.partial")}</p>}
      </div>
      <button onClick={onClose} title={tr.loading ? t("ai.stop") : t("ai.tr.close")} className="shrink-0 rounded-lg p-1.5 text-subtle hover:text-fg">
        <X className="size-4" />
      </button>
      {menu.node}
    </div>
  );
}
