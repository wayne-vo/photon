import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useArea, type Area } from "./mail";

// ---- types (as the server sends them) -----------------------------------------------------

export interface Collection {
  id: number;
  type: "contacts" | "calendar";
  name: string;
  color: string;
  enabled: boolean;
  readOnly: boolean;
  count: number;
  /** VEVENT, VTODO … (empty = not announced: treated as a calendar). */
  components: string[];
}
export interface Source {
  id: number;
  kind: "nextcloud" | "icloud" | "dav";
  label: string;
  username: string;
  accountId: number | null;
  url: string;
  contacts: boolean;
  calendars: boolean;
  /** Used for Nextcloud attachments and storing mails. */
  files: boolean;
  /** A Nextcloud (also one added as generic DAV server): files can be switched on. */
  filesCapable: boolean;
  area: Area;
  state: "" | "ready" | "error";
  error: string;
  syncedAt: number;
  collections: Collection[];
}
export interface IcloudOffer {
  accountId: number;
  email: string;
  label: string;
  area: Area;
  usable: boolean;
  sourceId: number | null;
}

export interface Labeled {
  type: string;
  value: string;
}
export interface Address {
  type: string;
  street: string;
  city: string;
  zip: string;
  region: string;
  country: string;
}
export interface ContactSummary {
  id: number;
  collectionId: number;
  name: string;
  given: string;
  family: string;
  org: string;
  emails: Labeled[];
  phones: Labeled[];
  photo: boolean;
  birthday: string;
  color: string;
}
export interface ContactFields {
  name: string;
  given: string;
  family: string;
  org: string;
  title: string;
  emails: Labeled[];
  phones: Labeled[];
  addresses: Address[];
  urls: Labeled[];
  birthday: string;
  note: string;
}
export interface Contact extends ContactFields {
  id: number;
  collectionId: number;
  photo: boolean;
}

export interface Occurrence {
  id: number;
  key: string;
  collectionId: number;
  color: string;
  summary: string;
  location: string;
  start: number;
  end: number;
  allDay: boolean;
  recurring: boolean;
  rid: string | null;
  /** A contact's birthday (generated, read-only). */
  birthday?: boolean;
  contactId?: number;
}
export interface EventDetail {
  id: number;
  collectionId: number;
  uid: string;
  summary: string;
  location: string;
  description: string;
  start: number;
  end: number;
  allDay: boolean;
  recurring: boolean;
  rrule: string;
  url: string;
  alarm: number | null;
  attendees: { name: string; email: string; status: string }[];
  organizer: string;
}
export interface EventInput {
  summary: string;
  location: string;
  description: string;
  start: number;
  end: number;
  allDay: boolean;
  rrule?: string;
  alarm?: number | null;
}

// ---- queries --------------------------------------------------------------------------------

export function useDavSources() {
  return useQuery({ queryKey: ["dav", "sources"], queryFn: () => api<{ sources: Source[]; icloud: IcloudOffer[] }>("/dav/sources"), staleTime: 30_000 });
}

export const isEventCalendar = (c: Collection) => c.type === "calendar" && (!c.components.length || c.components.includes("VEVENT"));
export const isTaskList = (c: Collection) => c.type === "calendar" && c.components.includes("VTODO");

/** Collections of a kind (calendar, task list, address book), with the writable ones for "save in …" pickers. */
export function useCollections(type: Collection["type"] | "tasks") {
  const s = useDavSources();
  const area = useArea();
  const fits = (c: Collection) => (type === "contacts" ? c.type === "contacts" : type === "tasks" ? isTaskList(c) : isEventCalendar(c));
  const list = (s.data?.sources ?? [])
    .filter((x) => (type === "contacts" ? x.contacts : x.calendars) && (area === "all" || x.area === area))
    .flatMap((x) => x.collections.filter((c) => fits(c) && c.enabled).map((c) => ({ ...c, source: x })));
  return { ...s, list, writable: list.filter((c) => !c.readOnly) };
}

