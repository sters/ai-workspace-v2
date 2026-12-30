import { getDb } from "./connection";
import {
  INBOX_AUTO_DISMISS_MS,
  INBOX_BODY_RETENTION_MS,
  INBOX_SECTIONS,
  type InboxEntry,
  type InboxEntryState,
  type InboxGap,
  type InboxItem,
  type InboxReason,
  type InboxSection,
  type InboxSettledBy,
  type InboxSource,
} from "@/types/inbox";

/** A receiver silent for longer than this was down, not between heartbeats. */
const GAP_THRESHOLD_MS = 2 * 60 * 1000;

interface ItemRow {
  id: number;
  source: string;
  item_key: string;
  section: string;
  workspace: string | null;
  title: string;
  url: string | null;
  meta: string;
  reasons: string;
  reasons_dismissed_at: string | null;
  draft: string | null;
  draft_operation_id: string | null;
  updated_at: string;
}

interface EntryRow {
  id: number;
  item_id: number;
  entry_key: string;
  author: string | null;
  author_name: string | null;
  body: string;
  url: string | null;
  occurred_at: string;
  state: string;
  settled_by: string | null;
  note: string | null;
  operation_id: string | null;
}

function toEntry(r: EntryRow): InboxEntry {
  return {
    id: r.id,
    key: r.entry_key,
    author: r.author,
    authorName: r.author_name,
    body: r.body,
    url: r.url,
    occurredAt: r.occurred_at,
    state: r.state as InboxEntryState,
    settledBy: r.settled_by as InboxSettledBy | null,
    note: r.note,
    operationId: r.operation_id,
  };
}

const HAS_OPEN_SQL = "EXISTS (SELECT 1 FROM inbox_entries e WHERE e.item_id = inbox_items.id AND e.state = 'open')";
const HAS_UNFINISHED_SQL =
  "EXISTS (SELECT 1 FROM inbox_entries e WHERE e.item_id = inbox_items.id AND e.state IN ('open', 'in_progress'))";

/** `statusOf` in SQL, for the callers that would otherwise read every closed item. */
export function countOpenInboxItems(): number {
  const row = getDb().query(`SELECT COUNT(*) AS n FROM inbox_items WHERE reasons != '[]' OR ${HAS_OPEN_SQL}`).get();
  return (row as { n: number }).n;
}

function statusOf(entries: InboxEntry[], reasons: InboxReason[]): InboxEntryState {
  if (reasons.length > 0 || entries.some((e) => e.state === "open")) return "open";
  return entries.some((e) => e.state === "in_progress") ? "in_progress" : "done";
}

function toItem(r: ItemRow, entries: InboxEntry[]): InboxItem {
  const reasons = JSON.parse(r.reasons) as InboxReason[];
  return {
    id: r.id,
    source: r.source as InboxSource,
    key: r.item_key,
    section: r.section as InboxSection,
    workspace: r.workspace,
    title: r.title,
    url: r.url,
    meta: JSON.parse(r.meta) as Record<string, string>,
    reasons,
    reasonsDismissedAt: r.reasons_dismissed_at,
    draft: r.draft,
    draftOperationId: r.draft_operation_id,
    updatedAt: r.updated_at,
    entries,
    status: statusOf(entries, reasons),
  };
}

function withEntries(rows: ItemRow[]): InboxItem[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const entryRows = getDb()
    .query("SELECT * FROM inbox_entries WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY occurred_at, id")
    .all(JSON.stringify(ids)) as EntryRow[];
  const byItem = new Map<number, InboxEntry[]>();
  for (const e of entryRows) {
    const list = byItem.get(e.item_id) ?? [];
    list.push(toEntry(e));
    byItem.set(e.item_id, list);
  }
  return rows.map((r) => toItem(r, byItem.get(r.id) ?? []));
}

export interface InboxItemInput {
  source: InboxSource;
  key: string;
  section: InboxSection;
  workspace?: string | null;
  title: string;
  url: string | null;
  meta: Record<string, string>;
}

/**
 * Creates the item or refreshes its title and link, returning its id. The
 * section only ever gets stronger (`INBOX_SECTIONS` order): a thread the person
 * is also mentioned in stays personal.
 */
