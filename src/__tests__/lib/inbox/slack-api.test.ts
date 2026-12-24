import { describe, it, expect, vi } from "bun:test";
import type { InboxItem } from "@/types/inbox";

function platformError(data: Record<string, unknown>) {
  return Object.assign(new Error(`An API error occurred: ${String(data.error)}`), {
    code: "slack_webapi_platform_error",
    data: { ok: false, ...data },
  });
}

let failWith: Error | null = null;
vi.mock("@slack/web-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@slack/web-api")>()),
  WebClient: class {
    reactions = {
      add: async () => {
        if (failWith) throw failWith;
        return { ok: true };
      },
    };
    chat = {
      postMessage: async () => {
        if (failWith) throw failWith;
        return { ok: true, ts: "1.2" };
      },
    };
  },
}));

const { addSlackReaction, postSlackReply } = await import("@/lib/inbox/slack-api");

const item = { key: "C1:1.0", meta: { channel: "C1", channelType: "channel" }, entries: [] } as unknown as InboxItem;

describe("Slack errors from the inbox", () => {
  it("names the scope the user token lacks", async () => {
    failWith = platformError({ error: "missing_scope", needed: "reactions:write", provided: "chat:write" });
    expect(await addSlackReaction(item, "1.0", "eyes", "xoxp-t")).toEqual({
      ok: false,
      error: "missing_scope: add the user token scope reactions:write in the Slack app and reinstall it",
    });
    expect(await postSlackReply(item, "hi", "xoxp-t")).toEqual({
      ok: false,
      error: "missing_scope: add the user token scope reactions:write in the Slack app and reinstall it",
    });
  });

  it("returns other Slack error codes as they are", async () => {
    failWith = platformError({ error: "channel_not_found" });
    expect(await addSlackReaction(item, "1.0", "eyes", "xoxp-t")).toEqual({ ok: false, error: "channel_not_found" });
    expect(await postSlackReply(item, "hi", "xoxp-t")).toEqual({ ok: false, error: "channel_not_found" });
  });
});
