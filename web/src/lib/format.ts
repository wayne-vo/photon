import { dateText, numberText } from "./intl";
import type { Locale } from "./api";

export function formatBytes(bytes: number, locale: Locale) {
  if (!Number.isFinite(bytes) || bytes < 0) return "–";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 100 || i === 0 ? 0 : 1;
  return `${numberText(v, locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${units[i]}`;
}

export function formatNumber(n: number, locale: Locale) {
  return numberText(n, locale);
}

export function formatRelative(ts: number, locale: Locale) {
  const diff = ts - Date.now();
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(diff);
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (abs < hour) return rtf.format(Math.round(diff / min), "minute");
  if (abs < day) return rtf.format(Math.round(diff / hour), "hour");
  return rtf.format(Math.round(diff / day), "day");
}

/** Compact date + time: "Heute, 23:11", "Gestern, 23:11", "14. Dez., 23:11", older years with the year. */
export function formatShortDateTime(ts: number, locale: Locale, now = new Date()) {
  const d = new Date(ts);
  const time = dateText(d, locale, { hour: "2-digit", minute: "2-digit" });
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  let day: string;
  if (days === 0 || days === 1) {
    const rel = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-days, "day");
    day = rel.charAt(0).toLocaleUpperCase(locale) + rel.slice(1);
  } else if (d.getFullYear() === now.getFullYear()) {
    day = dateText(d, locale, { day: "numeric", month: "short" });
  } else {
    day = dateText(d, locale, { day: "numeric", month: "short", year: "numeric" });
  }
  return `${day}, ${time}`;
}

export function greetingKey(date = new Date()) {
  const h = date.getHours();
  if (h < 5) return "today.night" as const;
  if (h < 11) return "today.morning" as const;
  if (h < 18) return "today.day" as const;
  if (h < 23) return "today.evening" as const;
  return "today.night" as const;
}

export function describeUserAgent(ua: string | null) {
  if (!ua) return "Unbekannt";
  const device = /iPad/.test(ua)
    ? "iPad"
    : /iPhone/.test(ua)
      ? "iPhone"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS X/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : /curl/i.test(ua)
            ? "curl"
            : "";
  return [browser, device].filter(Boolean).join(" · ") || ua.slice(0, 40);
}
