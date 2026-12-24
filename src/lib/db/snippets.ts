import { getDb } from "./connection";
import type { Snippet, SnippetKind } from "@/types/snippet";

const GET_SQL = "SELECT * FROM snippets WHERE id = ?";

interface SnippetRow {
  id: number;
  kind: SnippetKind;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}

function rowToDomain(row: SnippetRow): Snippet {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function insertSnippet(s: { title: string; content: string; kind?: SnippetKind }): Snippet {
  const result = getDb()
    .query(
      `
      INSERT INTO snippets (title, content, kind)
      VALUES ($title, $content, $kind)
    `,
    )
    .run({ $title: s.title, $content: s.content, $kind: s.kind ?? "init" });
  const row = getDb().query(GET_SQL).get(Number(result.lastInsertRowid)) as SnippetRow;
  return rowToDomain(row);
}

export function updateSnippet(id: number, s: { title: string; content: string }): Snippet | null {
  const result = getDb()
    .query(
      `
      UPDATE snippets
      SET title = $title, content = $content, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = $id
    `,
    )
    .run({ $id: id, $title: s.title, $content: s.content });
  if (result.changes === 0) return null;
  const row = getDb().query(GET_SQL).get(id) as SnippetRow | null;
  return row ? rowToDomain(row) : null;
}

export function deleteSnippet(id: number): boolean {
  const result = getDb().query("DELETE FROM snippets WHERE id = ?").run(id);
  return result.changes > 0;
}

export function listSnippets(kind: SnippetKind = "init"): Snippet[] {
  const rows = getDb()
    .query("SELECT * FROM snippets WHERE kind = ? ORDER BY updated_at DESC, id DESC")
    .all(kind) as SnippetRow[];
  return rows.map(rowToDomain);
}
