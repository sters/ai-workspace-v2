import { describe, expect, it, beforeEach } from "bun:test";
import { getDb, _resetDb, _setDbPath } from "@/lib/db";
import { getLatestChatCliSession, setLatestChatCliSession } from "@/lib/db/chat-sessions";

describe("db/chat-sessions latest CLI session", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("keeps the newest CLI session per workspace", () => {
    setLatestChatCliSession("ws-a", "cli-1", "task-chat");
    setLatestChatCliSession("ws-a", "cli-2", "chat");
    setLatestChatCliSession("ws-b", "cli-3", "chat");

    expect(getLatestChatCliSession("ws-a")).toEqual({ cliSessionId: "cli-2", agentName: "chat" });
    expect(getLatestChatCliSession("ws-b")).toEqual({ cliSessionId: "cli-3", agentName: "chat" });
    expect(getLatestChatCliSession("ws-c")).toBeNull();
  });

  it("survives the reset that a restart's startup does to live sessions", async () => {
    const { markAllSessionsExited } = await import("@/lib/db/chat-sessions");
    setLatestChatCliSession("ws-a", "cli-1", "chat");
    markAllSessionsExited();
    expect(getLatestChatCliSession("ws-a")?.cliSessionId).toBe("cli-1");
  });
});
