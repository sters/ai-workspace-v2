import { getDb } from "./connection";

/**
 * Which workspace a Slack thread works in, keyed like the conversation
 * sessions (`thread_ts ?? ts`). Kept apart from `slack_conversation_sessions`
 * and given no TTL: a session expires after a couple of idle hours, and the
 * thread still belongs to its workspace when it is picked up again.
 *
 * `turn_started_at` is set while the Slack bot runs a turn of the thread's
 * conversation, so the WebUI chat does not resume the same CLI session under
 * it. It lives here rather than on the session row because a thread's first
 * turn has no session yet.
 */

const SET_TURN_SQL = "UPDATE slack_thread_workspaces SET turn_started_at = $at WHERE thread_key = $thread_key";

/** `permalink` links to the thread in Slack, for the WebUI to point back at it. */
export function bindThreadWorkspace(threadKey: string, workspace: string, permalink?: string): void {
  getDb()
    .query(
      `
      INSERT INTO slack_thread_workspaces (thread_key, workspace, permalink)
      VALUES ($thread_key, $workspace, $permalink)
      ON CONFLICT(thread_key) DO UPDATE SET
        workspace = excluded.workspace,
        permalink = excluded.permalink,
        created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        turn_started_at = NULL
    `,
    )
    .run({ $thread_key: threadKey, $workspace: workspace, $permalink: permalink ?? null });
}

export function getThreadWorkspace(threadKey: string): string | undefined {
  const row = getDb().query("SELECT workspace FROM slack_thread_workspaces WHERE thread_key = ?").get(threadKey) as {
    workspace: string;
  } | null;
  return row?.workspace;
}

/** The thread most recently bound to `workspace`. */
export function findWorkspaceThread(workspace: string): { threadKey: string; permalink?: string } | undefined {
  const row = getDb()
    .query(
      "SELECT thread_key, permalink FROM slack_thread_workspaces WHERE workspace = ? ORDER BY created_at DESC LIMIT 1",
    )
    .get(workspace) as { thread_key: string; permalink: string | null } | null;
  if (!row) return undefined;
  return { threadKey: row.thread_key, ...(row.permalink && { permalink: row.permalink }) };
}

export function startThreadTurn(threadKey: string, now: number): void {
  getDb().query(SET_TURN_SQL).run({ $thread_key: threadKey, $at: now });
}

export function endThreadTurn(threadKey: string): void {
  getDb().query(SET_TURN_SQL).run({ $thread_key: threadKey, $at: null });
}

/** When the thread's running turn started; undefined when none is running. */
export function getThreadTurnStartedAt(threadKey: string): number | undefined {
  const row = getDb()
    .query("SELECT turn_started_at FROM slack_thread_workspaces WHERE thread_key = ?")
    .get(threadKey) as { turn_started_at: number | null } | null;
  return row?.turn_started_at ?? undefined;
}
