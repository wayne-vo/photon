import { Inbox } from "lucide-react";
import { useT } from "@/lib/i18n";
import { PageHeader } from "@/components/ui";

/** Placeholder until the mail view lands. */
export function MailPage() {
  const { t } = useT();
  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.mail")} />
      <div className="flex flex-col items-center gap-3 rounded-3xl border border-line bg-surface p-10 text-center shadow-card">
        <Inbox className="size-10 text-accent" />
        <p className="text-muted">{t("mail.comingSoon")}</p>
      </div>
    </div>
  );
}
