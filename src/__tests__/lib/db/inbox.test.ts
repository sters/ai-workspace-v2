import { beforeEach, describe, expect, it } from "bun:test";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import {
  addInboxEntry,
  closeWorkspaceInbox,
  countOpenInboxItems,
  deleteInboxEntry,
  getInboxItem,
  listInboxGaps,
  listInboxItems,
  markInboxEntriesInProgress,
  pruneInbox,
  recordInboxHeartbeat,
  rememberSlackThread,
  isSlackThreadOfMine,
  reopenFailedInboxEntries,
  resolveInboxItem,
  setInboxItemReasons,
  settleInboxEntries,
  startInboxReceiver,
  upsertInboxItem,
} from "@/lib/db/inbox";

const T0 = "2026-12-01T00:00:00.000Z";
const at = (hours: number) => new Date(Date.parse(T0) + hours * 3_600_000).toISOString();

function slackItem(section: "personal" | "thread" | "broadcast" = "personal", key = "C1:1.0") {
  return upsertInboxItem({ source: "slack", key, section, title: "#general", url: null, meta: { channel: "C1" } });
}

function entry(itemId: number, key: string, occurredAt = T0, state: "open" | "done" = "open") {
  return addInboxEntry(itemId, {
    key,
    author: "U2",
    authorName: "alice",
    body: `body ${key}`,
    url: null,
    occurredAt,
    state,
    settledBy: state === "done" ? "github" : null,
  });
}

