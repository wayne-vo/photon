// Small vCard (3.0 / 4.0) reader and writer. Writing keeps every line Photon doesn't manage (photos, groups,
// custom fields of other apps), so editing a contact here never loses data that iCloud or Nextcloud stored.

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
  birthday: string; // YYYY-MM-DD or --MM-DD
  note: string;
}

interface Line {
  group: string;
  name: string;
  params: Record<string, string[]>;
  value: string;
  raw: string;
}

function unfold(text: string) {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter((l) => l.trim());
}

function parseLine(raw: string): Line | null {
  // name;param=a,b;param2="x":value – colons inside quoted params are allowed.
  let i = 0;
  let quoted = false;
  for (; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) break;
  }
  if (i >= raw.length) return null;
  const head = raw.slice(0, i);
  const value = raw.slice(i + 1);
  const parts = head.match(/(?:[^;"]|"[^"]*")+/g) ?? [];
  let name = (parts.shift() ?? "").trim();
  let group = "";
  const dot = name.indexOf(".");
  if (dot > 0) {
    group = name.slice(0, dot);
    name = name.slice(dot + 1);
  }
  const params: Record<string, string[]> = {};
  for (const p of parts) {
    const eq = p.indexOf("=");
    const k = (eq < 0 ? "TYPE" : p.slice(0, eq)).toUpperCase();
    const v = eq < 0 ? p : p.slice(eq + 1);
    for (const x of v.split(",")) (params[k] ??= []).push(x.replace(/^"|"$/g, ""));
  }
  return { group, name: name.toUpperCase(), params, value, raw };
}

export const unescapeValue = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const escapeValue = (v: string) => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");
/** Splits a structured value (N, ADR) at unescaped semicolons. */
function splitStructured(v: string) {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < v.length; i++) {
    if (v[i] === "\\" && i + 1 < v.length) {
      cur += v[i] + v[i + 1];
      i++;
    } else if (v[i] === ";") {
      out.push(unescapeValue(cur));
      cur = "";
    } else cur += v[i];
  }
  out.push(unescapeValue(cur));
  return out;
}

const KNOWN_TYPES = ["home", "work", "cell", "mobile", "iphone", "main", "fax", "pager", "other", "internet", "pref", "voice", "x-mobile"];
function typeOf(l: Line, lines: Line[]) {
  // Apple keeps custom labels in a grouped X-ABLabel line ("item1.X-ABLabel:_$!<Mobile>!$_").
  if (l.group) {
    const label = lines.find((x) => x.group === l.group && x.name === "X-ABLABEL");
    if (label) {
      // Apple's built-in labels look like "_$!<Mobile>!$_"; own labels keep their spelling.
      const raw = unescapeValue(label.value).trim();
      const apple = /^_\$!<(.*)>!\$_$/.exec(raw);
      const low = (apple?.[1] ?? raw).toLowerCase();
      if (apple || KNOWN_TYPES.includes(low)) return low === "cell" || low === "iphone" ? "mobile" : low;
      return raw;
    }
  }
  const types = (l.params.TYPE ?? []).map((t) => t.toLowerCase()).filter((t) => !["internet", "pref", "voice"].includes(t));
  const t = types.find((x) => KNOWN_TYPES.includes(x)) ?? types[0] ?? "";
  return t === "cell" || t === "iphone" || t === "x-mobile" ? "mobile" : t;
}

