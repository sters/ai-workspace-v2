import type { Database, Statement } from "bun:sqlite";
import type { Operation, OperationListFilter, OperationListItem, OperationResultSummary } from "@/types/operation";
import type { OperationLogAgeInfo } from "@/lib/operation-store/types";
import { getDb, _onDbReset } from "./connection";

let _insert: Statement | null = null;
let _updateStatus: Statement | null = null;
let _updateWorkspace: Statement | null = null;
let _updateMeta: Statement | null = null;
let _fillMissingSummary: Statement | null = null;
let _getById: Statement | null = null;
let _list: Statement | null = null;
let _listByWorkspace: Statement | null = null;
let _listByStatus: Statement | null = null;
let _deleteById: Statement | null = null;
let _deleteByWorkspace: Statement | null = null;
let _listWithAge: Statement | null = null;
let _listRecentCompleted: Statement | null = null;
let _listRecentFinished: Statement | null = null;
let _listLatestPerWorkspace: Statement | null = null;

function stmts(db: Database) {
  if (!_insert) {
    _insert = db.prepare(`
      INSERT INTO operations (id, type, workspace, status, started_at, completed_at, children_json, phases_json, inputs_json, result_summary)
      VALUES ($id, $type, $workspace, $status, $started_at, $completed_at, $children_json, $phases_json, $inputs_json, $result_summary)
    `);
  }
  if (!_updateStatus) {
    _updateStatus = db.prepare(`
      UPDATE operations SET status = $status, completed_at = $completed_at WHERE id = $id
    `);
  }
  if (!_updateWorkspace) {
    _updateWorkspace = db.prepare(
      "UPDATE operations SET workspace = $workspace WHERE id = $id",
    );
  }
  if (!_updateMeta) {
    _updateMeta = db.prepare(`
      UPDATE operations SET
        children_json = COALESCE($children_json, children_json),
        phases_json = COALESCE($phases_json, phases_json),
        result_summary = COALESCE($result_summary, result_summary)
      WHERE id = $id
    `);
  }
  if (!_fillMissingSummary) {
    // Only a settled operation with no result of its own: a summary written at
    // completion is the authoritative one, and a running operation's result is
    // still being decided by the phase that is producing it.
    _fillMissingSummary = db.prepare(`
      UPDATE operations SET result_summary = $result_summary
      WHERE id = $id
        AND result_summary IS NULL
        AND status IN ('completed', 'failed')
    `);
  }
  if (!_getById) {
    _getById = db.prepare("SELECT * FROM operations WHERE id = ?");
  }
  if (!_list) {
    _list = db.prepare("SELECT * FROM operations ORDER BY started_at DESC");
  }
  if (!_listByWorkspace) {
    _listByWorkspace = db.prepare(
      "SELECT * FROM operations WHERE workspace = ? ORDER BY started_at DESC",
    );
  }
  if (!_listByStatus) {
    _listByStatus = db.prepare(
      "SELECT * FROM operations WHERE status = ? ORDER BY started_at DESC",
    );
  }
  if (!_deleteById) {
    _deleteById = db.prepare("DELETE FROM operations WHERE id = ?");
  }
  if (!_deleteByWorkspace) {
    _deleteByWorkspace = db.prepare("DELETE FROM operations WHERE workspace = ?");
  }
  if (!_listWithAge) {
    _listWithAge = db.prepare(
      "SELECT id, type, workspace, started_at FROM operations ORDER BY started_at ASC",
    );
  }
  if (!_listRecentCompleted) {
    _listRecentCompleted = db.prepare(
      "SELECT * FROM operations WHERE status = 'completed' ORDER BY completed_at DESC LIMIT ?",
    );
  }
  if (!_listRecentFinished) {
    _listRecentFinished = db.prepare(
      `SELECT * FROM operations
       WHERE status IN ('completed', 'failed')
         AND ($types IS NULL OR type IN (SELECT value FROM json_each($types)))
         AND ($statuses IS NULL OR status IN (SELECT value FROM json_each($statuses)))
         AND ($workspace IS NULL OR instr(lower(workspace), lower($workspace)) > 0)
       ORDER BY completed_at DESC LIMIT $limit`,
    );
  }
  if (!_listLatestPerWorkspace) {
    // `rowid DESC` breaks a tie on started_at by insertion order: two
    // operations can share a millisecond, and the later row is the later start.
    _listLatestPerWorkspace = db.prepare(`
      SELECT * FROM operations WHERE rowid IN (
        SELECT rowid FROM (
          SELECT rowid, ROW_NUMBER() OVER (
            PARTITION BY workspace ORDER BY started_at DESC, rowid DESC
          ) AS rn FROM operations
        ) WHERE rn = 1
      )
    `);
  }
  return {
    insert: _insert,
    updateStatus: _updateStatus,
    updateWorkspace: _updateWorkspace,
    updateMeta: _updateMeta,
    fillMissingSummary: _fillMissingSummary,
    getById: _getById,
    list: _list,
    listByWorkspace: _listByWorkspace,
    listByStatus: _listByStatus,
    deleteById: _deleteById,
    deleteByWorkspace: _deleteByWorkspace,
    listWithAge: _listWithAge,
    listRecentCompleted: _listRecentCompleted,
    listRecentFinished: _listRecentFinished,
    listLatestPerWorkspace: _listLatestPerWorkspace,
  };
}

/** Reset cached statements (needed when DB is reset in tests). */
export function _resetStatements(): void {
  _insert = null;
  _updateStatus = null;
  _updateWorkspace = null;
  _updateMeta = null;
  _fillMissingSummary = null;
  _getById = null;
  _list = null;
  _listByWorkspace = null;
  _listByStatus = null;
  _deleteById = null;
  _deleteByWorkspace = null;
  _listWithAge = null;
  _listRecentCompleted = null;
  _listRecentFinished = null;
  _listLatestPerWorkspace = null;
}