describe("db/inbox", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("keeps an item's strongest section when a weaker one arrives later", () => {
    const id = slackItem("broadcast");
    expect(slackItem("personal")).toBe(id);
    slackItem("thread");
    expect(getInboxItem(id)!.section).toBe("personal");
  });

  it("records an entry once and derives the item's status from its entries and reasons", () => {
    const id = slackItem();
    expect(entry(id, "1.0")).toBe(true);
    expect(entry(id, "1.0")).toBe(false);
    expect(getInboxItem(id)!.status).toBe("open");

    settleInboxEntries(id, { settledBy: "reply" });
    expect(getInboxItem(id)!.status).toBe("done");

    setInboxItemReasons(id, [{ kind: "ci-failing", repoName: "widgets", since: T0 }]);
    expect(getInboxItem(id)!.status).toBe("open");
  });

  it("settles only the entries up to a given time, so a later message reopens the item", () => {
    const id = slackItem();
    entry(id, "1.0", at(0));
    entry(id, "2.0", at(2));
    settleInboxEntries(id, { settledBy: "reply", upTo: at(1) });
    const item = getInboxItem(id)!;
    expect(item.entries.map((e) => [e.key, e.state])).toEqual([
      ["1.0", "done"],
      ["2.0", "open"],
    ]);
    expect(item.status).toBe("open");
  });

  it("resolves an item: every open entry closes and its reasons are dismissed", () => {
    const id = slackItem();
    entry(id, "1.0");
    setInboxItemReasons(id, [{ kind: "ci-failing", repoName: "widgets", since: T0 }]);
    resolveInboxItem(id, "dismissed", new Date(at(1)));
    const item = getInboxItem(id)!;
    expect(item).toMatchObject({ status: "done", reasons: [], reasonsDismissedAt: at(1) });
    expect(item.entries[0]).toMatchObject({ state: "done", settledBy: "dismissed" });
  });

  it("counts the open items the list would show as open", () => {
    entry(slackItem("personal", "C1:1.0"), "a");
    entry(slackItem("personal", "C1:2.0"), "b", T0, "done");
    const taken = slackItem("personal", "C1:3.0");
    entry(taken, "c");
    markInboxEntriesInProgress(taken, ["c"], "op-1");
    const reasoned = slackItem("personal", "C1:4.0");
    setInboxItemReasons(reasoned, [{ kind: "ci-failing", repoName: "w", since: null }]);

    expect(
      listInboxItems({})
        .map((i) => i.key)
        .sort(),
    ).toEqual(["C1:1.0", "C1:3.0", "C1:4.0"]);
    expect(countOpenInboxItems()).toBe(listInboxItems({}).filter((i) => i.status === "open").length);
    expect(countOpenInboxItems()).toBe(2);
  });

  it("deletes an item whose last entry is deleted", () => {
    const id = slackItem();
    entry(id, "1.0");
    deleteInboxEntry(id, "1.0");
    expect(getInboxItem(id)).toBeNull();
  });

  it("puts entries in progress for an operation and reopens them if it failed", () => {
    const id = upsertInboxItem({
      source: "pr",
      key: "ws",
      section: "pr",
      workspace: "ws",
      title: "ws",
      url: null,
      meta: {},
    });
    addInboxEntry(id, {
      key: "https://x/1",
      author: "r",
      authorName: null,
      body: "",
      url: "https://x/1",
      occurredAt: T0,
      state: "open",
      settledBy: null,
    });
    addInboxEntry(id, {
      key: "https://x/2",
      author: "r",
      authorName: null,
      body: "",
      url: "https://x/2",
      occurredAt: T0,
      state: "open",
      settledBy: null,
    });
    markInboxEntriesInProgress(id, ["https://x/1"], "op-1");
    expect(getInboxItem(id)!.entries.map((e) => e.state)).toEqual(["in_progress", "open"]);

    reopenFailedInboxEntries((opId) => opId === "op-1");
    expect(getInboxItem(id)!.entries.map((e) => [e.state, e.operationId])).toEqual([
      ["open", null],
      ["open", null],
    ]);
  });

  it("lists by workspace, leaving closed items out unless asked", () => {
    const pr = upsertInboxItem({
      source: "pr",
      key: "ws",
      section: "pr",
      workspace: "ws",
      title: "ws",
      url: null,
      meta: {},
    });
    entry(pr, "a");
    const other = slackItem();
    entry(other, "1.0", T0, "done");
    expect(listInboxItems({ workspace: "ws" }).map((i) => i.id)).toEqual([pr]);
    expect(listInboxItems({}).map((i) => i.id)).toEqual([pr]);
    expect(
      listInboxItems({ includeDone: true })
        .map((i) => i.id)
        .sort(),
    ).toEqual([pr, other].sort());
  });

  it("closes a workspace's PR item on archive", () => {
    const pr = upsertInboxItem({
      source: "pr",
      key: "ws",
      section: "pr",
      workspace: "ws",
      title: "ws",
      url: null,
      meta: {},
    });
    entry(pr, "a");
    closeWorkspaceInbox("ws");
    expect(getInboxItem(pr)!.entries[0]).toMatchObject({ state: "done", settledBy: "archived" });
  });

  describe("pruneInbox", () => {
    it("auto-dismisses thread and broadcast entries open for three days, but never personal ones", () => {
      const thread = slackItem("thread", "C1:1.0");
      const personal = slackItem("personal", "C1:2.0");
      entry(thread, "1.0", at(0));
      entry(personal, "2.0", at(0));
      pruneInbox(new Date(at(73)));
      expect(getInboxItem(thread)!.entries[0]).toMatchObject({ state: "done", settledBy: "auto" });
      expect(getInboxItem(personal)!.entries[0].state).toBe("open");
    });

    it("clears the body of an entry closed over thirty days ago", () => {
      const id = slackItem();
      entry(id, "1.0");
      settleInboxEntries(id, { settledBy: "reply" }, new Date(at(0)));
      pruneInbox(new Date(at(24 * 31)));
      expect(getInboxItem(id)!.entries[0].body).toBe("");
    });
  });

  it("remembers the threads the person wrote in", () => {
    rememberSlackThread("C1", "1.0", T0);
    expect(isSlackThreadOfMine("C1", "1.0")).toBe(true);
    expect(isSlackThreadOfMine("C1", "2.0")).toBe(false);
  });

  it("records the time a receiver was down as a gap when it starts again", () => {
    startInboxReceiver("slack", new Date(at(0)));
    recordInboxHeartbeat("slack", new Date(at(1)));
    startInboxReceiver("slack", new Date(at(5)));
    expect(listInboxGaps("slack", new Date(at(0)))).toEqual([{ source: "slack", startedAt: at(1), endedAt: at(5) }]);

    recordInboxHeartbeat("slack", new Date(at(5)));
    startInboxReceiver("slack", new Date(Date.parse(at(5)) + 30_000));
    expect(listInboxGaps("slack", new Date(at(0)))).toHaveLength(1);
  });
});
