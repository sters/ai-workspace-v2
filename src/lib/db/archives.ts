import { getDb } from "./connection";

export function archiveWorkspace(name: string): void {
  getDb().query("INSERT OR IGNORE INTO workspace_archives (name) VALUES (?)").run(name);
}

export function unarchiveWorkspace(name: string): void {
  getDb().query("DELETE FROM workspace_archives WHERE name = ?").run(name);
}

export function isWorkspaceArchived(name: string): boolean {
  return getDb().query("SELECT 1 FROM workspace_archives WHERE name = ?").get(name) != null;
}

export interface ArchivedWorkspace {
  name: string;
  archivedAt: string;
}

export function listArchivedWorkspaces(): ArchivedWorkspace[] {
  const rows = getDb().query("SELECT name, archived_at FROM workspace_archives ORDER BY archived_at DESC").all() as {
    name: string;
    archived_at: string;
  }[];
  return rows.map((r) => ({ name: r.name, archivedAt: r.archived_at }));
}

/** Returns a Set of archived workspace names for efficient lookup during listing. */
export function getArchivedNameSet(): Set<string> {
  const rows = getDb().query("SELECT name FROM workspace_archives").all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}
