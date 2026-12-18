// Calendar objects (iCalendar): reading events into plain fields, expanding repeats, writing changes back.
// Times are kept as UTC milliseconds; all-day events as UTC midnight of their date (the client shows them by date).
import ICAL from "ical.js";

/** Timezone for times without one ("floating"); TZIDs that aren't IANA names fall back to it too. */
export const FALLBACK_TZ = process.env.PHOTON_TZ || process.env.TZ || "Europe/Berlin";

const WINDOWS_TZ: Record<string, string> = {
  "W. Europe Standard Time": "Europe/Berlin", "Central Europe Standard Time": "Europe/Budapest", "Romance Standard Time": "Europe/Paris",
  "Central European Standard Time": "Europe/Warsaw", "GMT Standard Time": "Europe/London", "UTC": "UTC", "Eastern Standard Time": "America/New_York",
  "Pacific Standard Time": "America/Los_Angeles", "Central Standard Time": "America/Chicago", "Mountain Standard Time": "America/Denver",
  "E. Europe Standard Time": "Europe/Bucharest", "FLE Standard Time": "Europe/Kiev", "Russian Standard Time": "Europe/Moscow",
  "Tokyo Standard Time": "Asia/Tokyo", "China Standard Time": "Asia/Shanghai", "India Standard Time": "Asia/Kolkata",
  "AUS Eastern Standard Time": "Australia/Sydney", "Turkey Standard Time": "Europe/Istanbul",
};

