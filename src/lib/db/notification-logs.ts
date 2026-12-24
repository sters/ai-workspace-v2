import { getDb } from "./connection";

interface NotificationLogRow {
  id: number;
  title: string;
  body: string;
  tag: string;
  url: string;
  endpoint: string;
  success: number;
  error_message: string | null;
  created_at: string;
}

export interface NotificationLog {
  id: number;
  title: string;
  body: string;
  tag: string;
  url: string;
  endpoint: string;
  success: boolean;
  errorMessage: string | null;
  createdAt: string;
}

export function insertNotificationLog(entry: {
  title: string;
  body: string;
  tag: string;
  url: string;
  endpoint: string;
  success: boolean;
  errorMessage?: string | null;
}): void {
  getDb()
    .query(
      `
      INSERT INTO notification_logs (title, body, tag, url, endpoint, success, error_message)
      VALUES ($title, $body, $tag, $url, $endpoint, $success, $errorMessage)
    `,
    )
    .run({
      $title: entry.title,
      $body: entry.body,
      $tag: entry.tag,
      $url: entry.url,
      $endpoint: entry.endpoint,
      $success: entry.success ? 1 : 0,
      $errorMessage: entry.errorMessage ?? null,
    });
}

export function getNotificationLogs(limit = 50, offset = 0): { logs: NotificationLog[]; total: number } {
  const rows = getDb()
    .query(
      "SELECT id, title, body, tag, url, endpoint, success, error_message, created_at FROM notification_logs ORDER BY created_at DESC LIMIT $limit OFFSET $offset",
    )
    .all({ $limit: limit, $offset: offset }) as NotificationLogRow[];
  const { total } = getDb().query("SELECT COUNT(*) as total FROM notification_logs").get() as { total: number };
  return {
    logs: rows.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      tag: row.tag,
      url: row.url,
      endpoint: row.endpoint,
      success: row.success === 1,
      errorMessage: row.error_message,
      createdAt: row.created_at,
    })),
    total,
  };
}
