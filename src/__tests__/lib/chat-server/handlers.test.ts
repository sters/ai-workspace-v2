import { describe, it, expect, vi, beforeEach, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ClaudeModel } from "@/types/claude";
import * as realCliModule from "@/lib/claude/cli";
import * as realConfigModule from "@/lib/config";
import * as realTemplatesModule from "@/lib/templates";
import * as realPromptsModule from "@/lib/workspace/prompts";
import * as realChatSessionsModule from "@/lib/db/chat-sessions";
import * as realArchivesModule from "@/lib/db/archives";
import * as realSlackThreadWorkspacesModule from "@/lib/db/slack-thread-workspaces";
import * as realSlackSessionsModule from "@/lib/db/slack-sessions";

// Copied before the mocks below: each mock spreads its real module, so that
// exports it leaves out still link when handlers.ts loads after the mock.
const realCli = { ...realCliModule };
const realConfig = { ...realConfigModule };
const realTemplates = { ...realTemplatesModule };
const realPrompts = { ...realPromptsModule };
const realChatSessions = { ...realChatSessionsModule };
const realArchives = { ...realArchivesModule };
const realSlackThreadWorkspaces = { ...realSlackThreadWorkspacesModule };
const realSlackSessions = { ...realSlackSessionsModule };

const mockSpawnClaudeTerminal = vi.fn();
const mockTrustDirectory = vi.fn(async (_dir: string) => {});
const mockRootConfigArgs = vi.fn(async (_cwd: string) => [] as string[]);

// The real one writes the user's own ~/.claude.json.
vi.mock("@/lib/claude/trust", () => ({
  trustDirectory: (dir: string) => mockTrustDirectory(dir),
}));

vi.mock("@/lib/claude/root-config", () => ({
  rootConfigArgs: (cwd: string) => mockRootConfigArgs(cwd),
}));
const mockGetConfig = vi.fn();
const mockEnsureSessionSystemPrompt = vi.fn();
const mockCleanupSessionSystemPrompt = vi.fn();

// A real workspace root: the README gate in handleStart hits the filesystem,
// and `node:fs` is not interceptable under the bun runtime the suite uses.
const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "aiw-chat-handlers-"));
const WITH_README = "demo";
const WITHOUT_README = "no-readme";
mkdirSync(path.join(tmpRoot, "workspace", WITH_README), { recursive: true });
writeFileSync(path.join(tmpRoot, "workspace", WITH_README, "README.md"), "# demo\n");
mkdirSync(path.join(tmpRoot, "workspace", WITHOUT_README), { recursive: true });

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

vi.mock("@/lib/claude/cli", () => ({
  ...realCli,
  spawnClaudeTerminal: (...args: unknown[]) => mockSpawnClaudeTerminal(...args),
}));

vi.mock("@/lib/config", () => ({
  ...realConfig,
  getConfig: () => mockGetConfig(),
  getResolvedWorkspaceRoot: () => tmpRoot,
  getWorkspaceDir: () => path.join(tmpRoot, "workspace"),
}));

vi.mock("@/lib/templates", () => ({
  ...realTemplates,
  buildInitPrompt: () => "init-prompt-body",
  buildReviewChatPrompt: () => "review-prompt-body",
  buildResearchChatPrompt: () => "research-prompt-body",
  buildTaskChatPrompt: (_id: string, _path: string, task: string) => `task-prompt-body:${task}`,
  buildDiscussionChatPrompt: (_id: string, _path: string, topic: string) =>
    `discussion-prompt-body:${topic}`,
  buildStartPromptChatPrompt: (_id: string, _path: string, content: string) =>
    `start-prompt-body:${content}`,
}));

vi.mock("@/lib/workspace/prompts", () => ({
  ...realPrompts,
  ensureSessionSystemPrompt: (...args: unknown[]) => mockEnsureSessionSystemPrompt(...args),
  cleanupSessionSystemPrompt: (...args: unknown[]) => mockCleanupSessionSystemPrompt(...args),
}));

/** The latest chat's CLI session per workspace, as the DB would hold it. */
const latestCliSessions = new Map<string, { cliSessionId: string; agentName: string }>();