export function upsertInboxItem(input: InboxItemInput): number {
  const db = getDb();
  const existing = db
    .query("SELECT id, section FROM inbox_items WHERE source = ? AND item_key = ?")
    .get(input.source, input.key) as { id: number; section: string } | null;
  if (!existing) {
    const result = db
      .query(
        "INSERT INTO inbox_items (source, item_key, section, workspace, title, url, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.source,
        input.key,
        input.section,
        input.workspace ?? null,
        input.title,
        input.url,
        JSON.stringify(input.meta),
      );
    return Number(result.lastInsertRowid);
  }
  const rank = (s: string) => INBOX_SECTIONS.indexOf(s as InboxSection);
  const section = rank(input.section) < rank(existing.section) ? input.section : existing.section;
  db.query("UPDATE inbox_items SET section = ?, title = ?, url = COALESCE(?, url) WHERE id = ?").run(
    section,
    input.title,
    input.url,
    existing.id,
  );
  return existing.id;
}

export function setInboxItemMeta(itemId: number, meta: Record<string, string>): void {
  getDb().query("UPDATE inbox_items SET meta = ? WHERE id = ?").run(JSON.stringify(meta), itemId);
}

export function findInboxItemId(source: InboxSource, key: string): number | null {
  const row = getDb().query("SELECT id FROM inbox_items WHERE source = ? AND item_key = ?").get(source, key) as {
    id: number;
  } | null;
  return row?.id ?? null;
}

export function getInboxItem(id: number): InboxItem | null {
  const row = getDb().query("SELECT * FROM inbox_items WHERE id = ?").get(id) as ItemRow | null;
  return row ? withEntries([row])[0] : null;
}

/** Items newest first; closed ones only with `includeDone`. */
export function listInboxItems(filter: {
  workspace?: string;
  source?: InboxSource;
  includeDone?: boolean;
}): InboxItem[] {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.workspace !== undefined) {
    where.push("workspace = ?");
    args.push(filter.workspace);
  }
  if (filter.source) {
    where.push("source = ?");
    args.push(filter.source);
  }
  if (!filter.includeDone) where.push(`(reasons != '[]' OR ${HAS_UNFINISHED_SQL})`);
  const rows = getDb()
    .query(
      `SELECT * FROM inbox_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, id DESC`,
    )
    .all(...args) as ItemRow[];
  return withEntries(rows);
}

export interface InboxEntryInput {
  key: string;
  author: string | null;
  authorName: string | null;
  body: string;
  url: string | null;
  occurredAt: string;
  state: InboxEntryState;
  settledBy: InboxSettledBy | null;
}