export function parseVCard(text: string) {
  const lines = unfold(text).map(parseLine).filter((l): l is Line => !!l);
  const get = (n: string) => lines.find((l) => l.name === n);
  const n = get("N") ? splitStructured(get("N")!.value) : [];
  const fields: ContactFields = {
    name: unescapeValue(get("FN")?.value ?? "").trim(),
    family: (n[0] ?? "").trim(),
    given: (n[1] ?? "").trim(),
    org: splitStructured(get("ORG")?.value ?? "").filter(Boolean).join(", "),
    title: unescapeValue(get("TITLE")?.value ?? ""),
    emails: lines.filter((l) => l.name === "EMAIL").map((l) => ({ type: typeOf(l, lines), value: unescapeValue(l.value).trim() })).filter((e) => e.value),
    phones: lines.filter((l) => l.name === "TEL").map((l) => ({ type: typeOf(l, lines), value: unescapeValue(l.value).replace(/^tel:/i, "").trim() })).filter((e) => e.value),
    addresses: lines
      .filter((l) => l.name === "ADR")
      .map((l) => {
        const a = splitStructured(l.value);
        return { type: typeOf(l, lines), street: [a[1], a[2]].filter(Boolean).join("\n"), city: a[3] ?? "", region: a[4] ?? "", zip: a[5] ?? "", country: a[6] ?? "" };
      }),
    urls: lines.filter((l) => l.name === "URL").map((l) => ({ type: typeOf(l, lines), value: unescapeValue(l.value).trim() })),
    birthday: normalizeDate(get("BDAY")?.value ?? ""),
    note: unescapeValue(get("NOTE")?.value ?? ""),
  };
  if (!fields.name) fields.name = [fields.given, fields.family].filter(Boolean).join(" ") || fields.org || fields.emails[0]?.value || "";
  const kind = (get("KIND")?.value ?? get("X-ADDRESSBOOKSERVER-KIND")?.value ?? "individual").toLowerCase();
  const uid = (get("UID")?.value ?? "").replace(/^urn:uuid:/i, "");
  const photo = get("PHOTO");
  return { fields, uid, group: kind === "group", hasPhoto: !!photo?.value, version: get("VERSION")?.value ?? "3.0" };
}

function normalizeDate(v: string) {
  const s = v.trim();
  let m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  if (m) return m[1] === "1604" ? `--${m[2]}-${m[3]}` : `${m[1]}-${m[2]}-${m[3]}`; // Apple writes 1604 for "no year"
  m = /^--(\d{2})-?(\d{2})/.exec(s);
  return m ? `--${m[1]}-${m[2]}` : "";
}

/** The picture of a contact as bytes (embedded base64 or data: URL). Links to elsewhere are not fetched. */
export function vcardPhoto(text: string): { mime: string; data: Buffer } | null {
  const l = unfold(text).map(parseLine).find((x) => x?.name === "PHOTO");
  if (!l) return null;
  const v = l.value.trim();
  const dataUrl = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(v);
  if (dataUrl) return { mime: dataUrl[1] || "image/jpeg", data: Buffer.from(dataUrl[3], dataUrl[2] ? "base64" : "utf8") };
  if ((l.params.ENCODING ?? []).some((e) => /^(b|base64)$/i.test(e))) {
    const t = (l.params.TYPE ?? []).find((x) => /^(jpe?g|png|gif|image\/)/i.test(x)) ?? "jpeg";
    return { mime: t.includes("/") ? t : `image/${t.toLowerCase().replace("jpg", "jpeg")}`, data: Buffer.from(v, "base64") };
  }
  return null;
}

// ---- writing ---------------------------------------------------------------------------

const MANAGED = new Set(["FN", "N", "ORG", "TITLE", "EMAIL", "TEL", "ADR", "URL", "BDAY", "NOTE", "REV", "PRODID"]);

function fold(line: string) {
  const out: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 74;
    while (Buffer.byteLength(rest.slice(0, cut)) > 74) cut--;
    // Don't split a surrogate pair.
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    out.push(rest.slice(0, cut));
    rest = " " + rest.slice(cut);
  }
  out.push(rest);
  return out.join("\r\n");
}

const TYPE_OUT: Record<string, string> = { mobile: "CELL", home: "HOME", work: "WORK", main: "MAIN", fax: "FAX", other: "OTHER" };

