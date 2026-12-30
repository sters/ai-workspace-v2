import type { Operation, OperationListFilter, OperationListItem, OperationResultSummary } from "@/types/operation";
import type { OperationLogAgeInfo } from "@/lib/operation-store/types";
import { getDb } from "./connection";

const GET_BY_ID_SQL = "SELECT * FROM operations WHERE id = ?";

function safeJsonParse<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json);
  } catch {
    return fallback;
  }
}

interface OperationRow {
  id: string;
  type: string;
  workspace: string;
  status: string;
  started_at: string;
  completed_at: string | null;
  children_json: string | null;
  phases_json: string | null;
  inputs_json: string | null;
  result_summary: string | null;
}

function rowToOperation(row: OperationRow): Operation {
  return {
    id: row.id,
    type: row.type as Operation["type"],
    workspace: row.workspace,
    status: row.status as Operation["status"],
    startedAt: row.started_at,
    ...(row.completed_at && { completedAt: row.completed_at }),
    ...(row.children_json && { children: safeJsonParse(row.children_json, []) }),
    ...(row.phases_json && { phases: safeJsonParse(row.phases_json, []) }),
    ...(row.inputs_json && { inputs: safeJsonParse(row.inputs_json, {}) }),
  };
}

/** What a listing shows. The children and phases left out are most of a row's size. */
const LIST_COLUMNS = "id, type, workspace, status, started_at, completed_at, inputs_json, result_summary";
type OperationListRow = Omit<OperationRow, "children_json" | "phases_json">;

function rowToListItem(row: OperationListRow): OperationListItem {
  return {
    id: row.id,
    type: row.type as Operation["type"],
    workspace: row.workspace,
    status: row.status as Operation["status"],
    startedAt: row.started_at,
    ...(row.completed_at && { completedAt: row.completed_at }),
    ...(row.inputs_json && { inputs: safeJsonParse(row.inputs_json, {}) }),
    ...(row.result_summary && {
      resultSummary: safeJsonParse<OperationListItem["resultSummary"]>(row.result_summary, undefined),
    }),
  };
}

export function insertOperation(op: Operation): void {
  getDb()
    .query(
      `
      INSERT INTO operations (id, type, workspace, status, started_at, completed_at, children_json, phases_json, inputs_json, result_summary)
      VALUES ($id, $type, $workspace, $status, $started_at, $completed_at, $children_json, $phases_json, $inputs_json, $result_summary)
    `,
    )
    .run({
      $id: op.id,
      $type: op.type,
      $workspace: op.workspace,
      $status: op.status,
      $started_at: op.startedAt,
      $completed_at: op.completedAt ?? null,
      $children_json: op.children ? JSON.stringify(op.children) : null,
      $phases_json: op.phases ? JSON.stringify(op.phases) : null,
      $inputs_json: op.inputs ? JSON.stringify(op.inputs) : null,
      $result_summary: null,
    });
}

export function updateOperationStatus(id: string, status: Operation["status"], completedAt?: string): void {
  getDb()
    .query(
      `
      UPDATE operations SET status = $status, completed_at = $completed_at WHERE id = $id
    `,
    )
    .run({
      $id: id,
      $status: status,
      $completed_at: completedAt ?? null,
    });
}

export function updateOperationWorkspace(id: string, workspace: string): void {
  getDb().query("UPDATE operations SET workspace = $workspace WHERE id = $id").run({ $id: id, $workspace: workspace });
}

export function updateOperationMeta(
  id: string,
  meta: {
    children?: Operation["children"];
    phases?: Operation["phases"];
    resultSummary?: OperationResultSummary;
  },
): void {
  getDb()
    .query(
      `
      UPDATE operations SET
        children_json = COALESCE($children_json, children_json),
        phases_json = COALESCE($phases_json, phases_json),
        result_summary = COALESCE($result_summary, result_summary)
      WHERE id = $id
    `,
    )
    .run({
      $id: id,
      $children_json: meta.children ? JSON.stringify(meta.children) : null,
      $phases_json: meta.phases ? JSON.stringify(meta.phases) : null,
      $result_summary: meta.resultSummary ? JSON.stringify(meta.resultSummary) : null,
    });
}

/**
 * Write a result summary for a settled operation that has none, leaving an
 * existing one alone. Returns whether it landed.
 *
 * The guard is in SQL because the operation's own completion may write the row at
 * the same time.
 */
export function fillMissingOperationResultSummary(id: string, resultSummary: OperationResultSummary): boolean {
  // Only a settled operation with no result of its own: a summary written at
  // completion is the authoritative one, and a running operation's result is
  // still being decided by the phase that is producing it.
  const result = getDb()
    .query(
      `
      UPDATE operations SET result_summary = $result_summary
      WHERE id = $id
        AND result_summary IS NULL
        AND status IN ('completed', 'failed')
    `,
    )
    .run({
      $id: id,
      $result_summary: JSON.stringify(resultSummary),
    });
  return result.changes > 0;
}

