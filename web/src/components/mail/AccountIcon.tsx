import { useSyncExternalStore, type SVGProps } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AtSign, Baby, Bell, Briefcase, Building2, Car, Cloud, Code, Coffee, Dumbbell, Flame, Gamepad2, Ghost, Globe, GraduationCap, Heart,
  Hourglass, House, Inbox, KeyRound, Landmark, Leaf, Lock, Mail, Music, Newspaper, PawPrint, Plane, Receipt, Rocket, Shield,
  ShoppingBag, Star, User, Users, Wrench, Sparkles,
} from "lucide-react";
import { api } from "@/lib/api";
import { errorMessage, useT } from "@/lib/i18n";
import { accountName, type Account } from "@/lib/mail";
import { toast } from "@/components/Toast";
import { Modal, cn } from "@/components/ui";

/**
 * Mailbox symbols in the app's line style (24 px grid, 2 px stroke, round ends – like the lucide icons around them).
 * The provider marks are simplified outlines so they sit next to "Kalender" and "Aufgaben" without standing out.
 */
type IconProps = SVGProps<SVGSVGElement> & { strokeWidth?: number; size?: number };
type IconC = (p: IconProps) => React.ReactElement;

function line(children: React.ReactNode): IconC {
  return function LineIcon({ strokeWidth = 2, className, ...rest }: IconProps) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden {...rest}>
        {children}
      </svg>
    );
  };
}

const AppleMark = line(
  <>
    <path d="M12 8.1c-1 0-2-.7-3.3-.7C6.4 7.4 4.6 9.3 4.6 12.4c0 3.7 2.4 8.1 4.4 8.1 1 0 1.5-.6 3-.6s2 .6 3 .6c1.4 0 2.7-2 3.5-4-1.6-.8-2.5-2.2-2.5-3.9 0-1.4.7-2.7 1.9-3.4-.8-1.1-2-1.8-3.3-1.8-1.1 0-1.9.7-2.6.7z" />
    <path d="M12.2 7.6c-.1-1.9 1.2-3.6 3-4.1.2 1.9-1.1 3.7-3 4.1z" />
  </>,
);
const GoogleMark = line(<path d="M18.4 7.2A7.5 7.5 0 1 0 19.5 12h-7.2" />);
const MicrosoftMark = line(
  <>
    <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1" />
    <rect x="13" y="3.5" width="7.5" height="7.5" rx="1" />
    <rect x="3.5" y="13" width="7.5" height="7.5" rx="1" />
    <rect x="13" y="13" width="7.5" height="7.5" rx="1" />
  </>,
);
const YahooMark = line(
  <>
    <path d="M3.5 5.5 9 13v5.5M14.5 5.5 9 13" />
    <path d="M19.5 5v8.5" />
    <path d="M19.5 18.5h.01" />
  </>,
);

export const ACCOUNT_ICONS: { key: string; icon: IconC | typeof Mail; brand?: boolean }[] = [
  { key: "apple", icon: AppleMark, brand: true },
  { key: "google", icon: GoogleMark, brand: true },
  { key: "microsoft", icon: MicrosoftMark, brand: true },
  { key: "yahoo", icon: YahooMark, brand: true },
  { key: "mail", icon: Mail },
  { key: "inbox", icon: Inbox },
  { key: "at", icon: AtSign },
  { key: "cloud", icon: Cloud },
  { key: "user", icon: User },
  { key: "users", icon: Users },
  { key: "house", icon: House },
  { key: "heart", icon: Heart },
  { key: "baby", icon: Baby },
  { key: "paw", icon: PawPrint },
  { key: "briefcase", icon: Briefcase },
  { key: "building", icon: Building2 },
  { key: "school", icon: GraduationCap },
  { key: "bank", icon: Landmark },
  { key: "receipt", icon: Receipt },
  { key: "shopping", icon: ShoppingBag },
  { key: "news", icon: Newspaper },
  { key: "bell", icon: Bell },
  { key: "hourglass", icon: Hourglass },
  { key: "flame", icon: Flame },
  { key: "ghost", icon: Ghost },
  { key: "shield", icon: Shield },
  { key: "lock", icon: Lock },
  { key: "key", icon: KeyRound },
  { key: "globe", icon: Globe },
  { key: "plane", icon: Plane },
  { key: "car", icon: Car },
  { key: "code", icon: Code },
  { key: "wrench", icon: Wrench },
  { key: "rocket", icon: Rocket },
  { key: "gamepad", icon: Gamepad2 },
  { key: "music", icon: Music },
  { key: "dumbbell", icon: Dumbbell },
  { key: "coffee", icon: Coffee },
  { key: "leaf", icon: Leaf },
  { key: "star", icon: Star },
  { key: "sparkles", icon: Sparkles },
];

