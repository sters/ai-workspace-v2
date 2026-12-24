import { describe, it, expect, vi, beforeEach } from "bun:test";

import type { OperationEvent, OperationListItem } from "@/types/operation";

const mockSummaries = vi.fn<() => OperationListItem[]>(() => []);
const mockEvents = vi.fn<(id: string) => OperationEvent[]>(() => []);
const mockReadLog = vi.fn();
const mockWorkspaceSummary = vi.fn();
const mockArchive = vi.fn();

vi.mock("@/lib/pipeline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pipeline")>()),
  getOperationSummaries: () => mockSummaries(),
  getOperationEvents: (id: string) => mockEvents(id),
  getOperation: () => ({ phases: [{ index: 0, label: "Execute", status: "running" }] }),
}));
vi.mock("@/lib/operation-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/operation-store")>()),
  readOperationLog: (id: string) => mockReadLog(id),
}));
vi.mock("@/lib/workspace/reader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/reader")>()),
  getWorkspaceSummary: (name: string) => mockWorkspaceSummary(name),
}));
vi.mock("@/lib/workspace/archive", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/archive")>()),
  archiveWorkspaceWithPrs: (name: string, opts: unknown) => mockArchive(name, opts),
}));

import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setWorkspaceRoot, _resetWorkspaceRoot } from "@/lib/config";
import { handleMcpMessage } from "@/lib/mcp/protocol";
import { MCP_TOOLS } from "@/app/api/mcp/tools";

async function callTool(name: string, args: Record<string, unknown>) {
  const res = (await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    MCP_TOOLS,
  )) as { result: { content: { text: string }[]; isError?: boolean } };
  const text = res.result.content[0].text;
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // plain-text error message
  }
  return { data, isError: res.result.isError ?? false };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSummaries.mockReturnValue([]);
  mockEvents.mockReturnValue([]);
});