function typed(name: string, l: Labeled | Address, value: string, v4: boolean, i: number, extra: string[]) {
  const t = l.type.toLowerCase();
  const known = TYPE_OUT[t];
  if (known || !t) return `${name}${known ? `;TYPE=${v4 ? known.toLowerCase() : known}` : ""}${name === "EMAIL" && !v4 ? ";TYPE=INTERNET" : ""}:${value}`;
  // A custom label: Apple's grouped form, which Nextcloud and most others understand too.
  extra.push(`item${i}.X-ABLabel:${escapeValue(l.type)}`);
  return `item${i}.${name}:${value}`;
}

/** Builds a vCard from the fields, keeping every other line of `previous`. */
export function writeVCard(f: ContactFields, opts: { uid: string; previous?: string }) {
  const prev = opts.previous ? unfold(opts.previous) : [];
  const version = (prev.find((l) => /^VERSION:/i.test(l)) ?? "VERSION:3.0").split(":")[1].trim();
  const v4 = version.startsWith("4");
  const parsedPrev = prev.map(parseLine);
  // Labels that belonged to managed lines are dropped with them.
  const managedGroups = new Set(parsedPrev.filter((l) => l && l.group && MANAGED.has(l.name)).map((l) => l!.group));
  const kept = prev.filter((raw, i) => {
    const l = parsedPrev[i];
    if (!l) return false;
    if (["BEGIN", "END", "VERSION"].includes(l.name)) return false;
    if (MANAGED.has(l.name)) return false;
    if (l.group && managedGroups.has(l.group) && l.name === "X-ABLABEL") return false;
    return true;
  });
  const usedItems = new Set(kept.map((r) => /^item(\d+)\./i.exec(r)?.[1]).filter(Boolean).map(Number));
  let item = 1;
  const nextItem = () => {
    while (usedItems.has(item)) item++;
    usedItems.add(item);
    return item;
  };
  const out: string[] = ["BEGIN:VCARD", `VERSION:${version}`, "PRODID:-//Photon//Contacts//EN"];
  const name = f.name.trim() || [f.given, f.family].filter(Boolean).join(" ") || f.org || f.emails[0]?.value || "";
  out.push(`N:${escapeValue(f.family)};${escapeValue(f.given)};;;`);
  out.push(`FN:${escapeValue(name)}`);
  if (f.org) out.push(`ORG:${escapeValue(f.org)}`);
  if (f.title) out.push(`TITLE:${escapeValue(f.title)}`);
  const extra: string[] = [];
  for (const e of f.emails.filter((x) => x.value.trim())) out.push(typed("EMAIL", e, escapeValue(e.value.trim()), v4, nextItem(), extra));
  for (const p of f.phones.filter((x) => x.value.trim())) out.push(typed("TEL", p, escapeValue(p.value.trim()), v4, nextItem(), extra));
  for (const a of f.addresses.filter((x) => x.street || x.city || x.zip || x.country)) {
    const v = ["", "", a.street, a.city, a.region, a.zip, a.country].map(escapeValue).join(";");
    out.push(typed("ADR", a, v, v4, nextItem(), extra));
  }
  for (const u of f.urls.filter((x) => x.value.trim())) out.push(typed("URL", u, escapeValue(u.value.trim()), v4, nextItem(), extra));
  if (f.birthday) out.push(`BDAY${f.birthday.startsWith("--") && !v4 ? ";X-APPLE-OMIT-YEAR=1604" : ""}:${f.birthday.startsWith("--") && !v4 ? `1604${f.birthday.slice(1)}` : f.birthday}`);
  if (f.note) out.push(`NOTE:${escapeValue(f.note)}`);
  out.push(...extra);
  if (!kept.some((l) => /^UID[:;]/i.test(l))) out.push(`UID:${opts.uid}`);
  out.push(...kept);
  out.push(`REV:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`);
  out.push("END:VCARD");
  return out.map(fold).join("\r\n") + "\r\n";
}

/** The text used for sorting: family name first when there is one. */
export function sortKey(f: ContactFields) {
  return (f.family ? `${f.family} ${f.given}` : f.name || f.org).trim().toLowerCase();
}
