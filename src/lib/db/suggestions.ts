import { getDb } from "./connection";
import type { WorkspaceSuggestion } from "@/types/suggestion";

interface SuggestionRow {
  id: string;
  source_workspace: string;
  source_operation_id: string;
  target_repository: string;
  title: string;
  description: string;
  dismissed: number;
  created_at: string;
}

function rowToDomain(row: SuggestionRow): WorkspaceSuggestion {
  return {
    id: row.id,
    sourceWorkspace: row.source_workspace,
    sourceOperationId: row.source_operation_id,
    targetRepository: row.target_repository,
    title: row.title,
    description: row.description,
    dismissed: row.dismissed === 1,
    createdAt: row.created_at,
  };
}

export function insertSuggestion(s: {
  id: string;
  sourceWorkspace: string;
  sourceOperationId: string;
  targetRepository: string;
  title: string;
  description: string;
}): void {
  getDb()
    .query(
      `
      INSERT INTO workspace_suggestions (id, source_workspace, source_operation_id, target_repository, title, description)
      VALUES ($id, $sourceWorkspace, $sourceOperationId, $targetRepository, $title, $description)
    `,
    )
    .run({
      $id: s.id,
      $sourceWorkspace: s.sourceWorkspace,
      $sourceOperationId: s.sourceOperationId,
      $targetRepository: s.targetRepository,
      $title: s.title,
      $description: s.description,
    });
}

export function listActiveSuggestions(): WorkspaceSuggestion[] {
  const rows = getDb()
    .query("SELECT * FROM workspace_suggestions WHERE dismissed = 0 ORDER BY created_at DESC")
    .all() as SuggestionRow[];
  return rows.map(rowToDomain);
}

export function dismissSuggestion(id: string): boolean {
  const result = getDb().query("UPDATE workspace_suggestions SET dismissed = 1 WHERE id = ?").run(id);
  return result.changes > 0;
}