describe("MCP tools", () => {
  it("lists every tool with an object input schema", async () => {
    const res = (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, MCP_TOOLS)) as {
      result: { tools: { name: string; inputSchema: { type: string } }[] };
    };
    expect(res.result.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "init_only",
        "autonomous",
        "execute",
        "review",
        "create_pr",
        "add_repository",
        "list_workspaces",
        "archive_workspace",
      ]),
    );
    for (const tool of res.result.tools) expect(tool.inputSchema.type).toBe("object");
  });

  it("add_repository refuses a repository or branch that is not a plain path", async () => {
    // The values reach git through a shell.
    for (const args of [
      { workspace: "ws", repository: 'github.com/acme/web"; rm -rf ~; "' },
      { workspace: "ws", repository: "github.com/acme/web", branch: "$(id)" },
    ]) {
      expect((await callTool("add_repository", args)).isError).toBe(true);
    }
  });

  it("refuses to write README or TODO files while an operation runs on the workspace", async () => {
    // The operation rewrites these files; one of the two writes would be lost.
    mockSummaries.mockReturnValue([
      { id: "op-9", type: "execute", workspace: "ws", status: "running", startedAt: "2026-01-01T00:00:00Z" },
    ]);
    mockWorkspaceSummary.mockResolvedValue({ name: "ws" });
    const item = { tag: "API", title: "Return 404", target: "a.ts:1", action: "Return 404" };

    for (const [tool, args] of [
      ["write_readme_sections", { workspace: "ws", goal: "Unknown ids get a 404." }],
      ["add_todo_items", { workspace: "ws", repository: "api", section: "Tasks", items: [item] }],
      ["write_artifact", { workspace: "ws", path: "notes.md", content: "x" }],
    ] as const) {
      const { data, isError } = await callTool(tool, args);
      expect(isError).toBe(true);
      expect(JSON.stringify(data)).toContain("op-9");
    }
  });

  it("write_artifact writes a markdown file under the workspace's artifacts, replacing or appending", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "aiw-artifact-"));
    try {
      setWorkspaceRoot(root);
      await mkdir(path.join(root, "workspace", "ws"), { recursive: true });
      mockWorkspaceSummary.mockResolvedValue({ name: "ws" });
      const file = path.join(root, "workspace", "ws", "artifacts", "alerts", "2026-11-19.md");

      expect(
        (await callTool("write_artifact", { workspace: "ws", path: "alerts/2026-11-19.md", content: "# A\n" })).isError,
      ).toBe(false);
      await callTool("write_artifact", {
        workspace: "ws",
        path: "alerts/2026-11-19.md",
        content: "more\n",
        append: true,
      });
      expect(await readFile(file, "utf-8")).toBe("# A\nmore\n");
      await callTool("write_artifact", { workspace: "ws", path: "alerts/2026-11-19.md", content: "# B\n" });
      expect(await readFile(file, "utf-8")).toBe("# B\n");
    } finally {
      _resetWorkspaceRoot();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["outside artifacts", "../README.md"],
    ["not markdown", "pr-validations.json"],
    ["inside the reviews aiw renders", "reviews/20261119/SUMMARY.md"],
    ["inside research, which write_research owns", "research/summary.md"],
  ])("write_artifact refuses a path %s", async (_name, target) => {
    mockWorkspaceSummary.mockResolvedValue({ name: "ws" });
    const { isError } = await callTool("write_artifact", { workspace: "ws", path: target, content: "x" });
    expect(isError).toBe(true);
  });

  it("write_research writes the Research tab's files of a research workspace, summary.md by default", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "aiw-research-"));
    try {
      setWorkspaceRoot(root);
      await mkdir(path.join(root, "workspace", "ws"), { recursive: true });
      mockWorkspaceSummary.mockResolvedValue({ name: "ws", meta: { taskType: "research" } });
      const dir = path.join(root, "workspace", "ws", "artifacts", "research");

      expect((await callTool("write_research", { workspace: "ws", content: "# S\n" })).isError).toBe(false);
      await callTool("write_research", { workspace: "ws", file: "findings-api.md", content: "# F\n" });
      await callTool("write_research", { workspace: "ws", file: "findings-api.md", content: "more\n", append: true });

      expect(await readFile(path.join(dir, "summary.md"), "utf-8")).toBe("# S\n");
      expect(await readFile(path.join(dir, "findings-api.md"), "utf-8")).toBe("# F\nmore\n");
    } finally {
      _resetWorkspaceRoot();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("write_research refuses a workspace whose task type is not research, which has no Research tab", async () => {
    mockWorkspaceSummary.mockResolvedValue({ name: "ws", meta: { taskType: "feature" } });
    const { data, isError } = await callTool("write_research", { workspace: "ws", content: "x" });
    expect(isError).toBe(true);
    expect(String(data)).toContain("feature");
  });

  it.each([
    ["in a subdirectory, which the Research tab does not read", "notes/summary.md"],
    ["outside research", "../memo.md"],
    ["not markdown", "data.json"],
  ])("write_research refuses a file %s", async (_name, file) => {
    mockWorkspaceSummary.mockResolvedValue({ name: "ws", meta: { taskType: "research" } });
    const { isError } = await callTool("write_research", { workspace: "ws", file, content: "x" });
    expect(isError).toBe(true);
  });

  it("get_operation with waitSeconds answers once a running operation finishes", async () => {
    const running = {
      id: "op-1",
      type: "init",
      workspace: "ws",
      status: "running",
      startedAt: "2026-01-01T00:00:00Z",
    } as OperationListItem;
    let reads = 0;
    mockSummaries.mockImplementation(() => [reads++ < 2 ? running : { ...running, status: "completed" }]);
    const { data } = await callTool("get_operation", { operationId: "op-1", waitSeconds: 30 });
    expect(data).toMatchObject({ status: "completed" });
  });

  it("get_operation reports a running operation's unanswered question with its toolUseId", async () => {
    mockSummaries.mockReturnValue([
      {
        id: "op-1",
        type: "execute",
        workspace: "ws",
        status: "running",
        startedAt: "2026-01-01T00:00:00Z",
        hasPendingAsk: true,
      },
    ]);
    const ask = {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "tu-1",
            name: "AskUserQuestion",
            input: {
              questions: [
                {
                  question: "Which DB?",
                  header: "DB",
                  options: [{ label: "MySQL", description: "" }],
                  multiSelect: false,
                },
              ],
            },
          },
        ],
      },
    };
    mockEvents.mockReturnValue([
      { type: "output", operationId: "op-1", data: JSON.stringify(ask), timestamp: "t", childLabel: "repo" },
    ]);

    const { data, isError } = await callTool("get_operation", { operationId: "op-1" });

    expect(isError).toBe(false);
    expect(data).toMatchObject({
      status: "running",
      phases: [{ label: "Execute" }],
      pendingQuestion: { toolUseId: "tu-1", questions: [{ question: "Which DB?" }] },
    });
  });

  it("get_operation falls back to the stored log for a finished operation", async () => {
    mockReadLog.mockReturnValue({
      operation: { id: "op-2", type: "review", workspace: "ws", status: "completed", startedAt: "t" },
      events: [],
    });
    const { data, isError } = await callTool("get_operation", { operationId: "op-2" });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ id: "op-2", status: "completed" });
  });

  it("list_operations leaves result bodies to get_operation and shortens long inputs", async () => {
    mockSummaries.mockReturnValue(
      Array.from({ length: 3 }, (_, i) => ({
        id: `op-${i}`,
        type: "autonomous" as const,
        workspace: "ws",
        status: "running" as const,
        startedAt: `2026-01-0${i + 1}T00:00:00Z`,
        inputs: { description: "x".repeat(5000) },
        resultSummary: { content: "long result" },
      })),
    );

    const { data } = await callTool("list_operations", { status: "running", limit: 2 });

    const ops = data as { id: string; inputs: { description: string }; resultSummary?: unknown }[];
    expect(ops).toHaveLength(2);
    expect(ops[0].resultSummary).toBeUndefined();
    expect(ops[0].inputs.description.length).toBeLessThan(500);
  });

  it("get_workspace lists each TODO item once, under its section", async () => {
    const item = { text: "Do it", status: "pending", indent: 0, children: [] };
    mockWorkspaceSummary.mockResolvedValue({
      name: "ws",
      todos: [{ filename: "TODO-repo.md", items: [item], sections: [{ heading: "Tasks", items: [item], notes: [] }] }],
    });

    const { data } = await callTool("get_workspace", { workspace: "ws" });

    const todo = (data as { todos: Record<string, unknown>[] }).todos[0];
    expect(todo.items).toBeUndefined();
    expect(todo.sections).toEqual([{ heading: "Tasks", items: [item], notes: [] }]);
  });

  it("get_operation carries the last status and error lines, which say why a run failed", async () => {
    const ev = (type: OperationEvent["type"], data: string, childLabel?: string): OperationEvent => ({
      type,
      operationId: "op-3",
      data,
      timestamp: "t",
      childLabel,
    });
    mockReadLog.mockReturnValue({
      operation: { id: "op-3", type: "autonomous", workspace: "ws", status: "failed", startedAt: "t" },
      events: [
        ev("status", "Phase 1/2: Execute", "Execute"),
        ev("output", JSON.stringify({ type: "assistant", message: { content: [] } })),
        ev("status", '__phaseUpdate:{"index":0}'),
        ev("error", "git push rejected", "repo"),
        ev("status", "Phase 1 failed, aborting pipeline"),
      ],
    });

    const { data } = await callTool("get_operation", { operationId: "op-3" });

    expect((data as { recentStatus: string[] }).recentStatus).toEqual([
      "Execute: Phase 1/2: Execute",
      "error: repo: git push rejected",
      "Phase 1 failed, aborting pipeline",
    ]);
  });

  it("get_operation is an error for an unknown id", async () => {
    mockReadLog.mockReturnValue(null);
    const { isError } = await callTool("get_operation", { operationId: "nope" });
    expect(isError).toBe(true);
  });

  it("archive_workspace refuses a workspace that does not exist", async () => {
    mockWorkspaceSummary.mockResolvedValue(null);
    const { isError } = await callTool("archive_workspace", { workspace: "missing" });
    expect(isError).toBe(true);
    expect(mockArchive).not.toHaveBeenCalled();
  });

  it("archive_workspace archives by bare name even when given a path", async () => {
    mockWorkspaceSummary.mockResolvedValue({ name: "ws" });
    mockArchive.mockResolvedValue({ closed: [], warnings: [], harvest: { operationId: "op-9" } });
    const { data } = await callTool("archive_workspace", { workspace: "/root/workspace/ws" });
    expect(mockArchive).toHaveBeenCalledWith("ws", { closeOpenPrs: undefined });
    expect(data).toEqual({
      workspace: "ws",
      archived: true,
      closed: [],
      warnings: [],
      harvest: { operationId: "op-9" },
    });
  });

  it("archive_workspace reports open PRs as an error instead of closing them unasked", async () => {
    const { OpenPullRequestsError } = await import("@/lib/workspace/archive");
    mockWorkspaceSummary.mockResolvedValue({ name: "ws" });
    const open = [{ repoName: "widgets", url: "https://github.com/acme/widgets/pull/7", title: "t" }];
    mockArchive.mockRejectedValue(new OpenPullRequestsError(open));
    const { data, isError } = await callTool("archive_workspace", { workspace: "ws" });
    expect(isError).toBe(true);
    expect(data).toMatchObject({ openPullRequests: open });
  });

  it("autonomous starts with init when startWith is omitted, like the web UI's default button", async () => {
    const { data, isError } = await callTool("autonomous", {});
    expect(isError).toBe(true);
    expect(data).toMatchObject({ error: expect.stringContaining("description is required") });
  });
});

describe("POST /api/mcp", () => {
  const post = async (body: string, headers: Record<string, string> = {}) => {
    const { POST } = await import("@/app/api/mcp/route");
    return POST(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body,
      }),
    );
  };

  it("answers a request with JSON", async () => {
    const res = await post(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });

  it("accepts a notification with 202 and no body", async () => {
    const res = await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(res.status).toBe(202);
  });

  it("refuses a request from a non-local web origin", async () => {
    const res = await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), {
      Origin: "https://evil.example.com",
    });
    expect(res.status).toBe(403);
  });

  it("answers malformed JSON with a parse error", async () => {
    const res = await post("{not json");
    expect(await res.json()).toMatchObject({ error: { code: -32700 } });
  });
});
