import { Database } from "bun:sqlite";
import path from "node:path";
import fs from "node:fs";
import { runMigrations } from "./migrations";
import { getWorkspaceDbPath } from "@/lib/config/workspace-dir";
import { getResolvedWorkspaceRoot } from "@/lib/config/resolver";

let instance: Database | null = null;
let dbPathOverride: string | undefined;

// `db.query()` keeps this many compiled statements; the modules here use more than the default 20.
Database.MAX_QUERY_CACHE_SIZE = 200;

/**
 * Get the SQLite database singleton.
 * Creates the database and runs migrations on first call.
 */
export function getDb(): Database {
  if (instance) {
    return instance;
  }

  const dbPath = dbPathOverride ?? getWorkspaceDbPath(getResolvedWorkspaceRoot());

  // Ensure the directory exists for file-based databases
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(dbPath);

  // Enable WAL mode for better concurrent read/write performance
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");

  runMigrations(db);

  instance = db;

  // Auto-migrate legacy JSONL files on first startup (lazy import to avoid circular deps)
  if (dbPath !== ":memory:") {
    import("./migrate-jsonl")
      .then(({ migrateJsonlToSqlite }) => migrateJsonlToSqlite())
      .catch((err: unknown) => {
        // migrate-jsonl may not be available in all environments
        if (!(err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND")) {
          console.warn("[db] JSONL migration failed:", err);
        }
      });
  }

  return db;
}

/** Close and reset the database singleton. For testing only. */
export function _resetDb(): void {
  if (instance) {
    instance.close();
    instance = null;
  }
}

/** Override the database file path. For testing only. Call before first getDb(). */
export function _setDbPath(p: string): void {
  dbPathOverride = p;
}
