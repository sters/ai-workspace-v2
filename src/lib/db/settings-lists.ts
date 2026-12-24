/**
 * Lists a person curates on the Settings pages. Each is saved whole, in the
 * order shown, so a save is a replacement rather than per-row edits.
 */

import type { Opener } from "@/types/opener";
import { getDb } from "./connection";

/** Emoji names an inbox item offers to react with as the user and mark done. */
export function listInboxReactions(): string[] {
  return (getDb().query("SELECT name FROM inbox_reactions ORDER BY position").all() as { name: string }[]).map(
    (r) => r.name,
  );
}

export function setInboxReactions(names: string[]): void {
  const db = getDb();
  db.transaction(() => {
    db.query("DELETE FROM inbox_reactions").run();
    const insert = db.query("INSERT OR IGNORE INTO inbox_reactions (name, position) VALUES (?, ?)");
    names.forEach((name, i) => insert.run(name, i));
  })();
}

export function listOpeners(): Opener[] {
  return getDb().query("SELECT name, command FROM openers ORDER BY position").all() as Opener[];
}

export function setOpeners(openers: Opener[]): void {
  const db = getDb();
  db.transaction(() => {
    db.query("DELETE FROM openers").run();
    const insert = db.query("INSERT OR IGNORE INTO openers (name, command, position) VALUES (?, ?, ?)");
    openers.forEach((o, i) => insert.run(o.name, o.command, i));
  })();
}
