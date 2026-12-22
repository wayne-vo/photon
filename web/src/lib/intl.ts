/**
 * Date and number formatting with kept formatters. `toLocaleDateString` builds a new formatter on every call,
 * which takes about 60 times as long as using one – noticeable in long lists, on phones above all.
 */
const dates = new Map<string, Intl.DateTimeFormat>();
const numbers = new Map<string, Intl.NumberFormat>();

/** Same result as `d.toLocaleDateString(locale, options)` / `toLocaleTimeString` with explicit options. */
export function dateText(d: Date, locale: string, options: Intl.DateTimeFormatOptions): string {
  if (Number.isNaN(d.getTime())) return "Invalid Date";
  // A formatter keeps the time zone it was made in: the offset in the key renews it after travelling.
  const key = `${locale}|${d.getTimezoneOffset()}|${JSON.stringify(options)}`;
  let f = dates.get(key);
  if (!f) dates.set(key, (f = new Intl.DateTimeFormat(locale, options)));
  return f.format(d);
}

/** Same result as `n.toLocaleString(locale, options)`. */
export function numberText(n: number, locale: string, options?: Intl.NumberFormatOptions): string {
  const key = `${locale}|${options ? JSON.stringify(options) : ""}`;
  let f = numbers.get(key);
  if (!f) numbers.set(key, (f = new Intl.NumberFormat(locale, options)));
  return f.format(n);
}