const validTz = new Map<string, boolean>();
function isTz(tz: string) {
  let v = validTz.get(tz);
  if (v === undefined) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      v = true;
    } catch {
      v = false;
    }
    validTz.set(tz, v);
  }
  return v;
}
export function normalizeTz(tzid: string | null | undefined) {
  if (!tzid) return FALLBACK_TZ;
  const t = tzid.trim().replace(/^"|"$/g, "");
  if (isTz(t)) return t;
  if (WINDOWS_TZ[t]) return WINDOWS_TZ[t];
  const m = /([A-Za-z]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(t); // "/mozilla.org/20050126_1/Europe/Berlin"
  if (m && isTz(m[1])) return m[1];
  return FALLBACK_TZ;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function offsetAt(ms: number, tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(ms / 1000) * 1000;
}
/** Wall-clock time in a timezone → UTC ms. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - offsetAt(guess, tz);
  t = guess - offsetAt(t, tz);
  return t;
}
/** UTC ms → wall-clock parts in a timezone. */
export function utcToZoned(ms: number, tz: string) {
  const d = new Date(ms + offsetAt(ms, tz));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}

function timeToMs(t: ICAL.Time, tzid: string | null) {
  if (t.isDate) return Date.UTC(t.year, t.month - 1, t.day);
  if (t.zone === ICAL.Timezone.utcTimezone || t.zone?.tzid === "UTC") return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  return zonedToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, normalizeTz(tzid));
}

export interface EventFields {
  uid: string;
  summary: string;
  location: string;
  description: string;
  start: number;
  end: number;
  allDay: boolean;
  recurring: boolean;
  recEnd: number;
  rrule: string;
  url: string;
  attendees: { name: string; email: string; status: string }[];
  organizer: string;
}

const FAR = 8_640_000_000_000_000;

function tzidOf(comp: ICAL.Component, name: string) {
  const p = comp.getFirstProperty(name);
  return (p?.getParameter("tzid") as string | undefined) ?? null;
}

function parseComp(text: string) {
  return new ICAL.Component(ICAL.parse(text));
}

function readEvent(ev: ICAL.Component): Omit<EventFields, "recurring" | "recEnd"> {
  const dtstart = ev.getFirstPropertyValue("dtstart") as ICAL.Time | null;
  const dtend = ev.getFirstPropertyValue("dtend") as ICAL.Time | null;
  const dur = ev.getFirstPropertyValue("duration") as ICAL.Duration | null;
  const allDay = !!dtstart?.isDate;
  const start = dtstart ? timeToMs(dtstart, tzidOf(ev, "dtstart")) : 0;
  let end = dtend ? timeToMs(dtend, tzidOf(ev, "dtend") ?? tzidOf(ev, "dtstart")) : dur ? start + dur.toSeconds() * 1000 : start + (allDay ? 864e5 : 0);
  if (end < start) end = start;
  const rrule = ev.getFirstProperty("rrule");
  return {
    uid: String(ev.getFirstPropertyValue("uid") ?? ""),
    summary: String(ev.getFirstPropertyValue("summary") ?? ""),
    location: String(ev.getFirstPropertyValue("location") ?? ""),
    description: String(ev.getFirstPropertyValue("description") ?? ""),
    url: String(ev.getFirstPropertyValue("url") ?? ""),
    start,
    end,
    allDay,
    rrule: rrule ? String(rrule.getFirstValue()?.toString() ?? "") : "",
    attendees: ev.getAllProperties("attendee").map((a) => ({
      name: String(a.getParameter("cn") ?? ""),
      email: String(a.getFirstValue() ?? "").replace(/^mailto:/i, ""),
      status: String(a.getParameter("partstat") ?? "").toLowerCase(),
    })),
    organizer: String(ev.getFirstPropertyValue("organizer") ?? "").replace(/^mailto:/i, ""),
  };
}

/** The main event of a calendar object (the one without RECURRENCE-ID), plus facts for the range index. */
export function parseEventObject(text: string): EventFields | null {
  let cal: ICAL.Component;
  try {
    cal = parseComp(text);
  } catch {
    return null;
  }
  const events = cal.getAllSubcomponents("vevent");
  const master = events.find((e) => !e.hasProperty("recurrence-id")) ?? events[0];
  if (!master) return null;
  const f = readEvent(master);
  const recurring = master.hasProperty("rrule") || master.hasProperty("rdate");
  let recEnd = f.end;
  if (recurring) {
    recEnd = FAR;
    const rr = master.getFirstPropertyValue("rrule") as ICAL.Recur | null;
    if (rr?.until) recEnd = timeToMs(rr.until, tzidOf(master, "dtstart")) + (f.end - f.start) + 864e5;
    else if (rr?.count) {
      // Walk to the last one once (counts are small in practice).
      try {
        const it = new ICAL.Event(master).iterator();
        let last: ICAL.Time | null = null;
        for (let i = 0, n: ICAL.Time | null; i < 5000 && (n = it.next()); i++) last = n;
        if (last) recEnd = timeToMs(last, tzidOf(master, "dtstart")) + (f.end - f.start) + 864e5;
      } catch {
        /* keep FAR */
      }
    }
    if (master.hasProperty("rdate")) recEnd = FAR;
  }
  return { ...f, recurring, recEnd };
}

export interface Occurrence {
  start: number;
  end: number;
  allDay: boolean;
  summary: string;
  location: string;
  /** Original start of this repeat (RECURRENCE-ID), in the event's own form – for "delete only this one". */
  rid: string | null;
}

/** Every repeat of a recurring object between from and to (at most `limit`). */
export function expand(text: string, from: number, to: number, limit = 500): Occurrence[] {
  let cal: ICAL.Component;
  try {
    cal = parseComp(text);
  } catch {
    return [];
  }
  const events = cal.getAllSubcomponents("vevent");
  const masterComp = events.find((e) => !e.hasProperty("recurrence-id"));
  if (!masterComp) return [];
  const ev = new ICAL.Event(masterComp);
  for (const ex of events) if (ex !== masterComp) ev.relateException(ex);
  const tz = tzidOf(masterComp, "dtstart");
  const out: Occurrence[] = [];
  const it = ev.iterator();
  for (let i = 0, t: ICAL.Time | null; i < 20000 && (t = it.next()); i++) {
    const startMs = timeToMs(t, tz);
    if (startMs >= to) break;
    const d = ev.getOccurrenceDetails(t);
    const item = d.item;
    const s = timeToMs(d.startDate, tzidOf(item.component, "dtstart") ?? tz);
    const e = timeToMs(d.endDate, tzidOf(item.component, "dtend") ?? tzidOf(item.component, "dtstart") ?? tz);
    if (e <= from && s < from) continue;
    out.push({ start: s, end: Math.max(e, s), allDay: d.startDate.isDate, summary: item.summary ?? "", location: item.location ?? "", rid: t.toString() });
    if (out.length >= limit) break;
  }
  return out;
}

// ---- writing ---------------------------------------------------------------------------

export interface EventInput {
  summary: string;
  location: string;
  description: string;
  start: number;
  end: number;
  allDay: boolean;
  /** "", or an RRULE like "FREQ=WEEKLY". Undefined keeps the current one. */
  rrule?: string;
  /** Minutes before start for a reminder; null = none; undefined keeps the current alarms. */
  alarm?: number | null;
}

function dateOnly(ms: number) {
  const d = new Date(ms);
  return ICAL.Time.fromData({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), isDate: true });
}
function utcTime(ms: number) {
  return ICAL.Time.fromJSDate(new Date(ms), true);
}

function setTime(ev: ICAL.Component, name: "dtstart" | "dtend", ms: number, allDay: boolean) {
  ev.removeAllProperties(name);
  const p = new ICAL.Property(name, ev);
  p.setValue(allDay ? dateOnly(ms) : utcTime(ms));
  ev.addProperty(p);
}

function setText(ev: ICAL.Component, name: string, v: string) {
  ev.removeAllProperties(name);
  if (v) ev.addPropertyWithValue(name, v);
}

