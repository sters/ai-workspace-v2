import { beforeEach, describe, expect, it, vi } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetConfig, _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import { addInboxEntry, getInboxItem, setInboxItemDraft, upsertInboxItem } from "@/lib/db/inbox";
import { parseInboxDraft } from "@/lib/pipelines/draft-inbox-reply";

const postSlackReply = vi.hoisted(() => vi.fn());
const addSlackReaction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inbox/slack-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/slack-api")>()),
  postSlackReply,
  addSlackReaction,
}));

const { GET } = await import("@/app/api/inbox/route");
const { POST: resolve } = await import("@/app/api/inbox/resolve/route");
const { POST: reply } = await import("@/app/api/inbox/reply/route");
const { POST: react } = await import("@/app/api/inbox/react/route");
const reactions = await import("@/app/api/inbox/reactions/route");

function post(handler: (r: Request) => Promise<Response>, payload: unknown) {
  return handler(new Request("http://localhost/", { method: "POST", body: JSON.stringify(payload) }));
}
const list = async (query = "") => await (await GET(new Request(`http://localhost/api/inbox${query}`))).json();

function slackItem() {
  const id = upsertInboxItem({
    source: "slack",
    key: "C1:100.0",
    section: "personal",
    title: "#general",
    url: null,
    meta: { channel: "C1", channelType: "channel" },
  });
  addInboxEntry(id, {
    key: "100.0",
    author: "U2",
    authorName: "alice",
    body: "can you look?",
    url: null,
    occurredAt: new Date(100_000).toISOString(),
    state: "open",
    settledBy: null,
  });
  addInboxEntry(id, {
    key: "300.0",
    author: "U2",
    authorName: "alice",
    body: "and this",
    url: null,
    occurredAt: new Date(300_000).toISOString(),
    state: "open",
    settledBy: null,
  });
  return id;
}

describe("/api/inbox", () => {
  beforeEach(() => {
    _resetDb();
    _resetConfig();
    _resetWorkspaceRoot();
    setWorkspaceRoot(fs.mkdtempSync(path.join(os.tmpdir(), "aiw-inbox-api-")));
    _setDbPath(":memory:");
    getDb();
    postSlackReply.mockReset();
    addSlackReaction.mockReset();
  });

  it("lists open items, and closed ones only when asked", async () => {
    const id = slackItem();
    expect((await list()).items.map((i: { id: number }) => i.id)).toEqual([id]);

    expect((await post(resolve, { itemId: id, as: "dismissed" })).status).toBe(200);
    expect((await list()).items).toEqual([]);
    expect((await list("?includeDone=1")).items[0]).toMatchObject({ id, status: "done" });
    expect((await post(resolve, { itemId: 999, as: "done" })).status).toBe(404);
  });

  it("posts a reply as the person, settling what came before it and clearing the draft", async () => {
    const id = slackItem();
    setInboxItemDraft(id, "on it", null);
    postSlackReply.mockResolvedValue({ ok: true, ts: "200.0" });

    expect((await post(reply, { itemId: id, text: "on it" })).status).toBe(200);
    expect(postSlackReply.mock.calls[0][1]).toBe("on it");
    const item = getInboxItem(id)!;
    expect(item.entries.map((e) => e.state)).toEqual(["done", "open"]);
    expect(item.draft).toBeNull();
  });

  it("reports a reply Slack refused and changes nothing", async () => {
    const id = slackItem();
    postSlackReply.mockResolvedValue({ ok: false, error: "not_in_channel" });
    const res = await post(reply, { itemId: id, text: "on it" });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("not_in_channel");
    expect(getInboxItem(id)!.status).toBe("open");
  });

  it("reacts to the latest message and settles the item, only with a configured reaction", async () => {
    const id = slackItem();
    addSlackReaction.mockResolvedValue({ ok: true });

    expect((await post(react, { itemId: id, reaction: "tada" })).status).toBe(400);
    expect((await list()).slack.reactions).toEqual(["+1", "eyes", "ok_men"]);
    expect(addSlackReaction).not.toHaveBeenCalled();

    expect((await post(react, { itemId: id, reaction: "eyes" })).status).toBe(200);
    expect(addSlackReaction.mock.calls[0].slice(1, 3)).toEqual(["300.0", "eyes"]);
    expect(getInboxItem(id)!.status).toBe("done");
  });

  it("reports a reaction Slack refused and changes nothing", async () => {
    const id = slackItem();
    addSlackReaction.mockResolvedValue({ ok: false, error: "missing_scope" });
    const res = await post(react, { itemId: id, reaction: "eyes" });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("missing_scope");
    expect(getInboxItem(id)!.status).toBe("open");
  });
});

describe("/api/inbox/reactions", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("replaces the list, trimming colons and refusing a name Slack cannot have", async () => {
    const put = (names: unknown) =>
      reactions.PUT(new Request("http://localhost/", { method: "PUT", body: JSON.stringify({ reactions: names }) }));
    expect((await put([":tada:", " pray "])).status).toBe(200);
    expect((await (await reactions.GET()).json()).reactions).toEqual(["tada", "pray"]);
    expect((await put(["two words"])).status).toBe(400);
    expect((await (await reactions.GET()).json()).reactions).toEqual(["tada", "pray"]);
  });
});

describe("parseInboxDraft", () => {
  it("takes the draft, and nothing from an empty or unreadable answer", () => {
    expect(parseInboxDraft(JSON.stringify({ draft: " Looking now. " }))).toBe("Looking now.");
    expect(parseInboxDraft(JSON.stringify({ draft: "  " }))).toBeNull();
    expect(parseInboxDraft("not json")).toBeNull();
  });
});
