import { getDb } from "./connection";

/**
 * Persistence for the Slack conversation feature's `thread_key → Claude CLI
 * session_id` mapping. Persisting to SQLite (rather than an in-memory Map) lets
 * a thread's conversation survive a slack-server restart, since the CLI session
 * itself lives on disk under `~/.claude`.
 *
 * `now` is injected (rather than read from the clock) so eviction and expiry
 * are unit-testable.
 */

// Expired = idle strictly longer than the TTL: last_active < now - ttl.
const PRUNE_EXPIRED_SQL = "DELETE FROM slack_conversation_sessions WHERE last_active < ?";

/** How long a thread's session is kept before it is considered stale. */
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
/** Cap on tracked threads to bound the table; oldest is evicted past this. */
export const MAX_SESSIONS = 200;

/** Return the live session id for a thread, or undefined if absent/expired. */
export function getSession(threadKey: string, now: number, ttlMs: number = SESSION_TTL_MS): string | undefined {
  getDb()
    .query(PRUNE_EXPIRED_SQL)
    .run(now - ttlMs);
  const row = getDb()
    .query("SELECT session_id FROM slack_conversation_sessions WHERE thread_key = ?")
    .get(threadKey) as { session_id: string } | null;
  return row?.session_id;
}

/** Record (or refresh) the session id for a thread. */
export function setSession(
  threadKey: string,
  sessionId: string,
  now: number,
  ttlMs: number = SESSION_TTL_MS,
  maxEntries: number = MAX_SESSIONS,
): void {
  getDb()
    .query(PRUNE_EXPIRED_SQL)
    .run(now - ttlMs);
  getDb()
    .query(
      `
      INSERT INTO slack_conversation_sessions (thread_key, session_id, last_active)
      VALUES ($thread_key, $session_id, $last_active)
      ON CONFLICT(thread_key) DO UPDATE SET
        session_id = excluded.session_id,
        last_active = excluded.last_active
    `,
    )
    .run({
      $thread_key: threadKey,
      $session_id: sessionId,
      $last_active: now,
    });
  const { n } = getDb().query("SELECT COUNT(*) AS n FROM slack_conversation_sessions").get() as { n: number };
  // Drop the `?` oldest rows (smallest last_active) to get back under cap.
  if (n > maxEntries)
    getDb()
      .query(
        `
      DELETE FROM slack_conversation_sessions
      WHERE thread_key IN (
        SELECT thread_key FROM slack_conversation_sessions
        ORDER BY last_active ASC
        LIMIT ?
      )
    `,
      )
      .run(n - maxEntries);
}

/** Remove a thread's session mapping. Idempotent. */
export function deleteSession(threadKey: string): void {
  getDb().query("DELETE FROM slack_conversation_sessions WHERE thread_key = ?").run(threadKey);
}
