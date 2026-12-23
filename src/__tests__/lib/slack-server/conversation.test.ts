import { describe, expect, it, beforeEach, vi } from "bun:test";
import { advanceTimersByTimeAsync } from "@/__tests__/helpers/mocks";

const runClaudeMock = vi.fn();
const getConfigMock = vi.fn();
const ensureMemoryMock = vi.fn();
const summarizeMock = vi.fn();
const ensurePromptMock = vi.fn((agent: string) => `/ws/prompts/${agent}.md`);

vi.mock("@/lib/claude", () => ({
  runClaude: (...args: unknown[]) => runClaudeMock(...args),
}));
vi.mock("@/lib/config", () => ({
  getConfig: () => getConfigMock(),
  getResolvedWorkspaceRoot: () => "/ws",
}));
vi.mock("@/lib/workspace/prompts", () => ({
  ensureGlobalSystemPrompt: (agent: string) => ensurePromptMock(agent),
}));
vi.mock("@/lib/slack-server/memory-db", () => ({
  ensureSlackMemoryDb: (...args: unknown[]) => ensureMemoryMock(...args),
}));
vi.mock("@/lib/slack-server/progress-summary", () => ({
  summarizeProgress: (...args: unknown[]) => summarizeMock(...args),
}));

import { getDb, _resetDb, _setDbPath } from "@/lib/db";
import { setSession, getSession } from "@/lib/db/slack-sessions";
import { getEvents, listOperations } from "@/lib/db";
import { converse } from "@/lib/slack-server/conversation";

interface FakeEvent {
  type: string;
  data?: string;
  timestamp?: string;
}

/** A stub ClaudeProcess that replays scripted events when onEvent is attached. */
function fakeProc(opts: {
  sessionId?: string;
  resultText?: string;
  assistantText?: string;
  events: FakeEvent[];
}) {
  return {
    id: "slack-chat",
    onEvent: (handler: (e: FakeEvent) => void) => {
      for (const e of opts.events) handler(e);
    },
    getSessionId: () => opts.sessionId ?? null,
    getResultText: () => opts.resultText,
    getAssistantText: () => opts.assistantText ?? "",
    kill: () => {},
    submitAnswer: () => false,
  };
}

const complete = (exitCode = 0): FakeEvent => ({
  type: "complete",
  data: JSON.stringify({ exitCode }),
  timestamp: "2026-12-04T00:00:01.000Z",
});
const output = (data: string): FakeEvent => ({ type: "output", data, timestamp: "2026-12-04T00:00:00.000Z" });

const staleSession = output(JSON.stringify({ type: "result", is_error: true, errors: ["No conversation found with session ID: old-sess"] }));

function lastPrompt(): string {
  return runClaudeMock.mock.calls.at(-1)![1] as string;
}
function callResume(i: number): string | undefined {
  return (runClaudeMock.mock.calls[i][2] as { resumeSessionId?: string }).resumeSessionId;
}

