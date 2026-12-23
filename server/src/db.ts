import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, "photon.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

/**
 * Keeps prepared statements instead of compiling the same SQL on every call. Lists with a varying number of
 * placeholders create many variants, so the oldest ones make room.
 */
const compile = db.prepare.bind(db);
const statements = new Map<string, ReturnType<typeof compile>>();
db.prepare = ((sql: string) => {
  let st = statements.get(sql);
  if (!st) {
    st = compile(sql);
    if (statements.size >= 300) statements.delete(statements.keys().next().value!);
    statements.set(sql, st);
  }
  return st;
}) as typeof db.prepare;

/** Append-only list of migrations. Never edit an existing entry. */
const migrations: string[] = [
  // 1: accounts, sessions, two-factor, passkeys, profile pictures
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
    theme TEXT NOT NULL DEFAULT 'system',
    locale TEXT NOT NULL DEFAULT 'de',
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    totp_enc TEXT,
    totp_pending_enc TEXT,
    totp_last_step INTEGER NOT NULL DEFAULT 0,
    prefs TEXT NOT NULL DEFAULT '{}',
    avatar_version INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE recovery_codes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at INTEGER,
    PRIMARY KEY (user_id, code_hash)
  );
  CREATE TABLE login_challenges (
    id_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE avatars (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX passkeys_user ON passkeys(user_id);
  `,
  // 2: mailboxes (accounts), sender identities/aliases, folders, cached messages, full-text search, contacts,
  //    snoozes/follow-ups, outbox, drafts, templates, push subscriptions
  `
  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#7048e8',
    provider TEXT NOT NULL DEFAULT '',
    area TEXT NOT NULL DEFAULT 'private' CHECK (area IN ('private', 'work')),
    imap_host TEXT NOT NULL DEFAULT '',
    imap_port INTEGER NOT NULL DEFAULT 993,
    imap_tls INTEGER NOT NULL DEFAULT 1,
    smtp_host TEXT NOT NULL DEFAULT '',
    smtp_port INTEGER NOT NULL DEFAULT 587,
    smtp_tls INTEGER NOT NULL DEFAULT 0,
    username TEXT NOT NULL DEFAULT '',
    secret_enc TEXT NOT NULL DEFAULT '',
    signature TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    notify INTEGER NOT NULL DEFAULT 1,
    saves_sent INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX accounts_user ON accounts(user_id, position);
  CREATE TABLE identities (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE (account_id, email)
  );
  CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    delimiter TEXT NOT NULL DEFAULT '/',
    uidvalidity TEXT NOT NULL DEFAULT '',
    uidnext INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    complete INTEGER NOT NULL DEFAULT 0,
    synced_at INTEGER NOT NULL DEFAULT 0,
    selectable INTEGER NOT NULL DEFAULT 1,
    UNIQUE (account_id, path)
  );
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    uid INTEGER NOT NULL,
    msgid TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    from_name TEXT NOT NULL DEFAULT '',
    from_addr TEXT NOT NULL DEFAULT '',
    to_json TEXT NOT NULL DEFAULT '[]',
    cc_json TEXT NOT NULL DEFAULT '[]',
    reply_to TEXT NOT NULL DEFAULT '',
    date INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    flagged INTEGER NOT NULL DEFAULT 0,
    answered INTEGER NOT NULL DEFAULT 0,
    forwarded INTEGER NOT NULL DEFAULT 0,
    draft INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    preview TEXT NOT NULL DEFAULT '',
    has_attachments INTEGER NOT NULL DEFAULT 0,
    thread TEXT NOT NULL DEFAULT '',
    in_reply_to TEXT NOT NULL DEFAULT '',
    refs TEXT NOT NULL DEFAULT '',
    list_info TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    structure TEXT NOT NULL DEFAULT '',
    UNIQUE (folder_id, uid)
  );
  CREATE INDEX messages_date ON messages(folder_id, date DESC);
  CREATE INDEX messages_account_date ON messages(account_id, date DESC);
  CREATE INDEX messages_thread ON messages(thread);
  CREATE INDEX messages_msgid ON messages(msgid);
  CREATE INDEX messages_from ON messages(from_addr);
  CREATE TABLE bodies (
    message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    text TEXT NOT NULL DEFAULT '',
    html TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    headers TEXT NOT NULL DEFAULT '{}',
    fetched_at INTEGER NOT NULL
  );
  CREATE VIRTUAL TABLE message_search USING fts5(subject, people, body, tokenize = "unicode61 remove_diacritics 2");
  CREATE TRIGGER messages_gone AFTER DELETE ON messages BEGIN DELETE FROM message_search WHERE rowid = old.id; END;
  CREATE TABLE contacts (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    to_me INTEGER NOT NULL DEFAULT 0,
    from_me INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER NOT NULL DEFAULT 0,
    vip INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    images INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, address)
  );
  CREATE TABLE muted_threads (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    thread TEXT NOT NULL,
    PRIMARY KEY (user_id, thread)
  );
  CREATE TABLE reminders (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    msgid TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('snooze', 'followup')),
    due_at INTEGER NOT NULL,
    thread TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    done INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, msgid, kind)
  );
  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    send_at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting',
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    sent_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX outbox_due ON outbox(state, send_at);
  CREATE TABLE drafts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id INTEGER,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    server_uid INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE templates (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    device TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  `,
  // 3: contacts and calendars (CardDAV/CalDAV: Nextcloud, iCloud, any DAV server)
  `
  CREATE TABLE dav_sources (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    username TEXT NOT NULL DEFAULT '',
    secret_enc TEXT NOT NULL DEFAULT '',
    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    carddav_url TEXT NOT NULL DEFAULT '',
    caldav_url TEXT NOT NULL DEFAULT '',
    contacts INTEGER NOT NULL DEFAULT 1,
    calendars INTEGER NOT NULL DEFAULT 1,
    area TEXT NOT NULL DEFAULT 'private',
    state TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    synced_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX dav_sources_user ON dav_sources(user_id);
  CREATE TABLE dav_collections (
    id INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES dav_sources(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    url TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    read_only INTEGER NOT NULL DEFAULT 0,
    ctag TEXT NOT NULL DEFAULT '',
    components TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE (source_id, url)
  );
  CREATE TABLE dav_contacts (
    id INTEGER PRIMARY KEY,
    collection_id INTEGER NOT NULL REFERENCES dav_collections(id) ON DELETE CASCADE,
    href TEXT NOT NULL,
    etag TEXT NOT NULL DEFAULT '',
    uid TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    sort TEXT NOT NULL DEFAULT '',
    org TEXT NOT NULL DEFAULT '',
    emails TEXT NOT NULL DEFAULT '[]',
    phones TEXT NOT NULL DEFAULT '[]',
    birthday TEXT NOT NULL DEFAULT '',
    has_photo INTEGER NOT NULL DEFAULT 0,
    UNIQUE (collection_id, href)
  );
  CREATE INDEX dav_contacts_sort ON dav_contacts(collection_id, sort);
  CREATE TABLE dav_events (
    id INTEGER PRIMARY KEY,
    collection_id INTEGER NOT NULL REFERENCES dav_collections(id) ON DELETE CASCADE,
    href TEXT NOT NULL,
    etag TEXT NOT NULL DEFAULT '',
    uid TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    start INTEGER NOT NULL DEFAULT 0,
    "end" INTEGER NOT NULL DEFAULT 0,
    all_day INTEGER NOT NULL DEFAULT 0,
    recurring INTEGER NOT NULL DEFAULT 0,
    rec_end INTEGER NOT NULL DEFAULT 0,
    UNIQUE (collection_id, href)
  );
  CREATE INDEX dav_events_range ON dav_events(collection_id, start);
  `,
  // 4: signatures per sender address, mail rules
  `
  ALTER TABLE identities ADD COLUMN signature TEXT NOT NULL DEFAULT '';
  CREATE TABLE mail_rules (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    match TEXT NOT NULL DEFAULT 'all',
    conditions TEXT NOT NULL DEFAULT '[]',
    actions TEXT NOT NULL DEFAULT '{}',
    position INTEGER NOT NULL DEFAULT 0,
    hits INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX mail_rules_user ON mail_rules(user_id, position);
  `,
  // 5: tasks (VTODO in CalDAV lists)
  `
  CREATE TABLE dav_todos (
    id INTEGER PRIMARY KEY,
    collection_id INTEGER NOT NULL REFERENCES dav_collections(id) ON DELETE CASCADE,
    href TEXT NOT NULL,
    etag TEXT NOT NULL DEFAULT '',
    uid TEXT NOT NULL DEFAULT '',
    data TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    due INTEGER,
    due_all_day INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    done_at INTEGER,
    priority INTEGER NOT NULL DEFAULT 0,
    UNIQUE (collection_id, href)
  );
  CREATE INDEX dav_todos_due ON dav_todos(collection_id, done, due);
  `,
  // 6: Claude (Anthropic API): settings with the encrypted key, token usage, cached results
  `
  CREATE TABLE ai_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret_enc TEXT NOT NULL DEFAULT '',
    config TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE ai_usage (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    model TEXT NOT NULL,
    feature TEXT NOT NULL DEFAULT '',
    input INTEGER NOT NULL DEFAULT 0,
    output INTEGER NOT NULL DEFAULT 0,
    calls INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, model, feature)
  );
  CREATE TABLE ai_cache (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,
  // 7: sender pictures (contact photo, BIMI logo or site icon), cached per address/domain
  `
  CREATE TABLE sender_images (
    key TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT '',
    data BLOB,
    fetched_at INTEGER NOT NULL
  );
  `,
  // 8: given and family name of contacts (sorting by first or last name); filled in by dav/sync.ts
  `
  ALTER TABLE dav_contacts ADD COLUMN given TEXT NOT NULL DEFAULT '';
  ALTER TABLE dav_contacts ADD COLUMN family TEXT NOT NULL DEFAULT '';
  ALTER TABLE dav_contacts ADD COLUMN names_done INTEGER NOT NULL DEFAULT 0;
  `,
  // 9: Nextcloud files can be switched per source (also a source for files only); Paperless-ngx connection per user
  `
  ALTER TABLE dav_sources ADD COLUMN files INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE paperless_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    secret_enc TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  );
  `,
  // 10: what went to Paperless (attachment part or "pdf" = the mail itself), so nothing is sent twice
  `
  CREATE TABLE paperless_sent (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL,
    part TEXT NOT NULL,
    task TEXT NOT NULL DEFAULT '',
    document_id INTEGER,
    via TEXT NOT NULL DEFAULT 'manual',
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, message_id, part)
  );
  CREATE INDEX paperless_sent_task ON paperless_sent(user_id, task);
  `,
  // 11: senders the user trusts – no phishing hints for them ("a@b.de" = one address, "@b.de" = the whole domain)
  `
  CREATE TABLE trusted_senders (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, value)
  );
  `,
  // 12: symbol of a mailbox in the sidebar ('' = chosen from the provider)
  `ALTER TABLE accounts ADD COLUMN icon TEXT NOT NULL DEFAULT '';`,
  // 13: assistant chats – kept on the server so they run on when the page is left, with a list of old chats.
  // items = what the app shows (JSON), api = the conversation as Claude sees it (incl. tool calls, JSON).
  `
  CREATE TABLE ai_chats (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    message_id INTEGER,
    items TEXT NOT NULL DEFAULT '[]',
    api TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'idle',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX ai_chats_user ON ai_chats(user_id, updated_at DESC);
  `,
  // 14: Claude automations – a free instruction that runs on a schedule (as a chat), optionally applying its proposals
  `
  CREATE TABLE ai_automations (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    schedule TEXT NOT NULL,
    auto_apply INTEGER NOT NULL DEFAULT 0,
    notify INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run INTEGER,
    last_run INTEGER,
    last_state TEXT NOT NULL DEFAULT '',
    last_chat TEXT,
    created_at INTEGER NOT NULL
  );
  ALTER TABLE ai_chats ADD COLUMN automation_id INTEGER;
  `,
  // 15: remote access for AI apps (MCP): OAuth clients (dynamic registration), one-time codes, connections (grants)
  //     with their permissions, hashed tokens (access/refresh/key) and a log of what each connection did
  `
  CREATE TABLE mcp_clients (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,
    secret_hash TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE mcp_codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL,
    scopes TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE mcp_grants (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    scopes TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX mcp_grants_user ON mcp_grants(user_id);
  CREATE TABLE mcp_tokens (
    hash TEXT PRIMARY KEY,
    grant_id INTEGER NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    expires_at INTEGER
  );
  CREATE INDEX mcp_tokens_grant ON mcp_tokens(grant_id);
  CREATE TABLE mcp_log (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    grant_id INTEGER,
    grant_name TEXT NOT NULL,
    tool TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    ok INTEGER NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX mcp_log_user ON mcp_log(user_id, at DESC);
  `,
  // Narrow index with everything lists and counters look at, so they need not read the wide rows
  // (each carries its whole MIME structure). Takes the place of the plain date index.
  `
  CREATE INDEX messages_list ON messages(folder_id, date DESC, account_id, seen, flagged, thread, msgid, from_addr, category, has_attachments);
  DROP INDEX messages_date;
  `,
  // A mailbox can have several folders for the same thing ("Sent", "Sent Messages", "Gesendete Elemente", left behind by
  // other apps): the main one gets new mails, the lists show them together.
  `ALTER TABLE folders ADD COLUMN main INTEGER NOT NULL DEFAULT 0;`,
];

function migrate() {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  let version = row.user_version;
  while (version < migrations.length) {
    db.exec("BEGIN");
    try {
      db.exec(migrations[version]);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

migrate();

export function now() {
  return Date.now();
}

/** Runs fn inside one transaction (nested calls just run). */
let depth = 0;
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  depth++;
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    depth--;
  }
}

type Param = string | number | bigint | null | Uint8Array;
export const all = <T = Record<string, unknown>>(sql: string, ...p: Param[]) => db.prepare(sql).all(...p) as T[];
export const one = <T = Record<string, unknown>>(sql: string, ...p: Param[]) => db.prepare(sql).get(...p) as T | undefined;
export const run = (sql: string, ...p: Param[]) => db.prepare(sql).run(...p);
