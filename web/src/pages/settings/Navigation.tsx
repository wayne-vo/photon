import { useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Layers, RotateCcw, Shapes } from "lucide-react";
import { useT } from "@/lib/i18n";
import { accountName } from "@/lib/mail";
import { useNavLayout, type NavEntry } from "@/lib/navLayout";
import { contextMenu } from "@/components/Menu";
import { AccountIcon, openIconPicker } from "@/components/mail/AccountIcon";
import { Badge, Button, Card, PageHeader, Spinner, cn } from "@/components/ui";

/** Settings → Seitenleiste: order the sidebar (and the phone's tabs), hide and show entries. */
export function NavigationPage() {
  const { t } = useT();
  const layout = useNavLayout();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  if (!layout.ready) return <Spinner />;
  const accounts = layout.entries.flatMap((e) => (e.kind === "account" ? [e.account] : []));
  const pages = layout.pages;
  const boxes = layout.boxes;
  const hidden = layout.entries.filter((e) => e.hidden);
  const tabKeys = new Set(layout.tabs.map((e) => e.key));

  const look = (e: NavEntry) => {
    if (e.kind === "page") {
      const Icon = e.page.icon;
      return { icon: <Icon className="size-[18px]" strokeWidth={2.1} />, label: t(e.page.label), hint: "" };
    }
    if (e.kind === "account")
      return {
        icon: <AccountIcon account={e.account} className="size-[18px]" />,
        label: accountName(e.account, accounts),
        hint: `${t("navLayout.mailbox")} · ${e.account.email}`,
      };
    return { icon: <Layers className="size-[18px]" strokeWidth={2.1} />, label: t("mail.allMailboxes"), hint: "" };
  };

  const row = (e: NavEntry, i: number, list: NavEntry[]) => {
    const l = look(e);
    const menu = contextMenu(() => [
      ...(!e.hidden
        ? [
            { label: t("navLayout.up"), icon: <ArrowUp />, disabled: i === 0, onClick: () => layout.move(e.key, -1) },
            { label: t("navLayout.down"), icon: <ArrowDown />, disabled: i === list.length - 1, onClick: () => layout.move(e.key, 1) },
            { label: t("navLayout.top"), icon: <ArrowUp />, disabled: i === 0, onClick: () => layout.toFirst(e.key) },
            { label: t("navLayout.bottom"), icon: <ArrowDown />, disabled: i === list.length - 1, onClick: () => layout.toLast(e.key) },
          ]
        : []),
      ...(e.kind === "account" ? [{ label: t("accountIcon.change"), icon: <Shapes />, separator: true, onClick: () => openIconPicker(e.account) }] : []),
      e.hidden
        ? { label: t("navLayout.show"), icon: <Eye />, separator: !e.hidden, onClick: () => layout.setHidden(e.key, false) }
        : { label: t("navLayout.hide"), icon: <EyeOff />, separator: true, onClick: () => layout.setHidden(e.key, true) },
    ]);
    return (
      <div
        key={e.key}
        draggable={!e.hidden}
        onDragStart={(ev) => {
          ev.dataTransfer.effectAllowed = "move";
          ev.dataTransfer.setData("text/plain", e.key);
          setDragging(e.key);
        }}
        onDragEnd={() => {
          setDragging(null);
          setOver(null);
        }}
        onDragOver={(ev) => {
          if (!dragging || e.hidden || dragging === e.key || !list.some((x) => x.key === dragging)) return;
          ev.preventDefault();
          setOver(e.key);
        }}
        onDragLeave={() => setOver((o) => (o === e.key ? null : o))}
        onDrop={(ev) => {
          ev.preventDefault();
          if (!dragging || dragging === e.key || !list.some((x) => x.key === dragging)) return;
          // Dropped on a row further down → after it; further up → before it.
          const from = list.findIndex((x) => x.key === dragging);
          const before = from < i ? (list[i + 1]?.key ?? null) : e.key;
          layout.moveBefore(dragging, before);
          setDragging(null);
          setOver(null);
        }}
        {...menu}
        className={cn(
          "flex items-center gap-3 px-3 py-2.5 transition",
          i > 0 && "border-t border-line",
          dragging === e.key && "opacity-40",
          over === e.key && "bg-accent-soft",
          e.hidden && "text-muted",
        )}
        style={menu.style}
      >
        {!e.hidden && <GripVertical className="hidden size-4 shrink-0 cursor-grab text-subtle md:block" aria-label={t("navLayout.drag")} />}
        {e.kind === "account" ? (
          <button
            onClick={() => openIconPicker(e.account)}
            title={t("accountIcon.change")}
            className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 ring-accent transition hover:ring-2", e.hidden && "opacity-60")}
          >
            {l.icon}
          </button>
        ) : (
          <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2", e.hidden && "opacity-60")}>{l.icon}</span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[15px] font-semibold">{l.label}</span>
            {tabKeys.has(e.key) && <Badge tone="accent">{t("navLayout.tab")}</Badge>}
          </div>
          {l.hint && <div className="truncate text-[12.5px] text-subtle">{l.hint}</div>}
        </div>
        {!e.hidden && (
          <>
            <button onClick={() => layout.move(e.key, -1)} disabled={i === 0} title={t("navLayout.up")} className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30">
              <ArrowUp className="size-4" />
            </button>
            <button onClick={() => layout.move(e.key, 1)} disabled={i === list.length - 1} title={t("navLayout.down")} className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30">
              <ArrowDown className="size-4" />
            </button>
          </>
        )}
        <button
          onClick={() => layout.setHidden(e.key, !e.hidden)}
          title={e.hidden ? t("navLayout.show") : t("navLayout.hide")}
          className="rounded-lg p-2 text-muted hover:bg-surface-2 hover:text-fg"
        >
          {e.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("settings.navigation")} subtitle={t("navLayout.intro")} />
      <section>
        <div className="mb-2 px-1 text-[12px] font-bold tracking-[0.1em] text-subtle uppercase">{t("navLayout.visible")}</div>
        <Card className="overflow-hidden p-0">{pages.map((e, i) => row(e, i, pages))}</Card>
      </section>
      {boxes.length > 0 && (
        <section>
          <div className="mb-2 px-1 text-[12px] font-bold tracking-[0.1em] text-subtle uppercase">{t("navLayout.boxes")}</div>
          <Card className="overflow-hidden p-0">{boxes.map((e, i) => row(e, i, boxes))}</Card>
          <p className="mt-2 px-1 text-[12.5px] text-subtle">{t("navLayout.boxesHint")}</p>
        </section>
      )}
      <section>
        <div className="mb-2 px-1 text-[12px] font-bold tracking-[0.1em] text-subtle uppercase">{t("navLayout.hidden")}</div>
        {hidden.length ? (
          <Card className="overflow-hidden p-0">{hidden.map((e, i) => row(e, i, hidden))}</Card>
        ) : (
          <p className="px-1 text-[14px] text-subtle">{t("navLayout.hiddenEmpty")}</p>
        )}
      </section>
      {layout.customised && (
        <Button variant="secondary" onClick={() => layout.reset()}>
          <RotateCcw className="size-4" /> {t("navLayout.reset")}
        </Button>
      )}
    </div>
  );
}