/** Records the entry unless the item already has it; true when it was new. */
export function addInboxEntry(itemId: number, e: InboxEntryInput): boolean {
  const db = getDb();
  const result = db
    .query(
      `INSERT OR IGNORE INTO inbox_entries (item_id, entry_key, author, author_name, body, url, occurred_at, state, settled_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(itemId, e.key, e.author, e.authorName, e.body, e.url, e.occurredAt, e.state, e.settledBy);
  if (result.changes === 0) return false;
  db.query("UPDATE inbox_items SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(itemId);
  return true;
}

export function updateInboxEntryBody(itemId: number, key: string, body: string): void {
  getDb().query("UPDATE inbox_entries SET body = ? WHERE item_id = ? AND entry_key = ?").run(body, itemId, key);
}

/** Removes the entry, and the item with it when nothing else is left in it. */
export function deleteInboxEntry(itemId: number, key: string): void {
  const db = getDb();
  db.transaction(() => {
    db.query("DELETE FROM inbox_entries WHERE item_id = ? AND entry_key = ?").run(itemId, key);
    const left = db.query("SELECT COUNT(*) AS n FROM inbox_entries WHERE item_id = ?").get(itemId) as { n: number };
    if (left.n === 0) db.query("DELETE FROM inbox_items WHERE id = ?").run(itemId);
  })();
}

/**
 * Closes the item's open and in-progress entries — only `keys` when given,
 * only those that occurred at or before `upTo` when given.
 */
export function settleInboxEntries(
  itemId: number,
  opts: { settledBy: InboxSettledBy; keys?: string[]; upTo?: string; note?: string },
  now = new Date(),
): void {
  if (opts.keys && opts.keys.length === 0) return;
  const where = ["item_id = ?", "state IN ('open', 'in_progress')"];
  const args: (string | number)[] = [itemId];
  if (opts.keys) {
    where.push(`entry_key IN (${opts.keys.map(() => "?").join(",")})`);
    args.push(...opts.keys);
  }
  if (opts.upTo) {
    where.push("occurred_at <= ?");
    args.push(opts.upTo);
  }
  getDb()
    .query(
      `UPDATE inbox_entries SET state = 'done', settled_by = ?, note = COALESCE(?, note), operation_id = NULL, updated_at = ?
       WHERE ${where.join(" AND ")}`,
    )
    .run(opts.settledBy, opts.note ?? null, now.toISOString(), ...args);
}

export function noteInboxEntry(itemId: number, key: string, note: string): void {
  getDb().query("UPDATE inbox_entries SET note = ? WHERE item_id = ? AND entry_key = ?").run(note, itemId, key);
}

/** A person's done or dismiss from the inbox: every open entry closes, the current reasons are let go and a draft with them. */
export function resolveInboxItem(itemId: number, settledBy: "person" | "dismissed", now = new Date()): void {
  const db = getDb();
  db.transaction(() => {
    settleInboxEntries(itemId, { settledBy }, now);
    setInboxItemDraft(itemId, null, null);
    db.query("UPDATE inbox_items SET reasons = '[]', reasons_dismissed_at = ? WHERE id = ?").run(
      now.toISOString(),
      itemId,
    );
  })();
}

export function setInboxItemReasons(itemId: number, reasons: InboxReason[]): void {
  getDb()
    .query("UPDATE inbox_items SET reasons = ? WHERE id = ? AND reasons != ?")
    .run(JSON.stringify(reasons), itemId, JSON.stringify(reasons));
}

const CI_DISMISSED_PREFIX = "ciDismissedAt:";

/** Lets the failing-CI reasons of `repoNames` go; a failure after `now` brings one back. */
export function dismissInboxCiReasons(itemId: number, repoNames: string[], now = new Date()): void {
  const item = getInboxItem(itemId);
  if (!item) return;
  const dismissed = Object.fromEntries(repoNames.map((r) => [CI_DISMISSED_PREFIX + r, now.toISOString()]));
  setInboxItemMeta(itemId, { ...item.meta, ...dismissed });
  setInboxItemReasons(
    itemId,
    item.reasons.filter((r) => r.kind !== "ci-failing" || !repoNames.includes(r.repoName)),
  );
}

/** When each repository's failing CI was last let go on its own (`dismissInboxCiReasons`). */
export function ciDismissals(item: InboxItem): Record<string, string> {
  return Object.fromEntries(
    Object.entries(item.meta)
      .filter(([key]) => key.startsWith(CI_DISMISSED_PREFIX))
      .map(([key, at]) => [key.slice(CI_DISMISSED_PREFIX.length), at]),
  );
}

export function setInboxItemWorkspace(itemId: number, workspace: string): void {
  getDb().query("UPDATE inbox_items SET workspace = ? WHERE id = ?").run(workspace, itemId);
}

export function setInboxItemDraft(itemId: number, draft: string | null, operationId: string | null): void {
  getDb()
    .query("UPDATE inbox_items SET draft = ?, draft_operation_id = ? WHERE id = ?")
    .run(draft, operationId, itemId);
}

export function markInboxEntriesInProgress(itemId: number, keys: string[], operationId: string): void {
  if (keys.length === 0) return;
  getDb()
    .query(
      `UPDATE inbox_entries SET state = 'in_progress', operation_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE item_id = ? AND state = 'open' AND entry_key IN (${keys.map(() => "?").join(",")})`,
    )
    .run(operationId, itemId, ...keys);
}

/** Entries an operation took on go back to open when that operation failed. */
export function reopenFailedInboxEntries(failed: (operationId: string) => boolean): void {
  const db = getDb();
  const rows = db
    .query("SELECT DISTINCT operation_id FROM inbox_entries WHERE state = 'in_progress' AND operation_id IS NOT NULL")
    .all() as { operation_id: string }[];
  const reopen = db.query(
    "UPDATE inbox_entries SET state = 'open', operation_id = NULL WHERE operation_id = ? AND state = 'in_progress'",
  );
  for (const { operation_id } of rows) if (failed(operation_id)) reopen.run(operation_id);
}

export function closeWorkspaceInbox(workspace: string, now = new Date()): void {
  const db = getDb();
  const rows = db.query("SELECT id FROM inbox_items WHERE source = 'pr' AND workspace = ?").all(workspace) as {
    id: number;
  }[];
  for (const { id } of rows) {
    settleInboxEntries(id, { settledBy: "archived" }, now);
    db.query("UPDATE inbox_items SET reasons = '[]' WHERE id = ?").run(id);
  }
}

/**
 * Lets thread and broadcast entries go once they have been open for
 * {@link INBOX_AUTO_DISMISS_MS}, and clears the body of entries closed longer
 * than {@link INBOX_BODY_RETENTION_MS} ago.
 */
export function pruneInbox(now = new Date()): void {
  const db = getDb();
  const stamp = now.toISOString();
  const staleOpen = new Date(now.getTime() - INBOX_AUTO_DISMISS_MS).toISOString();
  const staleBody = new Date(now.getTime() - INBOX_BODY_RETENTION_MS).toISOString();
  db.transaction(() => {
    db.query(
      `UPDATE inbox_entries SET state = 'done', settled_by = 'auto', operation_id = NULL, updated_at = ?
       WHERE state IN ('open', 'in_progress') AND occurred_at <= ?
         AND item_id IN (SELECT id FROM inbox_items WHERE section IN ('thread', 'broadcast'))`,
    ).run(stamp, staleOpen);
    db.query("UPDATE inbox_entries SET body = '' WHERE state = 'done' AND body != '' AND updated_at <= ?").run(
      staleBody,
    );
    db.query("DELETE FROM inbox_slack_threads WHERE seen_at <= ?").run(staleBody);
  })();
}

export function rememberSlackThread(channel: string, threadTs: string, at: string): void {
  getDb()
    .query(
      "INSERT INTO inbox_slack_threads (channel, thread_ts, seen_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET seen_at = excluded.seen_at",
    )
    .run(channel, threadTs, at);
}

export function isSlackThreadOfMine(channel: string, threadTs: string): boolean {
  return (
    getDb().query("SELECT 1 FROM inbox_slack_threads WHERE channel = ? AND thread_ts = ?").get(channel, threadTs) !==
    null
  );
}

/** Marks the receiver up from `now`, recording the time since its last heartbeat as a gap when it was down. */
export function startInboxReceiver(source: InboxSource, now = new Date()): void {
  const db = getDb();
  const row = db.query("SELECT heartbeat_at FROM inbox_receivers WHERE source = ?").get(source) as {
    heartbeat_at: string;
  } | null;
  if (row && now.getTime() - Date.parse(row.heartbeat_at) > GAP_THRESHOLD_MS) {
    db.query("INSERT OR IGNORE INTO inbox_gaps (source, started_at, ended_at) VALUES (?, ?, ?)").run(
      source,
      row.heartbeat_at,
      now.toISOString(),
    );
  }
  recordInboxHeartbeat(source, now);
}

export function recordInboxHeartbeat(source: InboxSource, now = new Date()): void {
  getDb()
    .query(
      "INSERT INTO inbox_receivers (source, heartbeat_at) VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET heartbeat_at = excluded.heartbeat_at",
    )
    .run(source, now.toISOString());
}

export function listInboxGaps(source: InboxSource, since: Date): InboxGap[] {
  const rows = getDb()
    .query("SELECT source, started_at, ended_at FROM inbox_gaps WHERE source = ? AND ended_at >= ? ORDER BY started_at")
    .all(source, since.toISOString()) as { source: string; started_at: string; ended_at: string }[];
  return rows.map((r) => ({ source: r.source as InboxSource, startedAt: r.started_at, endedAt: r.ended_at }));
}