const BY_PROVIDER: Record<string, string> = { icloud: "apple", gmail: "google", outlook: "microsoft", outlookweb: "microsoft", yahoo: "yahoo", disposable: "hourglass" };

/** The symbol a mailbox shows: the user's pick, else one from its provider (iCloud → Apple, …), else an envelope. */
export function accountIconKey(a: Pick<Account, "icon" | "provider" | "email">) {
  if (a.icon && ACCOUNT_ICONS.some((i) => i.key === a.icon)) return a.icon;
  if (BY_PROVIDER[a.provider]) return BY_PROVIDER[a.provider];
  const domain = a.email.split("@")[1]?.toLowerCase() ?? "";
  if (/^(icloud|me|mac)\.com$/.test(domain)) return "apple";
  if (/^(gmail|googlemail)\.com$/.test(domain)) return "google";
  if (/^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domain)) return "microsoft";
  if (/^yahoo\.[a-z.]+$/.test(domain)) return "yahoo";
  return "mail";
}

export function AccountIcon({ account, className, strokeWidth = 2.1 }: { account: Pick<Account, "icon" | "provider" | "email">; className?: string; strokeWidth?: number }) {
  const key = accountIconKey(account);
  const Icon = (ACCOUNT_ICONS.find((i) => i.key === key) ?? ACCOUNT_ICONS[4]).icon;
  return <Icon className={cn("shrink-0", className)} strokeWidth={strokeWidth} />;
}

// ---- Picker ("Symbol ändern …") ------------------------------------------------------

let picking: Account | null = null;
const listeners = new Set<() => void>();
export function openIconPicker(a: Account) {
  picking = a;
  listeners.forEach((l) => l());
}
function close() {
  picking = null;
  listeners.forEach((l) => l());
}

/** Mounted once in the Shell; opened from any mailbox's right-click menu. */
export function IconPickerHost() {
  const a = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => picking,
  );
  const { t } = useT();
  const qc = useQueryClient();
  if (!a) return null;
  const current = a.icon || "";
  const auto = accountIconKey({ ...a, icon: "" });
  const pick = async (icon: string) => {
    close();
    try {
      await api(`/mail/accounts/${a.id}`, { method: "PATCH", body: { icon } });
      void qc.invalidateQueries({ queryKey: ["mail"] });
    } catch (e) {
      toast({ text: errorMessage(t, e), tone: "danger" });
    }
  };
  const cell = (active: boolean) =>
    cn(
      "press flex aspect-square items-center justify-center rounded-2xl border transition",
      active ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:border-line-strong hover:text-fg",
    );
  const AutoIcon = ACCOUNT_ICONS.find((i) => i.key === auto)!.icon;
  return (
    <Modal open onClose={close} title={t("accountIcon.title", { name: accountName(a) })}>
      <button onClick={() => void pick("")} className={cn(cell(!current), "mb-4 aspect-auto h-12 w-full justify-start gap-3 px-4")}>
        <AutoIcon className="size-[20px]" strokeWidth={2.1} />
        <span className="text-[14.5px] font-semibold">{t("accountIcon.auto")}</span>
      </button>
      <div className="mb-2 text-[12px] font-bold tracking-[0.1em] text-subtle uppercase">{t("accountIcon.brands")}</div>
      <div className="mb-4 grid grid-cols-6 gap-2 sm:grid-cols-8">
        {ACCOUNT_ICONS.filter((i) => i.brand).map(({ key, icon: Icon }) => (
          <button key={key} onClick={() => void pick(key)} className={cell(current === key)} title={key}>
            <Icon className="size-[22px]" strokeWidth={2} />
          </button>
        ))}
      </div>
      <div className="mb-2 text-[12px] font-bold tracking-[0.1em] text-subtle uppercase">{t("accountIcon.symbols")}</div>
      <div className="grid max-h-[46vh] grid-cols-6 gap-2 overflow-y-auto sm:grid-cols-8">
        {ACCOUNT_ICONS.filter((i) => !i.brand).map(({ key, icon: Icon }) => (
          <button key={key} onClick={() => void pick(key)} className={cell(current === key)} title={key}>
            <Icon className="size-[22px]" strokeWidth={2} />
          </button>
        ))}
      </div>
    </Modal>
  );
}