vi.mock("@/lib/db/chat-sessions", () => ({
  ...realChatSessions,
  upsertChatSession: vi.fn(),
  markChatSessionExited: vi.fn(),
  deleteChatSession: vi.fn(),
  getLatestChatCliSession: (id: string) => latestCliSessions.get(id) ?? null,
  setLatestChatCliSession: (id: string, cliSessionId: string, agentName: string) =>
    latestCliSessions.set(id, { cliSessionId, agentName }),
}));

const mockUnarchiveWorkspace = vi.fn();

vi.mock("@/lib/db/archives", () => ({
  ...realArchives,
  unarchiveWorkspace: (...args: unknown[]) => mockUnarchiveWorkspace(...args),
}));

/** Slack threads by key: the workspace each is bound to, its CLI session and its turn in flight. */
const slackThreads = new Map<string, { workspace: string; sessionId?: string; turnStartedAt?: number }>();
const mockSetSession = vi.fn();

vi.mock("@/lib/db/slack-thread-workspaces", () => ({
  ...realSlackThreadWorkspaces,
  getThreadWorkspace: (key: string) => slackThreads.get(key)?.workspace,
  getThreadTurnStartedAt: (key: string) => slackThreads.get(key)?.turnStartedAt,
}));

vi.mock("@/lib/db/slack-sessions", () => ({
  ...realSlackSessions,
  getSession: (key: string) => slackThreads.get(key)?.sessionId,
  setSession: (...args: unknown[]) => mockSetSession(...args),
}));

const SLACK_MAX_TURN_MS = 60_000;

function setChatModel(model: ClaudeModel | null) {
  mockGetConfig.mockReturnValue({ chat: { model }, slack: { chatMaxTurnMs: SLACK_MAX_TURN_MS }, server: { port: 4321 } });
}

let mockPtyResize: ReturnType<typeof vi.fn>;
/** Settles the spawned process's `exited` promise, for tests about the exit path. */
let exitSpawnedProcess!: (code: number) => void;

beforeEach(() => {
  mockSpawnClaudeTerminal.mockReset();
  mockTrustDirectory.mockClear();
  mockRootConfigArgs.mockReset();
  mockRootConfigArgs.mockImplementation(async () => []);
  mockPtyResize = vi.fn();
  // A pending `exited` keeps the session live, as a real one is while the user
  // is typing in it.
  mockSpawnClaudeTerminal.mockReturnValue({
    terminal: { write: vi.fn(), resize: mockPtyResize },
    kill: vi.fn(),
    exited: new Promise<number>((resolve) => { exitSpawnedProcess = resolve; }),
  });
  mockGetConfig.mockReset();
  mockEnsureSessionSystemPrompt.mockReset();
  mockEnsureSessionSystemPrompt.mockReturnValue("/mock/session-prompt.md");
  mockCleanupSessionSystemPrompt.mockReset();
  setChatModel("sonnet");
  slackThreads.clear();
  latestCliSessions.clear();
  mockSetSession.mockReset();
  mockUnarchiveWorkspace.mockReset();

  // Reset the chat-server store to avoid leakage between tests via globalThis.
  const g = globalThis as unknown as {
    __chatSessions?: Map<string, unknown>;
    __chatCounter?: number;
  };
  g.__chatSessions = new Map();
  g.__chatCounter = 0;
});

function makeWs() {
  const sent: string[] = [];
  return {
    send: (data: string) => sent.push(data),
    data: { sessionId: null as string | null },
    sent,
  };
}

async function startSession(size?: { cols: number; rows: number }) {
  const { handleStart } = await import("@/lib/chat-server/handlers");
  const ws = makeWs();
  await handleStart(ws, { type: "start", workspaceId: WITH_README, ...size });
  return ws;
}

