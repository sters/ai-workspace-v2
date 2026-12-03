import { beforeEach, describe, expect, it } from "bun:test";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import { listInboxReactions, setInboxReactions } from "@/lib/db/settings-lists";

describe("db/settings-lists", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("starts with the default reactions", () => {
    expect(listInboxReactions()).toEqual(["+1", "eyes", "ok_men"]);
  });

  it("keeps the reactions in the order given, each once", () => {
    setInboxReactions(["pray", "+1", "pray"]);
    expect(listInboxReactions()).toEqual(["pray", "+1"]);
    setInboxReactions([]);
    expect(listInboxReactions()).toEqual([]);
  });
});
