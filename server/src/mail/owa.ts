// Reads mails out of the JSON that Outlook.com sends to its own web page. The page is not an API and may change any
// day, so nothing here depends on where in an answer a mail sits: the whole answer is searched for objects that
// look like a conversation or a mail (field names as in Exchange Web Services).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const idOf = (v: unknown) => (isObj(v) ? str(v.Id) : str(v));

export interface ListMail {
  /** Outlook's id of the conversation ("" when the list shows single mails). */
  conversation: string;
  item: string;
  subject: string;
  fromName: string;
  fromAddr: string;
  date: number;
  seen: boolean;
  preview: string;
  attachments: boolean;
}
export interface FullMail {
  conversation: string;
  item: string;
  date: number;
  subject: string;
  fromName: string;
  fromAddr: string;
  to: { name: string; address: string }[];
  html: string;
  text: string;
}
export interface Found {
  list: ListMail[];
  mails: FullMail[];
  /** The answer held a mail list, even an empty one. */
  listSeen: boolean;
}

const mailbox = (v: unknown) => {
  const m = isObj(v) ? (isObj(v.Mailbox) ? v.Mailbox : v) : {};
  const address = str(m.EmailAddress);
  return { name: str(m.Name), address: address.includes("@") ? address.toLowerCase() : "" };
};
const time = (...v: unknown[]) => {
  for (const x of v) {
    const t = typeof x === "string" ? Date.parse(x) : NaN;
    if (t > 0) return t;
  }
  return 0;
};

function conversation(o: Obj): ListMail | null {
  const id = idOf(o.ConversationId);
  const date = time(o.LastDeliveryTime, o.LastDeliveryOrRenewTime, o.LastModifiedTime);
  if (!id || !date || typeof o.ConversationTopic !== "string") return null;
  const last = mailbox(o.LastSender ?? o.From);
  const senders = Array.isArray(o.UniqueSenders) ? o.UniqueSenders.map((x) => (isObj(x) ? mailbox(x).name : str(x))).filter(Boolean) : [];
  const items = Array.isArray(o.ItemIds) ? o.ItemIds : [];
  return {
    conversation: id, item: idOf(items[0]), subject: o.ConversationTopic,
    fromName: last.name || senders[0] || "", fromAddr: last.address, date,
    seen: Number(o.UnreadCount ?? 0) === 0, preview: str(o.Preview).trim(), attachments: o.HasAttachments === true,
  };
}

function item(o: Obj): ListMail | null {
  const id = idOf(o.ItemId);
  const date = time(o.DateTimeReceived, o.ReceivedOrRenewTime, o.DateTimeSent);
  if (!id || !date || typeof o.Subject !== "string") return null;
  const from = mailbox(o.From ?? o.Sender);
  return {
    conversation: idOf(o.ConversationId), item: id, subject: o.Subject, fromName: from.name, fromAddr: from.address, date,
    seen: o.IsRead !== false, preview: str(o.Preview).trim(), attachments: o.HasAttachments === true,
  };
}

function full(o: Obj, head: ListMail): FullMail | null {
  const body = [o.NormalizedBody, o.Body, o.UniqueBody].find((b) => isObj(b) && str(b.Value)) as Obj | undefined;
  if (!body || o.IsDraft === true) return null;
  const isText = str(body.BodyType).toLowerCase() === "text";
  return {
    conversation: head.conversation, item: head.item, date: head.date, subject: head.subject, fromName: head.fromName, fromAddr: head.fromAddr,
    to: (Array.isArray(o.ToRecipients) ? o.ToRecipients : []).map(mailbox).filter((x) => x.address),
    html: isText ? "" : str(body.Value), text: isText ? str(body.Value) : "",
  };
}

const LIST_KEYS = ["Conversations", "Items", "Groups"];

/** Everything that looks like a mail in one answer. Mails with a body belong to an opened conversation, not to the list. */
export function readAnswer(data: unknown): Found {
  const out: Found = { list: [], mails: [], listSeen: false };
  const stack: unknown[] = [data];
  let budget = 400_000;
  while (stack.length && budget-- > 0) {
    const v = stack.pop();
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push(v[i]);
      continue;
    }
    if (!isObj(v)) continue;
    const c = conversation(v);
    if (c) {
      out.list.push(c);
      continue;
    }
    const i = item(v);
    if (i) {
      const f = full(v, i);
      if (f) out.mails.push(f);
      else out.list.push(i);
      continue;
    }
    // "Conversations": [] of an empty inbox counts as a list, too.
    if (Array.isArray(v.Conversations) || (isObj(v.RootFolder) && LIST_KEYS.some((k) => Array.isArray((v.RootFolder as Obj)[k])))) out.listSeen = true;
    for (const x of Object.values(v)) if (x && typeof x === "object") stack.push(x);
  }
  if (out.list.length) out.listSeen = true;
  return out;
}

/** The mail of an opened conversation that a list entry stands for: same item, otherwise the closest in time. */
export function pickMail(mails: FullMail[], want: { conversation: string; item: string; date: number }): FullMail | null {
  const same = mails.find((m) => want.item && m.item === want.item);
  if (same) return same;
  const pool = mails.filter((m) => want.conversation && m.conversation === want.conversation);
  return pool.sort((a, b) => Math.abs(a.date - want.date) - Math.abs(b.date - want.date))[0] ?? null;
}

/**
 * The shape of an answer without any of its contents – field names and types only – to adapt the reader when Outlook
 * changes. Names that could be data (ids or addresses used as keys) are masked.
 */
export function shape(v: unknown, depth = 0): unknown {
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  if (!isObj(v)) return v === null ? "null" : typeof v;
  if (depth > 9) return "…";
  const out: Obj = {};
  for (const [k, x] of Object.entries(v).slice(0, 80)) out[/^[A-Za-z_@$][A-Za-z_]{0,40}$/.test(k) ? k : "?"] = shape(x, depth + 1);
  return out;
}
