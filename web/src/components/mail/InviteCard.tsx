import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CalendarDays, CalendarX, Check, HelpCircle, MapPin, Users, X } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { invalidateDav, useCollections } from "@/lib/dav";
import { invalidateMail, type Invite } from "@/lib/mail";
import { formatRange } from "@/pages/calendar/EventDialog";
import { toast } from "@/components/Toast";
import { Button, cn } from "@/components/ui";

type Answer = "ACCEPTED" | "TENTATIVE" | "DECLINED" | "REMOVE";

/** An invitation in a mail: when, where, who – and accept / maybe / decline straight into the calendar. */
export function InviteCard({ messageId, invite }: { messageId: number; invite: Invite }) {
  const { t, locale } = useT();
  const qc = useQueryClient();
  const cols = useCollections("calendar");
  const [col, setCol] = useState<number>(invite.savedCollectionId ?? cols.writable[0]?.id ?? 0);
  const [busy, setBusy] = useState<Answer | null>(null);
  const [status, setStatus] = useState(invite.myStatus);
  const cancelled = invite.method === "CANCEL";
  const isReply = invite.method === "REPLY";
  const answer = async (response: Answer) => {
    setBusy(response);
    try {
      await api(`/mail/messages/${messageId}/invite`, { body: { response, collectionId: col || undefined } });
      setStatus(response === "REMOVE" ? "" : response);
      void invalidateDav(qc);
      void invalidateMail(qc);
      toast({
        text:
          response === "REMOVE" ? t("invite.removed") : response === "DECLINED" ? t("invite.declinedToast") : t("invite.savedToast", { name: cols.writable.find((c) => c.id === col)?.name ?? "" }),
      });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(null);
    }
  };
  const going = invite.attendees.filter((a) => a.status === "accepted").length;
  const statusText: Record<string, string> = { ACCEPTED: t("invite.accepted"), TENTATIVE: t("invite.tentative"), DECLINED: t("invite.declined") };
  return (
    <div className={cn("mt-3 overflow-hidden rounded-2xl border", cancelled ? "border-danger/30 bg-danger-soft" : "border-accent/25 bg-accent-soft")}>
      <div className="flex items-start gap-3 p-3.5">
        <span className={cn("inline-flex size-10 shrink-0 items-center justify-center rounded-xl text-white", cancelled ? "bg-danger" : "bg-accent")}>
          {cancelled ? <CalendarX className="size-5" /> : <CalendarDays className="size-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-bold tracking-wide text-muted uppercase">
            {cancelled ? t("invite.cancelled") : isReply ? t("invite.reply") : t("invite.title")}
          </div>
          <div className="text-[16px] leading-snug font-bold">{invite.summary || t("cal.noTitle")}</div>
          <div className="mt-0.5 text-[13.5px] text-muted">{formatRange(invite, locale)}</div>
          {invite.location && (
            <div className="mt-0.5 flex items-center gap-1 text-[13.5px] text-muted">
              <MapPin className="size-3.5 shrink-0" /> <span className="truncate">{invite.location}</span>
            </div>
          )}
          {(invite.organizer || invite.attendees.length > 0) && (
            <div className="mt-0.5 flex items-center gap-1 text-[13px] text-subtle">
              <Users className="size-3.5 shrink-0" />
              <span className="truncate">
                {invite.organizer && t("invite.by", { name: invite.organizer.name || invite.organizer.email })}
                {invite.attendees.length > 0 && ` · ${t("invite.people", { n: invite.attendees.length, yes: going })}`}
              </span>
            </div>
          )}
          {status && statusText[status] && !cancelled && (
            <div className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[12px] font-semibold">
              <CalendarCheck className="size-3.5 text-accent" /> {statusText[status]}
              {invite.savedEventId && ` · ${t("invite.inCalendar")}`}
            </div>
          )}
        </div>
      </div>
      {!isReply && !invite.iAmOrganizer && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line/60 px-3.5 py-2.5">
          {cancelled ? (
            invite.savedEventId ? (
              <Button size="sm" variant="danger" loading={busy === "REMOVE"} onClick={() => void answer("REMOVE")} icon={<X className="size-4" />}>
                {t("invite.remove")}
              </Button>
            ) : (
              <span className="text-[13px] text-muted">{t("invite.notInCalendar")}</span>
            )
          ) : cols.writable.length === 0 ? (
            <span className="text-[13px] text-muted">{t("invite.noCalendar")}</span>
          ) : (
            <>
              <Button size="sm" variant={status === "ACCEPTED" ? "primary" : "secondary"} loading={busy === "ACCEPTED"} onClick={() => void answer("ACCEPTED")} icon={<Check className="size-4" />}>
                {t("invite.accept")}
              </Button>
              <Button size="sm" variant={status === "TENTATIVE" ? "primary" : "secondary"} loading={busy === "TENTATIVE"} onClick={() => void answer("TENTATIVE")} icon={<HelpCircle className="size-4" />}>
                {t("invite.maybe")}
              </Button>
              <Button size="sm" variant={status === "DECLINED" ? "danger" : "secondary"} loading={busy === "DECLINED"} onClick={() => void answer("DECLINED")} icon={<X className="size-4" />}>
                {t("invite.decline")}
              </Button>
              {cols.writable.length > 1 && (
                <select value={col} onChange={(e) => setCol(Number(e.target.value))} className="ml-auto h-9 max-w-[45%] rounded-xl border border-line bg-surface px-2 text-[13.5px]" title={t("cal.calendar")}>
                  {cols.writable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
