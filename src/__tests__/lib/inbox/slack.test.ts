import { beforeEach, describe, expect, it } from "bun:test";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import { findInboxItemId, getInboxItem, isSlackThreadOfMine, setInboxItemDraft } from "@/lib/db/inbox";
import { applySlackAction, classifySlackMessage, type SlackMessageEvent } from "@/lib/inbox/slack";
import { slackPermalink } from "@/lib/slack-server/inbox";

const ME = "UME";
const ctx = (over: Partial<Parameters<typeof classifySlackMessage>[1]> = {}) => ({
  me: ME,
  myGroups: new Set(["S1"]),
  broadcastMentions: false,
  isMyThread: () => false,
  ...over,
});
const msg = (over: Partial<SlackMessageEvent> = {}): SlackMessageEvent => ({
  type: "message",
  channel: "C1",
  channel_type: "channel",
  user: "U2",
  text: "hello",
  ts: "100.1",
  ...over,
});

describe("classifySlackMessage", () => {
  it("takes a mention of the person as personal, keyed by its thread", () => {
    expect(classifySlackMessage(msg({ text: `hey <@${ME}>`, thread_ts: "90.0" }), ctx())).toMatchObject({
      kind: "add",
      itemKey: "C1:90.0",
      section: "personal",
      threadTs: "90.0",
      entry: { key: "100.1", author: "U2", body: `hey <@${ME}>` },
    });
    expect(classifySlackMessage(msg({ text: `<@${ME}>` }), ctx())).toMatchObject({
      itemKey: "C1:100.1",
      threadTs: null,
    });
  });

  it("takes a DM or group DM as personal, one item per conversation", () => {
    for (const channel_type of ["im", "mpim"] as const) {
      expect(classifySlackMessage(msg({ channel: "D1", channel_type, thread_ts: "50.0" }), ctx())).toMatchObject({
        kind: "add",
        itemKey: "D1",
        section: "personal",
      });
    }
  });

  it("takes @here, @channel and a group the person is in as broadcast, but not another group", () => {
    for (const text of ["<!here>", "<!channel> deploy", "<!everyone>", "<!subteam^S1|@team> please"]) {
      expect(classifySlackMessage(msg({ text }), ctx({ broadcastMentions: true }))).toMatchObject({
        kind: "add",
        section: "broadcast",
      });
    }
    expect(classifySlackMessage(msg({ text: "<!subteam^S9|@other>" }), ctx({ broadcastMentions: true })).kind).toBe(
      "ignore",
    );
  });

  it("ignores @here, @channel and @everyone unless broadcast mentions are on, but still takes what else the message is", () => {
    for (const text of ["<!here>", "<!channel> deploy", "<!everyone>"]) {
      expect(classifySlackMessage(msg({ text }), ctx()).kind).toBe("ignore");
    }
    expect(classifySlackMessage(msg({ text: "<!here> <!subteam^S1|@team>" }), ctx())).toMatchObject({
      section: "broadcast",
    });
    expect(classifySlackMessage(msg({ text: `<!channel> <@${ME}>` }), ctx())).toMatchObject({ section: "personal" });
    const mine = ctx({ isMyThread: () => true });
    expect(classifySlackMessage(msg({ text: "<!here>", thread_ts: "90.0" }), mine)).toMatchObject({
      section: "thread",
    });
  });

  it("takes a reply in a thread the person wrote in, but not the thread's root or other threads", () => {
    const mine = ctx({ isMyThread: (c, t) => c === "C1" && t === "90.0" });
    expect(classifySlackMessage(msg({ thread_ts: "90.0" }), mine)).toMatchObject({
      kind: "add",
      itemKey: "C1:90.0",
      section: "thread",
    });
    expect(classifySlackMessage(msg({ ts: "90.0", thread_ts: "90.0" }), mine).kind).toBe("ignore");
    expect(classifySlackMessage(msg({ thread_ts: "80.0" }), mine).kind).toBe("ignore");
  });

  it("ignores everything else, bots included", () => {
    expect(classifySlackMessage(msg(), ctx()).kind).toBe("ignore");
    expect(classifySlackMessage(msg({ text: `<@${ME}>`, bot_id: "B1" }), ctx()).kind).toBe("ignore");
    expect(classifySlackMessage(msg({ text: `<@${ME}>`, subtype: "bot_message" }), ctx()).kind).toBe("ignore");
    expect(classifySlackMessage(msg({ text: `<@${ME}>`, subtype: "channel_join" }), ctx()).kind).toBe("ignore");
  });

  it("treats the person's own message as a reply that settles its conversation", () => {
    expect(classifySlackMessage(msg({ user: ME, thread_ts: "90.0", ts: "120.0" }), ctx())).toEqual({
      kind: "mine",
      channel: "C1",
      threadTs: "90.0",
      itemKey: "C1:90.0",
      ts: "120.0",
    });
    expect(
      classifySlackMessage(msg({ user: ME, channel: "D1", channel_type: "im", ts: "120.0" }), ctx()),
    ).toMatchObject({
      kind: "mine",
      itemKey: "D1",
      threadTs: "120.0",
    });
  });

  it("takes an edit that adds a mention, from the edited message", () => {
    const edited = msg({
      subtype: "message_changed",
      user: undefined,
      text: undefined,
      ts: "130.0",
      message: { user: "U2", text: `now <@${ME}>`, ts: "100.1", thread_ts: "90.0" },
    });
    expect(classifySlackMessage(edited, ctx())).toMatchObject({
      kind: "add",
      itemKey: "C1:90.0",
      entry: { key: "100.1", body: `now <@${ME}>` },
    });
  });

  it("removes a deleted message from its conversation", () => {
    const deleted = msg({
      subtype: "message_deleted",
      deleted_ts: "100.1",
      previous_message: { user: "U2", ts: "100.1", thread_ts: "90.0" },
    });
    expect(classifySlackMessage(deleted, ctx())).toEqual({ kind: "delete", itemKey: "C1:90.0", key: "100.1" });
  });
});

