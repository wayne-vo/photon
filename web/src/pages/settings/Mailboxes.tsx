import { useT } from "@/lib/i18n";
import { PageHeader } from "@/components/ui";

/** Placeholder until mailboxes can be added. */
export function MailboxesPage() {
  const { t } = useT();
  return <PageHeader title={t("settings.mailboxes")} subtitle={t("mail.comingSoon")} />;
}
