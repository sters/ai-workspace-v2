import { vi, describe, it, expect, beforeEach, afterAll } from "bun:test";
import { mocked } from "@/__tests__/helpers/mocks";
import type { PhaseFunctionContext } from "@/types/pipeline";

vi.mock("@/lib/config", () => ({
  getWorkspaceDir: () => "/ws",
  getOperationConfig: () => ({ batchSize: 10 }),
}));

vi.mock("@/lib/workspace/reader", () => ({
  getReadme: vi.fn(async () => ""),
}));

import * as actualReadmeParser from "@/lib/parsers/readme";
const realReadmeParser = { ...actualReadmeParser };
vi.mock("@/lib/parsers/readme", () => ({
  ...realReadmeParser,
  parseReadmeMeta: vi.fn(() => ({ taskType: "feature" })),
}));

vi.mock("@/lib/workspace", () => ({
  listWorkspaceRepos: vi.fn(),
  commitWorkspaceSnapshot: vi.fn(async () => {}),
  writeReportTemplates: vi.fn(async () => {}),
  writeResearchTemplates: vi.fn(async () => ""),
}));

vi.mock("@/lib/templates", () => ({
  buildExecutorPrompt: vi.fn(() => "executor-prompt"),
  buildBatchedExecutorPrompt: vi.fn(() => "batched-executor-prompt"),
  buildResearchFindingsRepoPrompt: vi.fn(() => "findings-repo-prompt"),
  buildResearchFindingsCrossRepoPrompt: vi.fn(() => "findings-cross-prompt"),
  buildResearchRecommendationsRepoPrompt: vi.fn(() => "recommendations-repo-prompt"),
  buildResearchRecommendationsCrossRepoPrompt: vi.fn(() => "recommendations-cross-prompt"),
  buildResearchIntegrationPrompt: vi.fn(() => "integration-prompt"),
  buildResearchFollowUpPrompt: vi.fn(() => "follow-up-prompt"),
}));

vi.mock("@/lib/workspace/prompts", () => ({
  ensureSystemPrompt: vi.fn(() => "/mock/prompts/executor.md"),
}));

vi.mock("@/lib/suggest-workspace", () => ({
  triggerWorkspaceSuggestion: vi.fn(),
}));

// Mock Bun.file with a per-path map so we can simulate different TODO files per repo
const mockFileMap = new Map<string, string | null>();
const originalBunFile = Bun.file;
Bun.file = vi.fn((p: string | URL) => {
  const key = typeof p === "string" ? p : p.toString();
  const content = mockFileMap.get(key);
  return {
    exists: async () => content !== undefined && content !== null,
    text: async () => content ?? "",
  };
}) as unknown as typeof Bun.file;

afterAll(() => {
  Bun.file = originalBunFile;
});

import { buildExecutePipeline } from "@/lib/pipelines/execute";
import { listWorkspaceRepos } from "@/lib/workspace";
import { getReadme } from "@/lib/workspace/reader";
import { parseReadmeMeta } from "@/lib/parsers/readme";

const mockListWorkspaceRepos = mocked(listWorkspaceRepos);

function createMockCtx(overrides?: Partial<PhaseFunctionContext>): PhaseFunctionContext {
  return {
    operationId: "test-op",
    emitStatus: vi.fn(),
    emitResult: vi.fn(),
    emitAsk: vi.fn(),
    setWorkspace: vi.fn(),
    runChild: vi.fn(async () => true),
    runChildGroup: vi.fn(async () => [true]),
    emitTerminal: vi.fn(),
    signal: new AbortController().signal,
    appendPhases: vi.fn(),
    ...overrides,
  };
}

describe("buildExecutePipeline — skip repo when no actionable TODO items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFileMap.clear();
  });

  it("does NOT call runChild when the TODO file is missing", async () => {
    mockListWorkspaceRepos.mockReturnValue([
      {
        repoName: "no-todo-repo",
        repoPath: "/repos/no-todo-repo",
        worktreePath: "/repos/no-todo-repo/worktrees/test-ws",
      } as ReturnType<typeof listWorkspaceRepos>[number],
    ]);
    // No entry in mockFileMap → file doesn't exist

    const phases = await buildExecutePipeline({ workspace: "test-ws" });
    const phase = phases[0];
    if (phase.kind !== "function") throw new Error("expected function phase");

    const ctx = createMockCtx();
    const result = await phase.fn(ctx);

    expect(result).toBe(true);
    expect(ctx.runChild).not.toHaveBeenCalled();
  });

  it("skips done repos but runs active repos in the same workspace", async () => {
    mockListWorkspaceRepos.mockReturnValue([
      {
        repoName: "done-repo",
        repoPath: "/repos/done-repo",
        worktreePath: "/repos/done-repo/worktrees/test-ws",
      } as ReturnType<typeof listWorkspaceRepos>[number],
      {
        repoName: "active-repo",
        repoPath: "/repos/active-repo",
        worktreePath: "/repos/active-repo/worktrees/test-ws",
      } as ReturnType<typeof listWorkspaceRepos>[number],
    ]);

    mockFileMap.set(
      "/ws/test-ws/TODO-done-repo.md",
      "# TODO\n\n- [x] finished\n",
    );
    mockFileMap.set(
      "/ws/test-ws/TODO-active-repo.md",
      "# TODO\n\n- [ ] do this\n",
    );

    const phases = await buildExecutePipeline({ workspace: "test-ws" });
    const phase = phases[0];
    if (phase.kind !== "function") throw new Error("expected function phase");

    const ctx = createMockCtx();
    const result = await phase.fn(ctx);

    expect(result).toBe(true);
    expect(ctx.runChild).toHaveBeenCalledTimes(1);
    expect(ctx.runChild).toHaveBeenCalledWith(
      "active-repo",
      expect.any(String),
      expect.objectContaining({ addDirs: ["/ws/test-ws", "/repos/active-repo/worktrees/test-ws"] }),
    );
  });
});