describe("converse", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
    runClaudeMock.mockReset();
    ensureMemoryMock.mockReset();
    ensureMemoryMock.mockReturnValue("/ws/.ai-workspace/slack-memory.sqlite");
    summarizeMock.mockReset();
    summarizeMock.mockResolvedValue("a summary");
    getConfigMock.mockReturnValue({
      slack: {
        memoryEnabled: true,
        chatModel: "sonnet",
        chatEffort: "medium",
        chatHeartbeatMs: 3 * 60 * 1000,
        chatMaxTurnMs: 18 * 60 * 1000,
        chatProgressModel: "haiku",
      },
    });
  });

  it("runs a first turn without resume and persists the session id", async () => {
    runClaudeMock.mockReturnValue(
      fakeProc({ sessionId: "sess-1", resultText: "hello!", events: [complete(0)] }),
    );

    const reply = await converse("thread-1", "hi", { userId: "U1" });

    expect(reply).toBe("hello!");
    expect(callResume(0)).toBeUndefined();
    expect(getSession("thread-1", Date.now())).toBe("sess-1");
  });

  it("folds per-user memory into the first-turn prompt when enabled", async () => {
    runClaudeMock.mockReturnValue(
      fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }),
    );

    await converse("t", "hi", { userId: "U9" });

    expect(ensureMemoryMock).toHaveBeenCalledWith("/ws");
    expect(lastPrompt()).toContain("Your memory about this user");
    expect(lastPrompt()).toContain("U9");
  });

  it("omits memory when memoryEnabled is false", async () => {
    getConfigMock.mockReturnValue({
      slack: {
        memoryEnabled: false,
        chatModel: null,
        chatEffort: null,
        chatHeartbeatMs: 3 * 60 * 1000,
        chatMaxTurnMs: 18 * 60 * 1000,
        chatProgressModel: "haiku",
      },
    });
    runClaudeMock.mockReturnValue(
      fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }),
    );

    await converse("t", "hi", { userId: "U9" });

    expect(ensureMemoryMock).not.toHaveBeenCalled();
    expect(lastPrompt()).not.toContain("Your memory about this user");
  });

  it("omits memory when the user id is unknown", async () => {
    runClaudeMock.mockReturnValue(
      fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }),
    );

    await converse("t", "hi", {});

    expect(ensureMemoryMock).not.toHaveBeenCalled();
    expect(lastPrompt()).not.toContain("Your memory about this user");
  });

  it("points the first turn at this thread's scratch directory", async () => {
    runClaudeMock.mockReturnValue(
      fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }),
    );

    await converse("1712345678.123456", "keep a note", { userId: "U9" });

    expect(lastPrompt()).toContain("/ws/.ai-workspace/slack-scratch/1712345678.123456");
  });

  it("does not repeat the scratch directory on resume turns", async () => {
    setSession("t-resume", "sess", Date.now());
    runClaudeMock.mockReturnValue(
      fakeProc({ sessionId: "sess", resultText: "ok", events: [complete(0)] }),
    );

    await converse("t-resume", "and again", { userId: "U9" });

    expect(lastPrompt()).toBe("and again");
  });

  it("retries fresh when a resumed session fails (stale session id)", async () => {
    setSession("thread-1", "old-sess", Date.now());
    runClaudeMock
      .mockReturnValueOnce(fakeProc({ resultText: undefined, events: [staleSession, complete(1)] }))
      .mockReturnValueOnce(
        fakeProc({ sessionId: "new-sess", resultText: "recovered", events: [complete(0)] }),
      );

    const reply = await converse("thread-1", "hi", { userId: "U1", fetchThreadContext: async () => "@U2: earlier talk" });

    expect(lastPrompt()).toContain("@U2: earlier talk");
    expect(reply).toBe("recovered");
    expect(runClaudeMock).toHaveBeenCalledTimes(2);
    expect(callResume(0)).toBe("old-sess");
    expect(callResume(1)).toBeUndefined();
    expect(getSession("thread-1", Date.now())).toBe("new-sess");
  });

  it("keeps the session when a resumed turn fails for another reason", async () => {
    setSession("thread-1", "old-sess", Date.now());
    runClaudeMock.mockReturnValue(fakeProc({ sessionId: "old-sess", events: [output("overloaded"), complete(1)] }));

    await converse("thread-1", "hi", { userId: "U1" });

    expect(runClaudeMock).toHaveBeenCalledTimes(1);
    expect(getSession("thread-1", Date.now())).toBe("old-sess");
  });

  it("does not retry a fresh (non-resume) first turn that fails", async () => {
    runClaudeMock.mockReturnValue(fakeProc({ resultText: undefined, events: [complete(1)] }));

    await converse("thread-x", "hi", { userId: "U1" });

    expect(runClaudeMock).toHaveBeenCalledTimes(1);
  });

  it("persists the session id on the hard cap so the thread can resume", async () => {
    vi.useFakeTimers();
    try {
      // No complete event → the turn never settles on its own and hits the cap.
      runClaudeMock.mockReturnValue(
        fakeProc({ sessionId: "sess-timeout", events: [] }),
      );

      const promise = converse("thread-timeout", "a big investigation", { userId: "U1" });
      await advanceTimersByTimeAsync(18 * 60 * 1000);
      const reply = await promise;

      expect(reply).toContain("took too long");
      expect(getSession("thread-timeout", Date.now())).toBe("sess-timeout");

      runClaudeMock.mockReturnValue(fakeProc({ sessionId: "sess-timeout", resultText: "done", events: [complete(0)] }));
      await converse("thread-timeout", "go on", { userId: "U1" });
      expect(lastPrompt()).toContain("stopped at its time limit");
      await converse("thread-timeout", "thanks", { userId: "U1" });
      expect(lastPrompt()).toBe("thanks");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not persist a session on the hard cap when none was captured", async () => {
    vi.useFakeTimers();
    try {
      runClaudeMock.mockReturnValue(fakeProc({ events: [] }));

      const promise = converse("thread-none", "hi", { userId: "U1" });
      await advanceTimersByTimeAsync(18 * 60 * 1000);
      await promise;

      expect(getSession("thread-none", Date.now())).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("summarizes progress on the heartbeat and posts the summary", async () => {
    vi.useFakeTimers();
    try {
      runClaudeMock.mockReturnValue(
        fakeProc({ sessionId: "s", assistantText: "grepping the logs…", events: [] }),
      );
      summarizeMock.mockResolvedValue("Reading the auth logs.");
      const onProgress = vi.fn();

      const promise = converse("thread-hb", "investigate", { userId: "U1", onProgress });
      // One heartbeat interval elapses before the turn completes.
      await advanceTimersByTimeAsync(3 * 60 * 1000);

      expect(summarizeMock).toHaveBeenCalledWith("grepping the logs…", "haiku");
      expect(onProgress).toHaveBeenCalledWith("Reading the auth logs.");

      // Let it reach the cap so the promise settles.
      await advanceTimersByTimeAsync(18 * 60 * 1000);
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("posts a bare marker (no summarization) when there is no assistant text yet", async () => {
    vi.useFakeTimers();
    try {
      runClaudeMock.mockReturnValue(fakeProc({ sessionId: "s", assistantText: "", events: [] }));
      const onProgress = vi.fn();

      const promise = converse("thread-empty", "investigate", { userId: "U1", onProgress });
      await advanceTimersByTimeAsync(3 * 60 * 1000);

      expect(summarizeMock).not.toHaveBeenCalled();
      expect(onProgress).toHaveBeenCalledWith("");

      await advanceTimersByTimeAsync(18 * 60 * 1000);
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips summarization and posts a bare marker when chatProgressModel is null", async () => {
    vi.useFakeTimers();
    try {
      getConfigMock.mockReturnValue({
        slack: {
          memoryEnabled: true,
          chatModel: "sonnet",
          chatEffort: "medium",
          chatHeartbeatMs: 3 * 60 * 1000,
          chatMaxTurnMs: 18 * 60 * 1000,
          chatProgressModel: null,
        },
      });
      runClaudeMock.mockReturnValue(
        fakeProc({ sessionId: "s", assistantText: "grepping the logs…", events: [] }),
      );
      const onProgress = vi.fn();

      const promise = converse("thread-null", "investigate", { userId: "U1", onProgress });
      await advanceTimersByTimeAsync(3 * 60 * 1000);

      expect(summarizeMock).not.toHaveBeenCalled();
      expect(onProgress).toHaveBeenCalledWith("");

      await advanceTimersByTimeAsync(18 * 60 * 1000);
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });

  describe("in a thread bound to a workspace", () => {
    const workspace = { path: "/ws/workspace/feature-login-20261020" };
    const callOpts = (i: number) =>
      runClaudeMock.mock.calls[i][2] as { cwd: string; appendSystemPromptFile: string };

    it("runs inside the workspace under the workspace-bound system prompt", async () => {
      runClaudeMock.mockReturnValue(fakeProc({ sessionId: "s", resultText: "done", events: [complete(0)] }));

      await converse("t", "fix it", { userId: "U1", workspace });

      expect(callOpts(0).cwd).toBe(workspace.path);
      expect(callOpts(0).appendSystemPromptFile).toBe("/ws/prompts/slack-workspace-chat.md");
      expect(lastPrompt()).toContain(`${workspace.path}/README.md`);
      expect(lastPrompt()).not.toContain("Scratch directory");
    });

    it("tells a resumed turn it is read-only while an operation runs", async () => {
      setSession("t", "sess-1", Date.now());
      runClaudeMock.mockReturnValue(fakeProc({ sessionId: "sess-1", resultText: "ok", events: [complete(0)] }));

      await converse("t", "rename it", { workspace: { ...workspace, runningOperation: "autonomous" } });

      expect(callResume(0)).toBe("sess-1");
      expect(lastPrompt()).toMatch(/autonomous\) is running/);
      expect(lastPrompt()).toMatch(/rename it$/);
    });

    it("leaves an unbound thread at the ai-workspace root", async () => {
      runClaudeMock.mockReturnValue(fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }));

      await converse("t", "hi");

      expect(callOpts(0).cwd).toBe("/ws");
      expect(callOpts(0).appendSystemPromptFile).toBe("/ws/prompts/slack-chat.md");
    });
  });

  it("connects both conversations to this server's MCP with every tool granted", async () => {
    runClaudeMock.mockReturnValue(fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }));

    await converse("t1", "hi");
    await converse("t2", "hi", { workspace: { path: "/ws/workspace/w" } });

    for (const call of runClaudeMock.mock.calls) {
      const opts = call[2] as { aiwMcp?: boolean; allowedTools?: string[] };
      expect(opts.aiwMcp).toBe(true);
      expect(opts.allowedTools).toEqual(["mcp__ai-workspace"]);
    }
  });
  describe("records each turn as a slack-chat operation", () => {
    it("files an unbound thread's turn under the slack-chat label, with its log and reply", async () => {
      runClaudeMock.mockReturnValue(
        fakeProc({ sessionId: "s", resultText: "hello!", events: [output('{"type":"assistant"}'), complete(0)] }),
      );

      await converse("1700000000.000100", "what changed?");

      const [op] = listOperations("slack-chat");
      expect(op).toMatchObject({
        type: "slack-chat",
        status: "completed",
        inputs: { message: "what changed?", thread: "1700000000.000100" },
        resultSummary: { content: "hello!" },
      });
      expect(getEvents(op.id).map((e) => [e.type, e.data, e.operationId])).toEqual([
        ["output", '{"type":"assistant"}', op.id],
        ["complete", JSON.stringify({ exitCode: 0 }), op.id],
      ]);
    });

    it("files a bound thread's turn under its workspace", async () => {
      runClaudeMock.mockReturnValue(fakeProc({ sessionId: "s", resultText: "ok", events: [complete(0)] }));

      await converse("t", "fix it", { workspace: { path: "/ws/workspace/feature-login-20261020" } });

      expect(listOperations("feature-login-20261020").map((op) => op.type)).toEqual(["slack-chat"]);
      expect(listOperations("slack-chat")).toEqual([]);
    });

    it("keeps a stale-session retry in the same operation, and a failed turn as failed", async () => {
      setSession("t", "gone", Date.now());
      runClaudeMock
        .mockReturnValueOnce(fakeProc({ events: [staleSession, complete(1)] }))
        .mockReturnValueOnce(fakeProc({ events: [output("second"), complete(1)] }));

      await converse("t", "hi");

      const ops = listOperations("slack-chat");
      expect(ops.map((op) => op.status)).toEqual(["failed"]);
      expect(getEvents(ops[0].id).filter((e) => e.type === "output").map((e) => e.data)).toEqual([staleSession.data, "second"]);
    });
  });
});