describe("handleStart", () => {
  it("runs the session from the workspace directory, trusted so it opens without the trust dialog", async () => {
    await startSession();

    const workspaceDir = path.join(tmpRoot, "workspace", WITH_README);
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.cwd).toBe(workspaceDir);
    expect(mockTrustDirectory).toHaveBeenCalledWith(workspaceDir);
  });

  it("hands the session the root's config, which its cwd does not hold", async () => {
    mockRootConfigArgs.mockImplementation(async () => ["--settings", "/root/settings.local.json"]);
    await startSession();

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    const idx = opts.args.indexOf("--settings");
    expect(opts.args[idx + 1]).toBe("/root/settings.local.json");
    expect(opts.args.indexOf("init-prompt-body")).toBeGreaterThan(idx + 1);
  });

  it("uses the model from chat config (sonnet by default)", async () => {
    setChatModel("sonnet");
    await startSession();

    expect(mockSpawnClaudeTerminal).toHaveBeenCalledTimes(1);
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).toEqual(
      expect.arrayContaining(["--model", "sonnet"]),
    );

    // Model flag must come before the positional initial prompt.
    const modelIdx = opts.args.indexOf("--model");
    const promptIdx = opts.args.indexOf("init-prompt-body");
    expect(modelIdx).toBeGreaterThanOrEqual(0);
    expect(promptIdx).toBeGreaterThan(modelIdx + 1);
  });

  it("connects the session to this server's MCP endpoint without swallowing the prompt", async () => {
    await startSession();

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    const idx = opts.args.indexOf("--mcp-config");
    expect(JSON.parse(opts.args[idx + 1])).toEqual({
      mcpServers: { "ai-workspace": { type: "http", url: "http://localhost:4321/api/mcp" } },
    });
    // --mcp-config takes any number of values, so it must be followed by
    // another flag; otherwise the positional prompt is read as a config.
    expect(opts.args[idx + 2]).toMatch(/^--/);
  });

  it("adds each of the workspace's worktrees, so their skills are listed", async () => {
    const worktree = path.join(tmpRoot, "workspace", WITH_README, "acme", "widgets");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(path.join(worktree, ".git"), "gitdir: /elsewhere\n");
    try {
      await startSession();
    } finally {
      rmSync(path.join(tmpRoot, "workspace", WITH_README, "acme"), { recursive: true, force: true });
    }

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    const idx = opts.args.indexOf("--add-dir");
    expect(opts.args.slice(idx, idx + 2)).toEqual(["--add-dir", worktree]);
    // --add-dir takes any number of values; the positional prompt must not follow it.
    expect(opts.args[idx + 2]).toMatch(/^--/);
  });

  it("omits --model when chat.model is null (CLI default)", async () => {
    setChatModel(null);
    await startSession();

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).not.toContain("--model");
  });

  it("creates per-session system prompt with workspace context", async () => {
    await startSession();

    expect(mockEnsureSessionSystemPrompt).toHaveBeenCalledTimes(1);
    const [wsPath, agentName, _sessionId, context] = mockEnsureSessionSystemPrompt.mock.calls[0];
    expect(wsPath).toBe(path.join(tmpRoot, "workspace", WITH_README));
    expect(agentName).toBe("chat");
    expect(context).toEqual({ workspaceId: WITH_README });
  });

  it("spawns the PTY at the size the browser terminal reported", async () => {
    await startSession({ cols: 97, rows: 31 });

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.cols).toBe(97);
    expect(opts.rows).toBe(31);
  });

  it("clamps an absurd reported size instead of spawning at it", async () => {
    await startSession({ cols: 0, rows: 99999 });

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.cols).toBeGreaterThanOrEqual(20);
    expect(opts.rows).toBeLessThanOrEqual(300);
  });

  it("falls back to the PTY defaults when the client reports no size", async () => {
    await startSession();

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.cols).toBeUndefined();
    expect(opts.rows).toBeUndefined();
  });

  it("refuses to start a session for a workspace with no README", async () => {
    // The init prompt has the session read the README on its first turn, so
    // without one there is nothing to start from.
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    await handleStart(ws, { type: "start", workspaceId: WITHOUT_README });

    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
    const errors = ws.sent
      .map((m) => JSON.parse(m))
      .filter((m) => m.type === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/README/);
  });

  it("unarchives the workspace it starts a session in", async () => {
    await startSession();

    expect(mockUnarchiveWorkspace).toHaveBeenCalledWith(WITH_README);
  });

  it("leaves the workspace archived when the start is refused", async () => {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    await handleStart(makeWs(), { type: "start", workspaceId: WITHOUT_README });

    expect(mockUnarchiveWorkspace).not.toHaveBeenCalled();
  });

  it("leaves the caller's live session intact when a start is refused", async () => {
    const ws = await startSession();
    const liveSessionId = ws.data.sessionId!;

    const { handleStart } = await import("@/lib/chat-server/handlers");
    await handleStart(ws, { type: "start", workspaceId: WITHOUT_README });

    const sessions = (globalThis as unknown as { __chatSessions: Map<string, unknown> })
      .__chatSessions;
    expect(sessions.has(liveSessionId)).toBe(true);
    expect(ws.data.sessionId).toBe(liveSessionId);
  });

  describe("replaces", () => {
    /** Each spawn gets its own process, so a kill can be told apart per session. */
    function spawnDistinctProcesses() {
      const kills: ReturnType<typeof vi.fn>[] = [];
      mockSpawnClaudeTerminal.mockImplementation(() => {
        const kill = vi.fn();
        kills.push(kill);
        return {
          terminal: { write: vi.fn(), resize: vi.fn() },
          kill,
          exited: new Promise<number>(() => {}),
        };
      });
      return kills;
    }
    const sessions = () =>
      (globalThis as unknown as { __chatSessions: Map<string, unknown> }).__chatSessions;

    it("kills the session a fresh start on a new connection displaces", async () => {
      // A new chat opens a new WebSocket, whose connection holds no session, so
      // only the client can say which one it is replacing.
      const kills = spawnDistinctProcesses();
      const previous = (await startSession()).data.sessionId!;

      const { handleStart } = await import("@/lib/chat-server/handlers");
      const ws = makeWs();
      await handleStart(ws, { type: "start", workspaceId: WITH_README, replaces: previous });

      expect(kills[0]).toHaveBeenCalledTimes(1);
      expect(kills[1]).not.toHaveBeenCalled();
      expect(sessions().has(previous)).toBe(false);
      expect(sessions().has(ws.data.sessionId!)).toBe(true);
    });

    it("leaves a session of another workspace alone", async () => {
      const kills = spawnDistinctProcesses();
      const { handleStart } = await import("@/lib/chat-server/handlers");
      const other = makeWs();
      await handleStart(other, { type: "start", workspaceId: WITHOUT_README, initialPrompt: "x" });

      await handleStart(makeWs(), {
        type: "start",
        workspaceId: WITH_README,
        replaces: other.data.sessionId!,
      });

      expect(kills[0]).not.toHaveBeenCalled();
      expect(sessions().has(other.data.sessionId!)).toBe(true);
    });

    it("keeps the displaced session when the start is refused", async () => {
      const kills = spawnDistinctProcesses();
      const { handleStart } = await import("@/lib/chat-server/handlers");
      const previous = makeWs();
      await handleStart(previous, { type: "start", workspaceId: WITHOUT_README, initialPrompt: "x" });

      await handleStart(makeWs(), {
        type: "start",
        workspaceId: WITHOUT_README,
        replaces: previous.data.sessionId!,
      });

      expect(kills[0]).not.toHaveBeenCalled();
      expect(sessions().has(previous.data.sessionId!)).toBe(true);
    });
  });

  it("starts with a caller-supplied prompt even without a README", async () => {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    await handleStart(ws, {
      type: "start",
      workspaceId: WITHOUT_README,
      initialPrompt: "custom",
    });

    expect(mockSpawnClaudeTerminal).toHaveBeenCalledTimes(1);
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).toContain("custom");
  });

  describe("task", () => {
    it("opens the session on the task, under the prompt that has it start working", async () => {
      const { handleStart } = await import("@/lib/chat-server/handlers");
      const ws = makeWs();

      await handleStart(ws, {
        type: "start",
        workspaceId: WITH_README,
        task: "fix the login crash",
      });

      const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
      expect(opts.args).toContain("task-prompt-body:fix the login crash");
      const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
      expect(agentName).toBe("task-chat");
    });

    it("falls back to the plain chat when the task is only whitespace", async () => {
      const { handleStart } = await import("@/lib/chat-server/handlers");
      const ws = makeWs();

      await handleStart(ws, { type: "start", workspaceId: WITH_README, task: "  \n " });

      const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
      expect(opts.args).toContain("init-prompt-body");
      const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
      expect(agentName).toBe("chat");
    });

    it("lets a caller-supplied prompt win, keeping the plain chat system prompt", async () => {
      const { handleStart } = await import("@/lib/chat-server/handlers");
      const ws = makeWs();

      await handleStart(ws, {
        type: "start",
        workspaceId: WITH_README,
        initialPrompt: "custom",
        task: "ignored",
      });

      const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
      expect(opts.args).toContain("custom");
      const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
      expect(agentName).toBe("chat");
    });
  });
});