function setAlarm(ev: ICAL.Component, minutes: number | null) {
  for (const a of ev.getAllSubcomponents("valarm")) ev.removeSubcomponent(a);
  if (minutes === null) return;
  const a = new ICAL.Component("valarm");
  a.addPropertyWithValue("action", "DISPLAY");
  a.addPropertyWithValue("description", "Reminder");
  const trig = new ICAL.Property("trigger", a);
  trig.setValue(ICAL.Duration.fromSeconds(-minutes * 60));
  a.addProperty(trig);
  ev.addSubcomponent(a);
}

function stamp(ev: ICAL.Component) {
  const n = utcTime(Date.now());
  ev.updatePropertyWithValue("dtstamp", n);
  ev.updatePropertyWithValue("last-modified", n);
  const seq = Number(ev.getFirstPropertyValue("sequence") ?? 0);
  ev.updatePropertyWithValue("sequence", seq + 1);
}

export function newEventObject(uid: string, i: EventInput) {
  const cal = new ICAL.Component(["vcalendar", [], []]);
  cal.updatePropertyWithValue("prodid", "-//Photon//Calendar//EN");
  cal.updatePropertyWithValue("version", "2.0");
  cal.updatePropertyWithValue("calscale", "GREGORIAN");
  const ev = new ICAL.Component("vevent");
  ev.updatePropertyWithValue("uid", uid);
  ev.updatePropertyWithValue("created", utcTime(Date.now()));
  applyInput(ev, i);
  cal.addSubcomponent(ev);
  return cal.toString() + "\r\n";
}

function applyInput(ev: ICAL.Component, i: EventInput) {
  setText(ev, "summary", i.summary);
  setText(ev, "location", i.location);
  setText(ev, "description", i.description);
  ev.removeAllProperties("duration");
  setTime(ev, "dtstart", i.start, i.allDay);
  setTime(ev, "dtend", i.allDay ? Math.max(i.end, i.start + 864e5) : Math.max(i.end, i.start), i.allDay);
  if (i.rrule !== undefined) {
    ev.removeAllProperties("rrule");
    if (i.rrule) ev.addPropertyWithValue("rrule", ICAL.Recur.fromString(i.rrule));
  }
  if (i.alarm !== undefined) setAlarm(ev, i.alarm);
  stamp(ev);
}

/**
 * Changes the main event of an object (for repeats: the whole series, moved by the same amount as the edited one).
 * Everything else in the object (attendees, other apps' fields, exceptions) stays.
 */
export function updateEventObject(text: string, i: EventInput, occurrenceStart?: number) {
  const cal = parseComp(text);
  const ev = cal.getAllSubcomponents("vevent").find((e) => !e.hasProperty("recurrence-id")) ?? cal.getFirstSubcomponent("vevent");
  if (!ev) throw new Error("no_event");
  const cur = readEvent(ev);
  let input = i;
  if (occurrenceStart !== undefined && (ev.hasProperty("rrule") || ev.hasProperty("rdate"))) {
    // Edited one repeat: shift the series start by the same amount, keep the new length.
    const delta = i.start - occurrenceStart;
    input = { ...i, start: cur.start + delta, end: cur.start + delta + (i.end - i.start) };
  }
  applyInput(ev, input);
  return cal.toString() + "\r\n";
}

/** Leaves out one repeat (EXDATE in the same form as DTSTART). */
export function excludeOccurrence(text: string, rid: string) {
  const cal = parseComp(text);
  const ev = cal.getAllSubcomponents("vevent").find((e) => !e.hasProperty("recurrence-id"));
  if (!ev) throw new Error("no_event");
  const tzid = tzidOf(ev, "dtstart");
  const t = ICAL.Time.fromString(rid, null);
  const p = new ICAL.Property("exdate", ev);
  if (tzid && !t.isDate) p.setParameter("tzid", tzid);
  p.setValue(t);
  ev.addProperty(p);
  // A changed copy of that repeat goes too.
  for (const ex of cal.getAllSubcomponents("vevent")) {
    const r = ex.getFirstPropertyValue("recurrence-id") as ICAL.Time | null;
    if (r && r.toString() === rid) cal.removeSubcomponent(ex);
  }
  stamp(ev);
  return cal.toString() + "\r\n";
}

/** Reminder minutes of the main event (first alarm), or null. */
export function alarmMinutes(text: string): number | null {
  try {
    const cal = parseComp(text);
    const ev = cal.getAllSubcomponents("vevent").find((e) => !e.hasProperty("recurrence-id"));
    const a = ev?.getFirstSubcomponent("valarm");
    const trig = a?.getFirstPropertyValue("trigger");
    if (trig && trig instanceof ICAL.Duration) return Math.max(0, Math.round(-trig.toSeconds() / 60));
  } catch {
    /* none */
  }
  return null;
}
