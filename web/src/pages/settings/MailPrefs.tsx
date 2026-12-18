import { useT } from "@/lib/i18n";
import { usePref } from "@/lib/prefs";
import { Card, PageHeader, Segmented, Toggle } from "@/components/ui";

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-[15px] font-semibold">{title}</div>
        {hint && <div className="mt-0.5 text-[13px] text-subtle">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** How mail behaves – stored per user, the same on every device. */
export function MailPrefsPage() {
  const { t } = useT();
  const [threads, setThreads] = usePref<boolean>("mail.threads", true);
  const [categories, setCategories] = usePref<boolean>("mail.categories", true);
  const [images, setImages] = usePref<"always" | "ask">("mailImages", "always");
  const [undo, setUndo] = usePref<number>("mail.undoSeconds", 10);
  const [follow, setFollow] = usePref<number>("mail.followUpDays", 3);
  return (
    <div className="space-y-6">
      <PageHeader title={t("settings.mail")} subtitle={t("mailprefs.intro")} />
      <Card className="divide-y divide-line">
        <Row title={t("mailprefs.threads")} hint={t("mailprefs.threadsHint")}>
          <Toggle checked={threads} onChange={setThreads} />
        </Row>
        <Row title={t("mailprefs.categories")} hint={t("mailprefs.categoriesHint")}>
          <Toggle checked={categories} onChange={setCategories} />
        </Row>
        <Row title={t("mailprefs.images")} hint={t("mailprefs.imagesHint")}>
          <Segmented
            value={images}
            onChange={setImages}
            options={[
              { value: "always", label: t("mailprefs.images.always") },
              { value: "ask", label: t("mailprefs.images.ask") },
            ]}
          />
        </Row>
        <Row title={t("mailprefs.undo")} hint={t("mailprefs.undoHint")}>
          <Segmented
            value={String(undo)}
            onChange={(v) => setUndo(Number(v))}
            options={["0", "5", "10", "20", "30"].map((v) => ({ value: v, label: v === "0" ? t("mailprefs.off") : `${v} s` }))}
          />
        </Row>
        <Row title={t("mailprefs.followUp")} hint={t("mailprefs.followUpHint")}>
          <Segmented
            value={String(follow)}
            onChange={(v) => setFollow(Number(v))}
            options={["1", "3", "7"].map((v) => ({ value: v, label: t("mailprefs.days", { n: v }) }))}
          />
        </Row>
      </Card>
    </div>
  );
}