export function useContacts(q: string) {
  const area = useArea();
  return useQuery({
    queryKey: ["dav", "contacts", area, q],
    queryFn: () => api<ContactSummary[]>(`/dav/contacts?area=${area}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
    staleTime: 30_000,
    placeholderData: (p) => p,
  });
}
export function useContact(id: number | null) {
  return useQuery({ queryKey: ["dav", "contact", id], queryFn: () => api<Contact>(`/dav/contacts/${id}`), enabled: !!id });
}
export function useContactByAddress(address: string | null) {
  return useQuery({
    queryKey: ["dav", "by-address", address],
    queryFn: () => api<ContactSummary | null>(`/dav/contacts/by-address?address=${encodeURIComponent(address!)}`),
    enabled: !!address,
    staleTime: 60_000,
  });
}

export function useEvents(from: number, to: number, birthdays = true) {
  const area = useArea();
  return useQuery({
    queryKey: ["dav", "events", area, from, to, birthdays],
    queryFn: () => api<Occurrence[]>(`/dav/events?from=${from}&to=${to}&area=${area}${birthdays ? "&birthdays=1" : ""}`),
    staleTime: 30_000,
    placeholderData: (p) => p,
  });
}
export function useEvent(id: number | null) {
  return useQuery({ queryKey: ["dav", "event", id], queryFn: () => api<EventDetail>(`/dav/events/${id}`), enabled: !!id });
}

export const invalidateDav = (qc: QueryClient) => {
  void qc.invalidateQueries({ queryKey: ["files"] });
  return qc.invalidateQueries({ queryKey: ["dav"] });
};

export const photoUrl = (id: number) => `/api/dav/contacts/${id}/photo`;

export const emptyContact = (): ContactFields => ({
  name: "", given: "", family: "", org: "", title: "", emails: [{ type: "home", value: "" }], phones: [{ type: "mobile", value: "" }],
  addresses: [], urls: [], birthday: "", note: "",
});

// ---- dates ------------------------------------------------------------------------------------

/** All-day events come as UTC midnight of their date: turn that into local midnight of the same date. */
export const allDayToLocal = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
};
export const localToAllDay = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
};
/** Start/end in local time for display (all-day end is exclusive). */
export function localSpan(o: { start: number; end: number; allDay: boolean }) {
  return o.allDay ? { start: allDayToLocal(o.start), end: allDayToLocal(o.end) } : { start: o.start, end: o.end };
}

export const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
export const addDays = (t: number, n: number) => {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
};
/** Monday-based week start. */
export const startOfWeek = (t: number) => {
  const d = new Date(startOfDay(t));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
};
export const startOfMonth = (t: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
};
export const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

// ---- tasks ------------------------------------------------------------------------------------

export interface Todo {
  id: number;
  collectionId: number;
  color: string;
  summary: string;
  due: number | null;
  dueAllDay: boolean;
  done: boolean;
  doneAt: number | null;
  priority: number;
  notes: boolean;
}
export interface TodoDetail {
  id: number;
  collectionId: number;
  uid: string;
  summary: string;
  description: string;
  due: number | null;
  dueAllDay: boolean;
  done: boolean;
  doneAt: number | null;
  priority: number;
  url: string;
}
export interface TodoInput {
  summary?: string;
  description?: string;
  due?: number | null;
  dueAllDay?: boolean;
  priority?: number;
  done?: boolean;
  url?: string;
}
export function useTodos(done = false) {
  return useQuery({ queryKey: ["dav", "todos", done], queryFn: () => api<Todo[]>(`/dav/todos${done ? "?done=1" : ""}`), staleTime: 30_000 });
}
export function useTodo(id: number | null) {
  return useQuery({ queryKey: ["dav", "todo", id], queryFn: () => api<TodoDetail>(`/dav/todos/${id}`), enabled: !!id });
}
/** Due date as local time (all-day ones by their date). */
export const todoDue = (t: { due: number | null; dueAllDay: boolean }) => (t.due === null ? null : t.dueAllDay ? allDayToLocal(t.due) : t.due);