export function getOperation(id: string): Operation | null {
  const row = getDb().query(GET_BY_ID_SQL).get(id) as OperationRow | null;
  return row ? rowToOperation(row) : null;
}

export function getOperationListItem(id: string): OperationListItem | null {
  const row = getDb().query(GET_BY_ID_SQL).get(id) as OperationRow | null;
  return row ? rowToListItem(row) : null;
}

export function listOperations(workspace?: string): OperationListItem[] {
  const rows = workspace
    ? (getDb()
        .query(`SELECT ${LIST_COLUMNS} FROM operations WHERE workspace = ? ORDER BY started_at DESC`)
        .all(workspace) as OperationListRow[])
    : (getDb().query(`SELECT ${LIST_COLUMNS} FROM operations ORDER BY started_at DESC`).all() as OperationListRow[]);
  return rows.map(rowToListItem);
}

export function listRunningOperations(): Operation[] {
  const rows = getDb()
    .query("SELECT * FROM operations WHERE status = ? ORDER BY started_at DESC")
    .all("running") as OperationRow[];
  return rows.map(rowToOperation);
}

export function listOperationsWithAge(staleDays: number): OperationLogAgeInfo[] {
  const now = Date.now();
  const rows = getDb()
    .query("SELECT id, type, workspace, started_at FROM operations ORDER BY started_at ASC")
    .all() as Array<{ id: string; type: string; workspace: string; started_at: string }>;

  return rows.map((row) => {
    const startedAtMs = new Date(row.started_at).getTime();
    const ageDays = Math.floor((now - startedAtMs) / (24 * 60 * 60 * 1000));
    return {
      operationId: row.id,
      workspace: row.workspace,
      type: row.type,
      startedAt: row.started_at,
      ageDays,
      isStale: ageDays >= staleDays,
    };
  });
}

export function deleteOperation(id: string): boolean {
  const result = getDb().query("DELETE FROM operations WHERE id = ?").run(id);
  return result.changes > 0;
}

/** Filtered before the limit, so `limit` matching rows come back however many others are newer. */
export function listRecentFinishedOperations(
  limit: number = 50,
  filter: OperationListFilter = {},
): OperationListItem[] {
  // The rows are picked by rowid first, so the sort does not carry every
  // finished operation's JSON.
  const rows = getDb()
    .query(
      `SELECT ${LIST_COLUMNS} FROM operations WHERE rowid IN (
       SELECT rowid FROM operations
       WHERE status IN ('completed', 'failed')
         AND ($types IS NULL OR type IN (SELECT value FROM json_each($types)))
         AND ($statuses IS NULL OR status IN (SELECT value FROM json_each($statuses)))
         AND ($workspace IS NULL OR instr(lower(workspace), lower($workspace)) > 0)
         AND ($exactWorkspace IS NULL OR workspace = $exactWorkspace)
       ORDER BY completed_at DESC LIMIT $limit)
       ORDER BY completed_at DESC`,
    )
    .all({
      $limit: limit,
      $types: filter.types ? JSON.stringify(filter.types) : null,
      $statuses: filter.statuses ? JSON.stringify(filter.statuses) : null,
      $workspace: filter.workspace ?? null,
      $exactWorkspace: filter.exactWorkspace ?? null,
    }) as OperationListRow[];
  return rows.map(rowToListItem);
}

export function listOperationTypes(): string[] {
  return (getDb().query("SELECT DISTINCT type FROM operations ORDER BY type").all() as { type: string }[]).map(
    (r) => r.type,
  );
}

/**
 * The newest operation of every workspace, running ones included — one row
 * each, which is what a caller asking "what happened here last?" needs.
 */
export function listLatestOperationPerWorkspace(): OperationListItem[] {
  // `rowid DESC` breaks a tie on started_at by insertion order: two
  // operations can share a millisecond, and the later row is the later start.
  const rows = getDb()
    .query(
      `
      SELECT ${LIST_COLUMNS} FROM operations WHERE rowid IN (
        SELECT rowid FROM (
          SELECT rowid, ROW_NUMBER() OVER (
            PARTITION BY workspace ORDER BY started_at DESC, rowid DESC
          ) AS rn FROM operations
        ) WHERE rn = 1
      )
    `,
    )
    .all() as OperationListRow[];
  return rows.map(rowToListItem);
}

export function listRecentOperationsByTypes(types: readonly string[], limit: number): OperationListItem[] {
  if (types.length === 0) return [];
  const db = getDb();
  const placeholders = types.map(() => "?").join(",");
  const stmt = db.prepare(
    `SELECT ${LIST_COLUMNS} FROM operations WHERE type IN (${placeholders}) ORDER BY started_at DESC LIMIT ?`,
  );
  const rows = stmt.all(...types, limit) as OperationListRow[];
  return rows.map(rowToListItem);
}
