import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDownAZ, BookUser, Cake, Check, ChevronLeft, Copy, Globe, Mail, MapPin, Pencil, Phone, Plus, RefreshCw, Search, StickyNote, Trash2, Users, X } from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT, type MessageKey } from "@/lib/i18n";
import {
  emptyContact, invalidateDav, photoUrl, useCollections, useContact, useContacts, useDavSources,
  type Address, type Contact, type ContactFields, type ContactSummary, type Labeled,
} from "@/lib/dav";
import { initials, senderColor } from "@/lib/mail";
import { openCompose } from "@/lib/compose";
import { contextMenu, copyText, showMenu, type MenuItem } from "@/components/Menu";
import { usePref } from "@/lib/prefs";
import { askConfirm } from "@/components/Prompt";
import { toast } from "@/components/Toast";
import { Button, Field, Input, Spinner, cn } from "@/components/ui";

const TYPE_KEYS: Record<string, MessageKey> = {
  home: "contacts.type.home", work: "contacts.type.work", mobile: "contacts.type.mobile", main: "contacts.type.main", fax: "contacts.type.fax", other: "contacts.type.other",
};
export function typeLabel(t: (k: MessageKey) => string, type: string) {
  return TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type || t("contacts.type.other");
}

export function ContactAvatar({ c, className }: { c: { id: number; name: string; photo: boolean; emails?: Labeled[] }; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (c.photo && !failed)
    return <img src={photoUrl(c.id)} alt="" onError={() => setFailed(true)} className={cn("inline-block size-9 shrink-0 rounded-full bg-surface-2 object-cover", className)} />;
  return (
    <span className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-full text-[13px] font-bold text-white", className)} style={{ background: senderColor(c.emails?.[0]?.value || c.name) }}>
      {initials(c.name)}
    </span>
  );
}

function useWide(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** Right-click entries for a contact (list rows and the detail view share them). */
export function contactMenu(t: ReturnType<typeof useT>["t"], c: ContactSummary | Contact, opts: { edit: () => void; remove: () => void; readOnly: boolean }): MenuItem[] {
  const mail = c.emails[0]?.value;
  const phone = c.phones[0]?.value;
  return [
    ...(mail ? [{ label: t("contacts.writeMail"), icon: <Mail />, onClick: () => openCompose({ to: [{ name: c.name, address: mail }] }) }] : []),
    ...(phone ? [{ label: t("contacts.call"), icon: <Phone />, onClick: () => (window.location.href = `tel:${phone.replace(/[^\d+]/g, "")}`) }] : []),
    ...(mail ? [{ label: t("common.copyAddress"), icon: <Copy />, onClick: () => void copyText(mail, () => toast({ text: t("common.copied") })) }] : []),
    ...(phone ? [{ label: t("contacts.copyPhone"), icon: <Copy />, onClick: () => void copyText(phone, () => toast({ text: t("common.copied") })) }] : []),
    ...(opts.readOnly
      ? []
      : [
          { label: t("common.edit"), icon: <Pencil />, separator: true, onClick: opts.edit },
          { label: t("common.delete"), icon: <Trash2 />, danger: true, onClick: opts.remove },
        ]),
  ];
}

type SortBy = "family" | "given";
type ShowAs = "givenFirst" | "familyFirst";

/** Name as shown in the list, following the user's choice (companies and single names stay as they are). */
export function listName(c: ContactSummary, showAs: ShowAs) {
  if (showAs === "familyFirst" && c.family && c.given) return `${c.family}, ${c.given}`;
  return c.name;
}

/** The text a contact is sorted and grouped by. */
function sortText(c: ContactSummary, by: SortBy) {
  const given = c.given.trim();
  const family = c.family.trim();
  const fallback = (c.name || c.org || c.emails[0]?.value || "").trim();
  if (by === "family") return family ? `${family} ${given}` : given || fallback;
  return given ? `${given} ${family}` : family || fallback;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function NoSources() {
  const { t } = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <span className="inline-flex size-16 items-center justify-center rounded-3xl bg-accent-gradient text-white shadow-float">
        <BookUser className="size-8" />
      </span>
      <div>
        <h2 className="font-display text-[22px] font-extrabold">{t("contacts.emptyTitle")}</h2>
        <p className="mt-1 max-w-sm text-[14.5px] text-muted">{t("contacts.emptyText")}</p>
      </div>
      <Link to="/settings/dav">
        <Button variant="primary" size="lg">
          {t("dav.connect")}
        </Button>
      </Link>
    </div>
  );
}

// ---- list --------------------------------------------------------------------------------------

function ContactList({ activeId, onOpen, onNew, remove }: { activeId: number | null; onOpen: (id: number) => void; onNew: () => void; remove: (c: ContactSummary) => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const h = window.setTimeout(() => setQuery(q.trim()), 200);
    return () => window.clearTimeout(h);
  }, [q]);
  const list = useContacts(query);
  const cols = useCollections("contacts");
  const readOnly = useMemo(() => new Set(cols.list.filter((c) => c.readOnly).map((c) => c.id)), [cols.list]);
  const navigate = useNavigate();
  const [sortBy, setSortBy] = usePref<SortBy>("contacts.sortBy", "family");
  const [showAs, setShowAs] = usePref<ShowAs>("contacts.showAs", "givenFirst");
  const groups = useMemo(() => {
    const items = (list.data ?? []).map((c) => ({ c, key: sortText(c, sortBy) }));
    // Letters first, then everything else ("#"), each alphabetically.
    const isLetter = (k: string) => /^\p{L}/u.test(k);
    items.sort((a, b) => Number(!isLetter(a.key)) - Number(!isLetter(b.key)) || collator.compare(a.key, b.key) || a.c.id - b.c.id);
    const g: { letter: string; items: ContactSummary[] }[] = [];
    for (const { c, key } of items) {
      const first = key[0] ?? "";
      const letter = isLetter(key) ? first.normalize("NFD")[0].toLocaleUpperCase() : "#";
      if (g.at(-1)?.letter !== letter) g.push({ letter, items: [] });
      g.at(-1)!.items.push(c);
    }
    return g;
  }, [list.data, sortBy]);
  const sortMenu = (): MenuItem[] => {
    const mark = (on: boolean) => (on ? <Check /> : <span />);
    return [
      { label: t("contacts.sortBy"), disabled: true },
      { label: t("contacts.sortFamily"), icon: mark(sortBy === "family"), onClick: () => setSortBy("family") },
      { label: t("contacts.sortGiven"), icon: mark(sortBy === "given"), onClick: () => setSortBy("given") },
      { label: t("contacts.showAs"), disabled: true, separator: true },
      { label: t("contacts.showGivenFirst"), icon: mark(showAs === "givenFirst"), onClick: () => setShowAs("givenFirst") },
      { label: t("contacts.showFamilyFirst"), icon: mark(showAs === "familyFirst"), onClick: () => setShowAs("familyFirst") },
    ];
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pt-3 pb-2 md:px-4">
        <div className="flex items-center gap-1">
          <h1 {...contextMenu(sortMenu)} className="min-w-0 flex-1 truncate font-display text-[24px] leading-tight font-extrabold tracking-tight md:text-[26px]">{t("nav.contacts")}</h1>
          <button
            onClick={async () => {
              toast({ text: t("dav.syncing"), ms: 1500 });
              await api("/dav/sync", { body: {} }).catch(() => undefined);
              void invalidateDav(qc);
            }}
            className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg"
            title={t("common.refresh")}
          >
            <RefreshCw className={cn("size-[19px]", list.isFetching && "animate-spin")} />
          </button>
          <button
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              showMenu(r.left, r.bottom + 4, sortMenu());
            }}
            className="rounded-xl p-2 text-muted hover:bg-surface-2 hover:text-fg"
            title={t("contacts.sort")}
            aria-label={t("contacts.sort")}
          >
            <ArrowDownAZ className="size-[19px]" />
          </button>
          <button onClick={onNew} disabled={!cols.writable.length} className="rounded-xl p-2 text-accent hover:bg-accent-soft disabled:opacity-40" title={t("contacts.new")}>
            <Plus className="size-[21px]" />
          </button>
        </div>
        <label className="mt-2 flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 focus-within:border-accent focus-within:ring-4 focus-within:ring-accent-soft">
          <Search className="size-4 shrink-0 text-subtle" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("contacts.search")} type="search" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-subtle" />
          {q && (
            <button onClick={() => setQ("")} className="text-subtle hover:text-fg">
              <X className="size-4" />
            </button>
          )}
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line bg-surface pb-28 md:pb-4">
        {list.isLoading ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !list.data?.length ? (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-muted">
            <Users className="size-10 opacity-40" />
            <p className="text-[14.5px]">{query ? t("mail.noHits") : t("contacts.none")}</p>
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.letter}>
              <div className="sticky top-0 z-10 border-b border-line bg-surface-2/95 px-4 py-1 text-[12px] font-bold text-subtle backdrop-blur">{g.letter}</div>
              {g.items.map((c) => (
                <button
                  key={c.id}
                  onClick={() => onOpen(c.id)}
                  {...contextMenu(() => contactMenu(t, c, { edit: () => navigate(`/contacts/${c.id}?edit=1`), remove: () => remove(c), readOnly: readOnly.has(c.collectionId) }))}
                  className={cn("flex w-full items-center gap-3 border-b border-line px-4 py-2.5 text-left", activeId === c.id ? "bg-accent-soft" : "hover:bg-surface-2")}
                >
                  <ContactAvatar c={c} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold">{listName(c, showAs) || c.org || c.emails[0]?.value || t("contacts.noName")}</div>
                    <div className="truncate text-[13px] text-muted">{c.org || c.emails[0]?.value || c.phones[0]?.value || "\u00a0"}</div>
                  </div>
                  {cols.list.length > 1 && <span className="size-2 shrink-0 rounded-full" style={{ background: c.color }} />}
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// ---- detail --------------------------------------------------------------------------------------

function mapsUrl(a: Address) {
  return `https://maps.apple.com/?q=${encodeURIComponent([a.street.replace(/\n/g, " "), a.zip, a.city, a.country].filter(Boolean).join(", "))}`;
}

function formatBirthday(b: string, locale: string) {
  if (!b) return "";
  if (b.startsWith("--")) {
    const [, m, d] = /^--(\d{2})-(\d{2})/.exec(b) ?? [];
    return new Date(2000, Number(m) - 1, Number(d)).toLocaleDateString(locale, { day: "numeric", month: "long" });
  }
  return new Date(`${b}T12:00:00`).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
}

function Detail({ id, onBack, onEdit, onDeleted, readOnly }: { id: number; onBack?: () => void; onEdit: () => void; onDeleted: () => void; readOnly: boolean }) {
  const { t, locale } = useT();
  const c = useContact(id);
  if (c.isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (!c.data) return <div className="p-8 text-center text-muted">{c.isError ? errorMessage(t, c.error) : t("mail.notFound")}</div>;
  const d = c.data;
  const row = (icon: React.ReactNode, label: string, value: React.ReactNode, menu?: () => MenuItem[]) => (
    <div className="flex gap-3 border-b border-line py-3 last:border-0" {...(menu ? contextMenu(menu) : {})}>
      <span className="mt-0.5 text-subtle [&>svg]:size-[18px]">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-semibold text-subtle">{label}</div>
        <div className="text-[15px] break-words">{value}</div>
      </div>
    </div>
  );
  const remove = async () => {
    if (!(await askConfirm({ title: t("contacts.delete"), text: t("contacts.deleteText", { name: d.name }), confirm: t("common.delete"), danger: true }))) return;
    try {
      await api(`/dav/contacts/${d.id}`, { method: "DELETE" });
      onDeleted();
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1.5 md:px-3">
        {onBack && (
          <button onClick={onBack} className="-ml-1 flex items-center rounded-xl py-2 pr-2 text-[15px] font-semibold text-accent">
            <ChevronLeft className="size-5" />
            {t("nav.contacts")}
          </button>
        )}
        <div className="flex-1" />
        {!readOnly && (
          <>
            <button onClick={onEdit} className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-[14px] font-semibold text-accent hover:bg-accent-soft">
              <Pencil className="size-4" /> {t("common.edit")}
            </button>
            <button onClick={() => void remove()} title={t("common.delete")} className="rounded-xl p-2 text-muted hover:bg-danger-soft hover:text-danger">
              <Trash2 className="size-[18px]" />
            </button>
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 md:px-8" {...contextMenu(() => contactMenu(t, d, { edit: onEdit, remove: () => void remove(), readOnly }))}>
        <div className="mx-auto max-w-xl">
          <div className="flex flex-col items-center text-center">
            <ContactAvatar c={d} className="size-24 text-[32px]" />
            <h2 className="mt-3 font-display text-[26px] leading-tight font-extrabold">{d.name || t("contacts.noName")}</h2>
            {(d.title || d.org) && <p className="mt-0.5 text-[14.5px] text-muted">{[d.title, d.org].filter(Boolean).join(" · ")}</p>}
            <div className="mt-4 flex gap-2">
              {d.emails[0] && (
                <Button size="sm" icon={<Mail className="size-4" />} onClick={() => openCompose({ to: [{ name: d.name, address: d.emails[0].value }] })}>
                  {t("contacts.mail")}
                </Button>
              )}
              {d.phones[0] && (
                <a href={`tel:${d.phones[0].value.replace(/[^\d+]/g, "")}`}>
                  <Button size="sm" icon={<Phone className="size-4" />}>{t("contacts.call")}</Button>
                </a>
              )}
            </div>
          </div>
          <div className="mt-6 rounded-3xl border border-line bg-surface px-4 shadow-card">
            {d.emails.map((e) =>
              row(<Mail />, typeLabel(t, e.type), (
                <button className="text-left text-accent" onClick={() => openCompose({ to: [{ name: d.name, address: e.value }] })}>{e.value}</button>
              ), () => [
                { label: t("contacts.writeMail"), icon: <Mail />, onClick: () => openCompose({ to: [{ name: d.name, address: e.value }] }) },
                { label: t("common.copyAddress"), icon: <Copy />, onClick: () => void copyText(e.value, () => toast({ text: t("common.copied") })) },
              ]),
            ).map((x, i) => <div key={`e${i}`}>{x}</div>)}
            {d.phones.map((p, i) => (
              <div key={`p${i}`}>
                {row(<Phone />, typeLabel(t, p.type), <a className="text-accent" href={`tel:${p.value.replace(/[^\d+]/g, "")}`}>{p.value}</a>, () => [
                  { label: t("contacts.call"), icon: <Phone />, onClick: () => (window.location.href = `tel:${p.value.replace(/[^\d+]/g, "")}`) },
                  { label: t("contacts.copyPhone"), icon: <Copy />, onClick: () => void copyText(p.value, () => toast({ text: t("common.copied") })) },
                ])}
              </div>
            ))}
            {d.addresses.map((a, i) => (
              <div key={`a${i}`}>
                {row(<MapPin />, typeLabel(t, a.type), (
                  <a className="whitespace-pre-line text-accent" href={mapsUrl(a)} target="_blank" rel="noopener">
                    {[a.street, [a.zip, a.city].filter(Boolean).join(" "), a.region, a.country].filter(Boolean).join("\n")}
                  </a>
                ))}
              </div>
            ))}
            {d.urls.map((u, i) => (
              <div key={`u${i}`}>
                {row(<Globe />, typeLabel(t, u.type) || "Web", <a className="text-accent" href={/^https?:/.test(u.value) ? u.value : `https://${u.value}`} target="_blank" rel="noopener">{u.value}</a>)}
              </div>
            ))}
            {d.birthday && row(<Cake />, t("contacts.birthday"), formatBirthday(d.birthday, locale))}
            {d.note && row(<StickyNote />, t("contacts.note"), <span className="whitespace-pre-line">{d.note}</span>)}
            {!d.emails.length && !d.phones.length && !d.addresses.length && !d.birthday && !d.note && <p className="py-4 text-center text-[14px] text-subtle">{t("contacts.noDetails")}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- editor --------------------------------------------------------------------------------------

const EMAIL_TYPES = ["home", "work", "other"];
const PHONE_TYPES = ["mobile", "home", "work", "main", "fax", "other"];

function LabeledList({ items, types, placeholder, inputType, onChange, addLabel }: {
  items: Labeled[]; types: string[]; placeholder: string; inputType: string; onChange: (v: Labeled[]) => void; addLabel: string;
}) {
  const { t } = useT();
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="flex gap-2">
          <select
            value={types.includes(it.type) ? it.type : it.type ? "__custom" : types[0]}
            onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, type: e.target.value === "__custom" ? x.type : e.target.value } : x)))}
            className="h-11 w-[118px] shrink-0 rounded-xl border border-line bg-surface-2 px-2 text-[14px]"
          >
            {types.map((ty) => (
              <option key={ty} value={ty}>{typeLabel(t, ty)}</option>
            ))}
            {it.type && !types.includes(it.type) && <option value="__custom">{it.type}</option>}
          </select>
          <Input type={inputType} value={it.value} placeholder={placeholder} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          <button type="button" onClick={() => onChange(items.filter((_, j) => j !== i))} className="shrink-0 rounded-xl px-2 text-subtle hover:text-danger" title={t("common.remove")}>
            <X className="size-4" />
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...items, { type: types[0], value: "" }])} className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-accent">
        <Plus className="size-4" /> {addLabel}
      </button>
    </div>
  );
}

function Editor({ initial, seed, onCancel, onSaved }: { initial?: Contact; seed?: Partial<ContactFields>; onCancel: () => void; onSaved: (id: number) => void }) {
  const { t } = useT();
  const cols = useCollections("contacts");
  const [f, setF] = useState<ContactFields>(() => (initial ? { ...initial } : { ...emptyContact(), ...seed }));
  const [col, setCol] = useState<number>(initial?.collectionId ?? cols.writable[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!col && cols.writable[0]) setCol(cols.writable[0].id);
  }, [col, cols.writable]);
  const set = (p: Partial<ContactFields>) => setF((o) => ({ ...o, ...p }));
  const save = async () => {
    setBusy(true);
    const fields = { ...f, name: "", emails: f.emails.filter((x) => x.value.trim()), phones: f.phones.filter((x) => x.value.trim()) };
    try {
      const r = initial
        ? await api<{ id: number }>(`/dav/contacts/${initial.id}`, { method: "PUT", body: { fields, collectionId: col !== initial.collectionId ? col : undefined } })
        : await api<{ id: number }>("/dav/contacts", { body: { collectionId: col, fields } });
      toast({ text: t("common.saved") });
      onSaved(r.id);
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  const addr = (i: number, p: Partial<Address>) => set({ addresses: f.addresses.map((a, j) => (j === i ? { ...a, ...p } : a)) });
  return (
    <form
      className="flex h-full min-h-0 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <div className="min-w-0 flex-1 truncate text-center text-[15px] font-bold">{initial ? t("contacts.edit") : t("contacts.new")}</div>
        <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!col || !(f.given || f.family || f.org || f.emails.some((x) => x.value))}>
          {t("common.save")}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-8">
        <div className="mx-auto max-w-xl space-y-4 pb-24">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("contacts.given")}>{(id) => <Input id={id} value={f.given} onChange={(e) => set({ given: e.target.value })} autoFocus autoComplete="off" />}</Field>
            <Field label={t("contacts.family")}>{(id) => <Input id={id} value={f.family} onChange={(e) => set({ family: e.target.value })} autoComplete="off" />}</Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("contacts.org")}>{(id) => <Input id={id} value={f.org} onChange={(e) => set({ org: e.target.value })} />}</Field>
            <Field label={t("contacts.jobTitle")}>{(id) => <Input id={id} value={f.title} onChange={(e) => set({ title: e.target.value })} />}</Field>
          </div>
          <Field label={t("contacts.emails")}>{() => <LabeledList items={f.emails} types={EMAIL_TYPES} inputType="email" placeholder="name@example.com" onChange={(emails) => set({ emails })} addLabel={t("contacts.addEmail")} />}</Field>
          <Field label={t("contacts.phones")}>{() => <LabeledList items={f.phones} types={PHONE_TYPES} inputType="tel" placeholder="+49 …" onChange={(phones) => set({ phones })} addLabel={t("contacts.addPhone")} />}</Field>
          <Field label={t("contacts.addresses")}>
            {() => (
              <div className="space-y-3">
                {f.addresses.map((a, i) => (
                  <div key={i} className="space-y-2 rounded-2xl border border-line p-3">
                    <div className="flex gap-2">
                      <select value={["home", "work", "other"].includes(a.type) ? a.type : "other"} onChange={(e) => addr(i, { type: e.target.value })} className="h-10 rounded-xl border border-line bg-surface-2 px-2 text-[14px]">
                        {["home", "work", "other"].map((ty) => <option key={ty} value={ty}>{typeLabel(t, ty)}</option>)}
                      </select>
                      <div className="flex-1" />
                      <button type="button" onClick={() => set({ addresses: f.addresses.filter((_, j) => j !== i) })} className="px-2 text-subtle hover:text-danger"><X className="size-4" /></button>
                    </div>
                    <textarea value={a.street} onChange={(e) => addr(i, { street: e.target.value })} rows={2} placeholder={t("contacts.street")} className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-[15px] outline-none focus:border-accent" />
                    <div className="grid grid-cols-[110px_1fr] gap-2">
                      <Input value={a.zip} onChange={(e) => addr(i, { zip: e.target.value })} placeholder={t("contacts.zip")} />
                      <Input value={a.city} onChange={(e) => addr(i, { city: e.target.value })} placeholder={t("contacts.city")} />
                    </div>
                    <Input value={a.country} onChange={(e) => addr(i, { country: e.target.value })} placeholder={t("contacts.country")} />
                  </div>
                ))}
                <button type="button" onClick={() => set({ addresses: [...f.addresses, { type: "home", street: "", city: "", zip: "", region: "", country: "" }] })} className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-accent">
                  <Plus className="size-4" /> {t("contacts.addAddress")}
                </button>
              </div>
            )}
          </Field>
          <Field label={t("contacts.birthday")} optional={t("common.optional")}>
            {(id) => <Input id={id} type="date" value={f.birthday.startsWith("--") ? `2000${f.birthday.slice(1)}` : f.birthday} onChange={(e) => set({ birthday: e.target.value })} />}
          </Field>
          <Field label={t("contacts.note")} optional={t("common.optional")}>
            {(id) => <textarea id={id} value={f.note} onChange={(e) => set({ note: e.target.value })} rows={4} className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2 text-[15px] outline-none focus:border-accent" />}
          </Field>
          {cols.writable.length > 1 && (
            <Field label={t("contacts.book")}>
              {(id) => (
                <select id={id} value={col} onChange={(e) => setCol(Number(e.target.value))} className="h-11 w-full rounded-xl border border-line bg-surface-2 px-3 text-[15px]">
                  {cols.writable.map((c) => (
                    <option key={c.id} value={c.id}>{c.source.label} – {c.name}</option>
                  ))}
                </select>
              )}
            </Field>
          )}
        </div>
      </div>
    </form>
  );
}

// ---- page ------------------------------------------------------------------------------------------

/** "/contacts", "/contacts/new", "/contacts/:id", "?edit=1" opens the editor. Prefill for new ones via history state. */
export function ContactsPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const params = useParams();
  const wide = useWide("(min-width: 740px)");
  const sources = useDavSources();
  const cols = useCollections("contacts");
  const isNew = params.id === "new";
  const id = !isNew && params.id ? Number(params.id) : null;
  const loc = useLocation();
  const edit = new URLSearchParams(loc.search).get("edit") === "1";
  const current = useContact(edit ? id : null);
  const prefill = (loc.state as { prefill?: Partial<ContactFields> } | null)?.prefill;
  const readOnly = (cid?: number) => !!cid && cols.list.some((c) => c.id === cid && c.readOnly);
  const detailContact = useContact(id);

  const remove = async (c: ContactSummary) => {
    if (!(await askConfirm({ title: t("contacts.delete"), text: t("contacts.deleteText", { name: c.name }), confirm: t("common.delete"), danger: true }))) return;
    try {
      await api(`/dav/contacts/${c.id}`, { method: "DELETE" });
      void invalidateDav(qc);
      if (id === c.id) navigate("/contacts");
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };

  const hasContacts = (sources.data?.sources ?? []).some((s) => s.contacts);
  if (sources.data && !hasContacts) return <div className="mail-root"><NoSources /></div>;

  const saved = (nid: number) => {
    void invalidateDav(qc);
    navigate(`/contacts/${nid}`, { replace: true });
  };
  const newEditor = isNew ? <Editor key="new" seed={prefill} onCancel={() => navigate(-1)} onSaved={saved} /> : null;

  const detail = id ? (
    edit ? (
      current.data ? (
        <Editor key={`e${id}`} initial={current.data} onCancel={() => navigate(`/contacts/${id}`, { replace: true })} onSaved={saved} />
      ) : (
        <div className="flex h-full items-center justify-center"><Spinner /></div>
      )
    ) : (
      <Detail
        id={id}
        readOnly={readOnly(detailContact.data?.collectionId)}
        onBack={wide ? undefined : () => navigate("/contacts")}
        onEdit={() => navigate(`/contacts/${id}?edit=1`)}
        onDeleted={() => {
          void invalidateDav(qc);
          navigate("/contacts", { replace: true });
        }}
      />
    )
  ) : null;

  if (!wide) {
    return <div className="mail-root">{isNew ? newEditor : detail ?? <ContactList activeId={null} onOpen={(i) => navigate(`/contacts/${i}`)} onNew={() => navigate("/contacts/new")} remove={(c) => void remove(c)} />}</div>;
  }
  return (
    <div className="mail-root flex">
      <section className="w-[340px] shrink-0 border-r border-line lg:w-[380px]">
        <ContactList activeId={id} onOpen={(i) => navigate(`/contacts/${i}`)} onNew={() => navigate("/contacts/new")} remove={(c) => void remove(c)} />
      </section>
      <section className="min-w-0 flex-1">
        {isNew ? newEditor : detail ?? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-subtle">
            <BookUser className="size-12 opacity-30" />
            <p className="text-[14px]">{t("contacts.pick")}</p>
          </div>
        )}
      </section>
    </div>
  );
}