describe("applySlackAction", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  const details = {
    title: "#general",
    itemUrl: "https://acme.slack.com/archives/C1/p900",
    entryUrl: "https://acme.slack.com/archives/C1/p1001",
    authorName: "alice",
  };
  const add = (ts: string, text = `<@${ME}>`) => classifySlackMessage(msg({ ts, thread_ts: "90.0", text }), ctx());

  it("adds an entry, updates it on an edit, and settles it with the person's reply", () => {
    applySlackAction(add("100.1"), details);
    applySlackAction(add("100.1", `edited <@${ME}>`), details);
    const id = findInboxItemId("slack", "C1:90.0")!;
    expect(getInboxItem(id)).toMatchObject({
      title: "#general",
      url: details.itemUrl,
      meta: { channel: "C1", threadTs: "90.0" },
    });
    expect(getInboxItem(id)!.entries.map((e) => [e.body, e.authorName, e.state])).toEqual([
      [`edited <@${ME}>`, "alice", "open"],
    ]);

    applySlackAction(classifySlackMessage(msg({ user: ME, ts: "110.0", thread_ts: "90.0" }), ctx()), null);
    applySlackAction(add("120.0"), details);
    expect(getInboxItem(id)!.entries.map((e) => [e.key, e.state, e.settledBy])).toEqual([
      ["100.1", "done", "reply"],
      ["120.0", "open", null],
    ]);
    expect(isSlackThreadOfMine("C1", "90.0")).toBe(true);
  });

  it("replies to a DM where its latest message is, and drops a draft the person no longer needs", () => {
    const dm = (over: Partial<SlackMessageEvent>) =>
      applySlackAction(classifySlackMessage(msg({ channel: "D1", channel_type: "im", ...over }), ctx()), details);
    dm({ ts: "100.0", thread_ts: "50.0" });
    const id = findInboxItemId("slack", "D1")!;
    expect(getInboxItem(id)!.meta.threadTs).toBe("50.0");
    dm({ ts: "110.0" });
    expect(getInboxItem(id)!.meta.threadTs).toBeUndefined();

    setInboxItemDraft(id, "on it", "op-1");
    dm({ ts: "120.0", user: ME });
    expect(getInboxItem(id)).toMatchObject({ draft: null, draftOperationId: null });
  });

  it("removes a deleted message and the item it emptied", () => {
    applySlackAction(add("100.1"), details);
    applySlackAction({ kind: "delete", itemKey: "C1:90.0", key: "100.1" }, null);
    expect(findInboxItemId("slack", "C1:90.0")).toBeNull();
  });
});

describe("slackPermalink", () => {
  it("links a message, and a reply with its thread", () => {
    expect(slackPermalink("https://acme.slack.com/", "C1", "1700000000.123456")).toBe(
      "https://acme.slack.com/archives/C1/p1700000000123456",
    );
    expect(slackPermalink("https://acme.slack.com", "C1", "2.000001", "1.000001")).toBe(
      "https://acme.slack.com/archives/C1/p2000001?thread_ts=1.000001&cid=C1",
    );
  });
});
