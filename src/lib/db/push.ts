import { getDb } from "./connection";

interface PushRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export function addPushSubscription(sub: { endpoint: string; keys: { p256dh: string; auth: string } }): void {
  getDb()
    .query(
      `
      INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth)
      VALUES ($endpoint, $p256dh, $auth)
    `,
    )
    .run({
      $endpoint: sub.endpoint,
      $p256dh: sub.keys.p256dh,
      $auth: sub.keys.auth,
    });
}

export function removePushSubscription(endpoint: string): boolean {
  const result = getDb().query("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
  return result.changes > 0;
}

export function getAllPushSubscriptions(): Array<{
  endpoint: string;
  keys: { p256dh: string; auth: string };
}> {
  const rows = getDb().query("SELECT endpoint, p256dh, auth FROM push_subscriptions").all() as PushRow[];
  return rows.map((row) => ({
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  }));
}
