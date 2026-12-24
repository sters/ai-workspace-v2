import { getDb } from "./connection";

export interface PendingNotification {
  operationId: string;
  channel: string;
  threadTs: string;
  /** The thread's status message, edited in place as the run progresses. */
  messageTs?: string;
  /** First part of the status message, kept above the changing status line. Unset until the workspace is known. */
  statusHeader?: string;
}

export interface ReadyNotification extends PendingNotification {
  status: "completed" | "failed";
  /** The operation's workspace, `""` when it never got one. */
  workspace: string;
}

export interface UnannouncedWorkspace {
  operationId: string;
  channel: string;
  threadTs: string;
  messageTs: string;
  workspace: string;
}

/** Insert (or replace) a pending notification mapping. */
export function addPendingNotification(p: PendingNotification): void {
  // Re-dispatching the same operation overwrites the channel/thread mapping.
  getDb()
    .query(
      `
      INSERT INTO slack_pending_notifications (operation_id, channel, thread_ts, message_ts, status_header)
      VALUES ($operation_id, $channel, $thread_ts, $message_ts, $status_header)
      ON CONFLICT(operation_id) DO UPDATE SET
        channel = excluded.channel,
        thread_ts = excluded.thread_ts,
        message_ts = excluded.message_ts,
        status_header = excluded.status_header,
        created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    `,
    )
    .run({
      $operation_id: p.operationId,
      $channel: p.channel,
      $thread_ts: p.threadTs,
      $message_ts: p.messageTs ?? null,
      $status_header: p.statusHeader ?? null,
    });
}

/**
 * Return all pending notifications whose operation has reached `completed` or
 * `failed`. Ordered by insertion time so older mentions are processed first.
 */
export function listReadyNotifications(): ReadyNotification[] {
  // Join with operations and only return rows whose operation has finished.
  const rows = getDb()
    .query(
      `
      SELECT sp.operation_id, sp.channel, sp.thread_ts, sp.message_ts, sp.status_header, op.status, op.workspace
      FROM slack_pending_notifications sp
      JOIN operations op ON op.id = sp.operation_id
      WHERE op.status IN ('completed', 'failed')
      ORDER BY sp.created_at ASC
    `,
    )
    .all() as Array<{
    operation_id: string;
    channel: string;
    thread_ts: string;
    message_ts: string | null;
    status_header: string | null;
    status: string;
    workspace: string;
  }>;
  return rows.map((r) => ({
    operationId: r.operation_id,
    channel: r.channel,
    threadTs: r.thread_ts,
    ...(r.message_ts !== null && { messageTs: r.message_ts }),
    ...(r.status_header !== null && { statusHeader: r.status_header }),
    status: r.status as "completed" | "failed",
    workspace: r.workspace,
  }));
}

/**
 * Running operations that have a status message and now a workspace, but whose
 * message does not say so yet. Setting the header with {@link setStatusHeader}
 * takes a row off this list.
 */
export function listUnannouncedWorkspaces(): UnannouncedWorkspace[] {
  const rows = getDb()
    .query(
      `
      SELECT sp.operation_id, sp.channel, sp.thread_ts, sp.message_ts, op.workspace
      FROM slack_pending_notifications sp
      JOIN operations op ON op.id = sp.operation_id
      WHERE op.status = 'running'
        AND op.workspace != ''
        AND sp.message_ts IS NOT NULL
        AND sp.status_header IS NULL
      ORDER BY sp.created_at ASC
    `,
    )
    .all() as Array<{
    operation_id: string;
    channel: string;
    thread_ts: string;
    message_ts: string;
    workspace: string;
  }>;
  return rows.map((r) => ({
    operationId: r.operation_id,
    channel: r.channel,
    threadTs: r.thread_ts,
    messageTs: r.message_ts,
    workspace: r.workspace,
  }));
}

export function setStatusHeader(operationId: string, header: string): void {
  getDb()
    .query("UPDATE slack_pending_notifications SET status_header = $status_header WHERE operation_id = $operation_id")
    .run({ $operation_id: operationId, $status_header: header });
}

/** Remove a pending notification. Idempotent. */
export function deleteNotification(operationId: string): void {
  getDb().query("DELETE FROM slack_pending_notifications WHERE operation_id = ?").run(operationId);
}