describe("handleStart discussion", () => {
  it("opens the session on the topic, under the discussion prompt", async () => {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    await handleStart(ws, { type: "start", workspaceId: WITH_README, discussion: "this comment" });

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).toContain("discussion-prompt-body:this comment");
    const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
    expect(agentName).toBe("discussion-chat");
  });

  it("falls back to the plain chat when the topic is only whitespace", async () => {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    await handleStart(ws, { type: "start", workspaceId: WITH_README, discussion: " \n" });

    const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
    expect(agentName).toBe("chat");
  });
});

describe("handleStart startPrompt", () => {
  it("opens the session on the start prompt, under the prompt that carries it out", async () => {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    await handleStart(ws, { type: "start", workspaceId: WITH_README, startPrompt: "check CI" });

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).toContain("start-prompt-body:check CI");
    const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
    expect(agentName).toBe("start-prompt-chat");
  });

  it("falls back to the plain chat when the start prompt is only whitespace", async () => {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    await handleStart(ws, { type: "start", workspaceId: WITH_README, startPrompt: " \n" });

    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).toContain("init-prompt-body");
    const [, agentName] = mockEnsureSessionSystemPrompt.mock.calls[0];
    expect(agentName).toBe("chat");
  });
});

describe("handleStart slackThread", () => {
  const THREAD = "1700000000.000100";

  async function startFromThread() {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();
    await handleStart(ws, { type: "start", workspaceId: WITH_README, slackThread: THREAD });
    const errors = ws.sent.map((m) => JSON.parse(m)).filter((m) => m.type === "error");
    return { ws, errors };
  }

  it("resumes the thread's CLI session in the workspace directory, opening on no prompt", async () => {
    slackThreads.set(THREAD, { workspace: WITH_README, sessionId: "cli-sess-1" });

    const { errors } = await startFromThread();

    expect(errors).toEqual([]);
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args.slice(0, 2)).toEqual(["--resume", "cli-sess-1"]);
    expect(opts.args).not.toContain("init-prompt-body");
    expect(opts.cwd).toBe(path.join(tmpRoot, "workspace", WITH_README));
  });

  it("refuses a thread bound to another workspace", async () => {
    slackThreads.set(THREAD, { workspace: "other", sessionId: "cli-sess-1" });

    const { errors } = await startFromThread();

    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
  });

  it("refuses a thread whose conversation has no session to continue", async () => {
    slackThreads.set(THREAD, { workspace: WITH_README });

    const { errors } = await startFromThread();

    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
  });

  it("refuses while Slack is running a turn on the session", async () => {
    slackThreads.set(THREAD, { workspace: WITH_README, sessionId: "cli-sess-1", turnStartedAt: Date.now() - 1000 });

    const { errors } = await startFromThread();

    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
    expect(errors[0].message).toMatch(/Slack/);
  });

  it("ignores a turn marker left by a bot that died mid-turn", async () => {
    slackThreads.set(THREAD, {
      workspace: WITH_README,
      sessionId: "cli-sess-1",
      turnStartedAt: Date.now() - 3 * SLACK_MAX_TURN_MS,
    });

    await startFromThread();

    expect(mockSpawnClaudeTerminal).toHaveBeenCalledTimes(1);
  });

  it("refuses a second chat on a thread one is already continuing", async () => {
    slackThreads.set(THREAD, { workspace: WITH_README, sessionId: "cli-sess-1" });
    await startFromThread();

    const { errors } = await startFromThread();

    expect(mockSpawnClaudeTerminal).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it("keeps the Slack conversation alive past its idle expiry once the chat ends", async () => {
    slackThreads.set(THREAD, { workspace: WITH_README, sessionId: "cli-sess-1" });
    await startFromThread();

    exitSpawnedProcess(0);
    await new Promise((r) => setTimeout(r, 0));

    expect(mockSetSession).toHaveBeenCalledWith(THREAD, "cli-sess-1", expect.any(Number));
  });
});

describe("handleStart resumeLatest", () => {
  async function start(msg: Record<string, unknown>) {
    const { handleStart } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();
    await handleStart(ws, { type: "start", workspaceId: WITH_README, ...msg });
    const errors = ws.sent.map((m) => JSON.parse(m)).filter((m) => m.type === "error");
    return { ws, errors };
  }

  it("resumes the CLI session the workspace's last chat ran, from where it ran, under its system prompt", async () => {
    await start({ task: "fix it" });
    const [first] = mockSpawnClaudeTerminal.mock.calls[0];
    const cliSessionId = first.args[first.args.indexOf("--session-id") + 1];
    exitSpawnedProcess(1);
    await new Promise((r) => setTimeout(r, 0));

    const { errors } = await start({ resumeLatest: true });

    expect(errors).toEqual([]);
    const [opts] = mockSpawnClaudeTerminal.mock.calls[1];
    expect(opts.args.slice(0, 2)).toEqual(["--resume", cliSessionId]);
    expect(opts.args).not.toContain("task-prompt-body:fix it");
    expect(opts.cwd).toBe(path.join(tmpRoot, "workspace", WITH_README));
    expect(mockEnsureSessionSystemPrompt.mock.calls[1][1]).toBe("task-chat");
  });

  it("does not count a Slack thread's chat as the latest", async () => {
    latestCliSessions.set(WITH_README, { cliSessionId: "cli-plain", agentName: "chat" });
    slackThreads.set("t1", { workspace: WITH_README, sessionId: "cli-slack" });
    await start({ slackThread: "t1" });

    expect(latestCliSessions.get(WITH_README)?.cliSessionId).toBe("cli-plain");
  });

  it("refuses a workspace whose chats left no session", async () => {
    const { errors } = await start({ resumeLatest: true });

    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
  });

  it("refuses while another live chat runs that CLI session", async () => {
    await start({});
    const { errors } = await start({ resumeLatest: true });

    expect(mockSpawnClaudeTerminal).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });

  it("resumes a live session it replaces, instead of refusing", async () => {
    const { ws } = await start({});
    const replaces = JSON.parse(ws.sent.find((m) => JSON.parse(m).type === "started")!).sessionId;

    const { errors } = await start({ resumeLatest: true, replaces });

    expect(errors).toEqual([]);
    expect(mockSpawnClaudeTerminal).toHaveBeenCalledTimes(2);
  });
});

describe("handleResize", () => {
  it("resizes the PTY of the active session", async () => {
    const { handleResize } = await import("@/lib/chat-server/handlers");
    const ws = await startSession({ cols: 100, rows: 30 });

    handleResize(ws, { type: "resize", cols: 140, rows: 45 });

    expect(mockPtyResize).toHaveBeenCalledWith(140, 45);
  });

  it("skips a resize to the size the PTY already has", async () => {
    const { handleResize } = await import("@/lib/chat-server/handlers");
    const ws = await startSession({ cols: 100, rows: 30 });

    handleResize(ws, { type: "resize", cols: 100, rows: 30 });

    expect(mockPtyResize).not.toHaveBeenCalled();
  });

  it("does not throw when the connection has no session", async () => {
    const { handleResize } = await import("@/lib/chat-server/handlers");
    const ws = makeWs();

    expect(() => handleResize(ws, { type: "resize", cols: 100, rows: 30 })).not.toThrow();
  });

  it("skips the resize once the process has exited", async () => {
    const { handleResize } = await import("@/lib/chat-server/handlers");
    const ws = await startSession({ cols: 100, rows: 30 });

    exitSpawnedProcess(0);
    await new Promise((r) => setTimeout(r, 0));
    handleResize(ws, { type: "resize", cols: 140, rows: 45 });

    expect(mockPtyResize).not.toHaveBeenCalled();
  });
});

describe("PTY activity clock", () => {
  /** The one session in the store, typed to the fields these tests read. */
  function onlySession(): {
    lastOutputAt: number;
    startedAt: number;
    progress: { inFlight: boolean | null };
  } {
    const sessions = (globalThis as unknown as {
      __chatSessions: Map<
        string,
        { lastOutputAt: number; startedAt: number; progress: { inFlight: boolean | null } }
      >;
    }).__chatSessions;
    return [...sessions.values()][0];
  }

  /** Push a chunk through every listener the spawn was handed. */
  function emitPtyOutput(text = "frame") {
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    for (const listener of opts.listeners) {
      listener(text, new TextEncoder().encode(text));
    }
  }

  it("starts the clock at spawn, so a booting session reads as busy", async () => {
    await startSession();
    const session = onlySession();

    expect(session.lastOutputAt).toBe(session.startedAt);
  });

  it("advances the clock on each chunk the PTY writes", async () => {
    await startSession();
    const session = onlySession();
    session.lastOutputAt = session.startedAt - 60_000;

    emitPtyOutput();

    expect(session.lastOutputAt).toBeGreaterThan(session.startedAt - 60_000);
  });

  it("follows the TUI's turn markers through the output stream", async () => {
    await startSession();
    const session = onlySession();
    expect(session.progress.inFlight).toBe(null);

    emitPtyOutput("\x1b]9;4;3;\x07⠐ Thinking…");
    expect(session.progress.inFlight).toBe(true);

    emitPtyOutput("⏺ Done.\x1b]9;4;0;\x07");
    expect(session.progress.inFlight).toBe(false);

    // Keystroke echo after the turn ended must not put it back in flight.
    emitPtyOutput("h");
    expect(session.progress.inFlight).toBe(false);
  });
});

describe("handleResume", () => {
  it("resizes the PTY to the reconnecting browser's size, after the replay", async () => {
    const { handleResume } = await import("@/lib/chat-server/handlers");
    const ws = await startSession({ cols: 100, rows: 30 });
    const target = makeWs();

    let sentWhenResized: string[] = [];
    mockPtyResize.mockImplementation(() => {
      sentWhenResized = [...target.sent];
    });
    handleResume(target, { type: "resume", sessionId: ws.data.sessionId!, cols: 140, rows: 45 });

    expect(mockPtyResize).toHaveBeenCalledWith(140, 45);
    // The repaint SIGWINCH must land after the old-width buffer has been
    // replayed, or Claude's redraw is overwritten by history.
    expect(sentWhenResized.some(m => JSON.parse(m).type === "replay_done")).toBe(true);
  });

  it("does not resize when the reconnecting browser has the same size", async () => {
    const { handleResume } = await import("@/lib/chat-server/handlers");
    const ws = await startSession({ cols: 100, rows: 30 });

    handleResume(makeWs(), { type: "resume", sessionId: ws.data.sessionId!, cols: 100, rows: 30 });

    expect(mockPtyResize).not.toHaveBeenCalled();
  });
});

describe("handleSessionStart", () => {
  async function postStart(body: unknown) {
    const { handleSessionStart } = await import("@/lib/chat-server/routes");
    return handleSessionStart(
      new Request("http://localhost/sessions/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }
  const sessions = () =>
    (globalThis as unknown as { __chatSessions: Map<string, { activeWs: unknown; outputBuffer: unknown[] }> })
      .__chatSessions;

  it("starts a task session nobody is attached to yet, and names it", async () => {
    const res = await postStart({ workspaceId: WITH_README, task: "fix the login crash" });

    expect(res.status).toBe(200);
    const { sessionId } = (await res.json()) as { sessionId: string };
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];
    expect(opts.args).toContain("task-prompt-body:fix the login crash");
    expect(sessions().get(sessionId)?.activeWs).toBeNull();
  });

  it("buffers what the session writes before a browser attaches, for the replay", async () => {
    const res = await postStart({ workspaceId: WITH_README, task: "fix it" });
    const { sessionId } = (await res.json()) as { sessionId: string };
    const [opts] = mockSpawnClaudeTerminal.mock.calls[0];

    for (const listener of opts.listeners) listener("hello", new TextEncoder().encode("hello"));

    expect(sessions().get(sessionId)?.outputBuffer).toHaveLength(1);
  });

  it("refuses a workspace with no README, starting nothing", async () => {
    const res = await postStart({ workspaceId: WITHOUT_README, task: "fix it" });

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringMatching(/README/) });
    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
  });

  it("rejects a body without a workspace", async () => {
    const res = await postStart({ task: "fix it" });

    expect(res.status).toBe(400);
    expect(mockSpawnClaudeTerminal).not.toHaveBeenCalled();
  });
});