_onDbReset(_resetStatements);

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

function rowToListItem(row: OperationRow): OperationListItem {
  return {
    id: row.id,
    type: row.type as Operation["type"],
    workspace: row.workspace,
    status: row.status as Operation["status"],
    startedAt: row.started_at,
    ...(row.completed_at && { completedAt: row.completed_at }),
    ...(row.inputs_json && { inputs: safeJsonParse(row.inputs_json, {}) }),
    ...(row.result_summary && { resultSummary: safeJsonParse<OperationListItem["resultSummary"]>(row.result_summary, undefined) }),
  };
}

export function insertOperation(op: Operation): void {
  const db = getDb();
  const s = stmts(db);
  s.insert.run({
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

export function updateOperationStatus(
  id: string,
  status: Operation["status"],
  completedAt?: string,
): void {
  const db = getDb();
  const s = stmts(db);
  s.updateStatus.run({
    $id: id,
    $status: status,
    $completed_at: completedAt ?? null,
  });
}

export function updateOperationWorkspace(id: string, workspace: string): void {
  const db = getDb();
  const s = stmts(db);
  s.updateWorkspace.run({ $id: id, $workspace: workspace });
}

export function updateOperationMeta(
  id: string,
  meta: {
    children?: Operation["children"];
    phases?: Operation["phases"];
    resultSummary?: OperationResultSummary;
  },
): void {
  const db = getDb();
  const s = stmts(db);
  s.updateMeta.run({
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
 * The guard is in SQL rather than in the caller because the caller derives the
 * summary from the event stream, which is also what the operation's own
 * completion does — the row is the one place that can decide which wins.
 */
export function fillMissingOperationResultSummary(
  id: string,
  resultSummary: OperationResultSummary,
): boolean {
  const db = getDb();
  const s = stmts(db);
  const result = s.fillMissingSummary.run({
    $id: id,
    $result_summary: JSON.stringify(resultSummary),
  });
  return result.changes > 0;
}

export function getOperation(id: string): Operation | null {
  const db = getDb();
  const s = stmts(db);
  const row = s.getById.get(id) as OperationRow | null;
  return row ? rowToOperation(row) : null;
}

export function getOperationListItem(id: string): OperationListItem | null {
  const db = getDb();
  const s = stmts(db);
  const row = s.getById.get(id) as OperationRow | null;
  return row ? rowToListItem(row) : null;
}

export function listOperations(workspace?: string): OperationListItem[] {
  const db = getDb();
  const s = stmts(db);
  const rows = workspace
    ? (s.listByWorkspace.all(workspace) as OperationRow[])
    : (s.list.all() as OperationRow[]);
  return rows.map(rowToListItem);
}

export function listRunningOperations(): Operation[] {
  const db = getDb();
  const s = stmts(db);
  const rows = s.listByStatus.all("running") as OperationRow[];
  return rows.map(rowToOperation);
}

export function listOperationsWithAge(staleDays: number): OperationLogAgeInfo[] {
  const db = getDb();
  const s = stmts(db);
  const now = Date.now();
  const rows = s.listWithAge.all() as Array<{ id: string; type: string; workspace: string; started_at: string }>;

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
  const db = getDb();
  const s = stmts(db);
  const result = s.deleteById.run(id);
  return result.changes > 0;
}

export function deleteOperationsForWorkspace(workspace: string): boolean {
  const db = getDb();
  const s = stmts(db);
  const result = s.deleteByWorkspace.run(workspace);
  return result.changes > 0;
}

export function listRecentCompletedOperations(limit: number = 20): OperationListItem[] {
  const db = getDb();
  const s = stmts(db);
  const rows = s.listRecentCompleted.all(limit) as OperationRow[];
  return rows.map(rowToListItem);
}

/** Filtered before the limit, so `limit` matching rows come back however many others are newer. */
export function listRecentFinishedOperations(limit: number = 50, filter: OperationListFilter = {}): OperationListItem[] {
  const db = getDb();
  const s = stmts(db);
  const rows = s.listRecentFinished.all({
    $limit: limit,
    $types: filter.types?.length ? JSON.stringify(filter.types) : null,
    $statuses: filter.statuses?.length ? JSON.stringify(filter.statuses) : null,
    $workspace: filter.workspace ?? null,
  }) as OperationRow[];
  return rows.map(rowToListItem);
}

export function listOperationTypes(): string[] {
  return (getDb().query("SELECT DISTINCT type FROM operations ORDER BY type").all() as { type: string }[]).map((r) => r.type);
}

/**
 * The newest operation of every workspace, running ones included — one row
 * each, which is what a caller asking "what happened here last?" needs.
 */
export function listLatestOperationPerWorkspace(): OperationListItem[] {
  const db = getDb();
  const s = stmts(db);
  const rows = s.listLatestPerWorkspace.all() as OperationRow[];
  return rows.map(rowToListItem);
}

export function listRecentOperationsByTypes(
  types: readonly string[],
  limit: number,
): OperationListItem[] {
  if (types.length === 0) return [];
  const db = getDb();
  const placeholders = types.map(() => "?").join(",");
  const stmt = db.prepare(
    `SELECT * FROM operations WHERE type IN (${placeholders}) ORDER BY started_at DESC LIMIT ?`,
  );
  const rows = stmt.all(...types, limit) as OperationRow[];
  return rows.map(rowToListItem);
}