describe("buildExecutePipeline — phase budget scales with item count, not batch count", () => {
  const MINUTE = 60 * 1000;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFileMap.clear();
  });

  function todoWithPendingItems(count: number): string {
    const items = Array.from({ length: count }, (_, i) => `- [ ] item ${i + 1}`);
    return `# TODO\n\n${items.join("\n")}\n`;
  }

  async function budgetFor(itemCount: number, batchSize: number): Promise<number> {
    mockListWorkspaceRepos.mockReturnValue([
      {
        repoName: "active-repo",
        repoPath: "/repos/active-repo",
        worktreePath: "/repos/active-repo/worktrees/test-ws",
      } as ReturnType<typeof listWorkspaceRepos>[number],
    ]);
    mockFileMap.set("/ws/test-ws/TODO-active-repo.md", todoWithPendingItems(itemCount));

    const phases = await buildExecutePipeline({ workspace: "test-ws", batchSize });
    const phase = phases[0];
    if (phase.kind !== "function") throw new Error("expected function phase");
    if (phase.timeoutMs === undefined) throw new Error("expected a phase budget");
    return phase.timeoutMs;
  }

  // Budgeting per *batch* would shrink the budget for identical work as
  // batchSize rises.
  it("budgets 3min per item of batch capacity plus a 5min buffer", async () => {
    // 12 items / batchSize 10 → 2 batches → 20 items of capacity
    expect(await budgetFor(12, 10)).toBe(20 * 3 * MINUTE + 5 * MINUTE);
    // 12 items / batchSize 20 → 1 batch → 20 items of capacity
    expect(await budgetFor(12, 20)).toBe(20 * 3 * MINUTE + 5 * MINUTE);
    // 12 items / batchSize 15 → 1 batch → 15 items of capacity
    expect(await budgetFor(12, 15)).toBe(15 * 3 * MINUTE + 5 * MINUTE);
  });

  // Measured ~1.85min/item, so the margin at 3min is ~60%. It is deliberately
  // not tight: a timeout kill re-runs the whole batch on the same budget.
  it("leaves real headroom over the measured per-item cost", async () => {
    const measuredPerItemMs = 1.85 * MINUTE;
    expect(await budgetFor(15, 15)).toBeGreaterThan(15 * measuredPerItemMs * 1.5);
  });

  it("grows the budget as items are added past a batch boundary", async () => {
    const oneBatch = await budgetFor(15, 15);
    const twoBatches = await budgetFor(16, 15);
    expect(twoBatches).toBeGreaterThan(oneBatch);
  });

  it("keeps a floor of one batch of capacity when no TODO file exists", async () => {
    mockListWorkspaceRepos.mockReturnValue([
      {
        repoName: "no-todo-repo",
        repoPath: "/repos/no-todo-repo",
        worktreePath: "/repos/no-todo-repo/worktrees/test-ws",
      } as ReturnType<typeof listWorkspaceRepos>[number],
    ]);

    const phases = await buildExecutePipeline({ workspace: "test-ws", batchSize: 15 });
    const phase = phases[0];
    if (phase.kind !== "function") throw new Error("expected function phase");
    expect(phase.timeoutMs).toBe(15 * 3 * MINUTE + 5 * MINUTE);
  });
});

describe("buildExecutePipeline — research follow-up actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFileMap.clear();
    mocked(parseReadmeMeta).mockReturnValue({ taskType: "research" } as ReturnType<typeof parseReadmeMeta>);
    mockListWorkspaceRepos.mockReturnValue([
      { repoName: "r", repoPath: "/repos/r", worktreePath: "/ws/test-ws/r" } as ReturnType<typeof listWorkspaceRepos>[number],
    ]);
  });

  async function followUpPhase() {
    const phases = await buildExecutePipeline({ workspace: "test-ws" });
    const phase = phases.at(-1)!;
    if (phase.kind !== "function" || phase.label !== "Follow-up Actions") throw new Error("expected the follow-up phase last");
    return phase;
  }

  it("runs no child when the README asks for nothing after the research", async () => {
    mocked(getReadme).mockResolvedValue("# Task: x\n\n## Goal\n\nLearn how it works\n");
    const ctx = createMockCtx();
    expect(await (await followUpPhase()).fn(ctx)).toBe(true);
    expect(ctx.runChild).not.toHaveBeenCalled();
  });

  it("runs the actions read from the README as it stands after integration, without retries", async () => {
    mocked(getReadme)
      .mockResolvedValueOnce("# Task: x\n")
      .mockResolvedValue("# Task: x\n\n## Follow-up Actions\n\n- Post the summary to C123\n");
    const phase = await followUpPhase();
    expect(phase.maxRetries).toBe(0);

    const ctx = createMockCtx();
    expect(await phase.fn(ctx)).toBe(true);
    expect(ctx.runChild).toHaveBeenCalledWith(
      "Follow-up Actions",
      "follow-up-prompt",
      expect.objectContaining({ aiwMcp: true }),
    );
  });
});
