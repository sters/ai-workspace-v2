import { describe, expect, it, vi, beforeEach } from "bun:test";
import { mocked } from "@/__tests__/helpers/mocks";
import type { OperationEvent } from "@/types/operation";
import type { ClaudeProcess } from "@/types/claude";
import type { ManagedOperation } from "@/lib/pipeline/types";
import { runSinglePhase, runGroupPhase } from "@/lib/pipeline/phase-runners";
import { buildPhaseFunctionContext } from "@/lib/pipeline/context-builder";
import { runClaude } from "@/lib/claude";
import { resolveEffort, resolveModel } from "@/lib/config";
import { insertClaudeRun } from "@/lib/db";

vi.mock("@/lib/db", () => ({
  bufferEvent: vi.fn(),
  stopAutoFlush: vi.fn(),
  startAutoFlush: vi.fn(),
  updateOperationWorkspace: vi.fn(),
  insertClaudeRun: vi.fn(),
}));

vi.mock("@/lib/web-push", () => ({
  sendAskNotification: vi.fn(),
  sendCompletionNotification: vi.fn(),
}));

vi.mock("@/lib/claude", () => ({
  runClaude: vi.fn(),
}));

vi.mock("@/lib/config", () => ({
  resolveModel: vi.fn(),
  resolveEffort: vi.fn(),
  getWorkspaceDir: () => "/nonexistent",
  getConfig: () => ({ operations: { maxGroupConcurrency: 8 } }),
  getOperationConfig: () => ({ claudeTimeoutMinutes: 20, functionTimeoutMinutes: 3 }),
}));

const resultData = JSON.stringify({
  type: "result",
  subtype: "success",
  total_cost_usd: 0.42,
  duration_ms: 1000,
  num_turns: 3,
  modelUsage: {
    "claude-opus-5-5": {
      inputTokens: 1,
      outputTokens: 2,
      cacheReadInputTokens: 3,
      cacheCreationInputTokens: 4,
      costUSD: 0.42,
    },
  },
});

/** A child that reports one costed result, then exits. */
function makeProcessStub(): ClaudeProcess {
  return {
    id: "child",
    onEvent: (handler) => {
      setTimeout(() => {
        const timestamp = new Date().toISOString();
        handler({ type: "output", operationId: "op-1", data: resultData, timestamp } as OperationEvent);
        handler({
          type: "complete",
          operationId: "op-1",
          data: JSON.stringify({ exitCode: 0 }),
          timestamp,
        } as OperationEvent);
      }, 0);
    },
    kill: () => {},
    submitAnswer: () => false,
    getResultText: () => undefined,
    getSessionId: () => null,
    getAssistantText: () => "",
  };
}

function makeManaged(): ManagedOperation {
  return {
    operation: {
      id: "op-1",
      type: "review",
      workspace: "ws-1",
      status: "running",
      startedAt: new Date().toISOString(),
      children: [],
      phases: [],
    },
    claudeProcess: null,
    childProcesses: new Map(),
    events: [],
    listeners: new Set(),
    pendingAsks: new Map(),
    hasPendingAsk: false,
    abortController: new AbortController(),
  };
}

const phaseExtra = { phaseIndex: 0, phaseLabel: "Review" };

const expected = {
  operationId: "op-1",
  operationType: "review",
  workspace: "ws-1",
  phaseLabel: "Review",
  childLabel: "reviewer",
  stepType: "code-review",
  effort: "low",
  model: "claude-opus-5-5",
  costUsd: 0.42,
};

describe("run cost recording", () => {
  beforeEach(() => {
    mocked(insertClaudeRun).mockReset();
    mocked(runClaude).mockReset();
    mocked(runClaude).mockImplementation(() => makeProcessStub());
    mocked(resolveModel).mockReturnValue(undefined);
    mocked(resolveEffort).mockReturnValue("low");
  });

  it("records a single phase's result with its step type and effort", async () => {
    await runSinglePhase(
      makeManaged(),
      { kind: "single", label: "reviewer", prompt: "p", stepType: "code-review" },
      "op-1",
      0,
      1,
      phaseExtra,
    );
    expect(insertClaudeRun).toHaveBeenCalledWith(expect.objectContaining(expected));
  });

  it("records each child of a group phase", async () => {
    await runGroupPhase(
      makeManaged(),
      {
        kind: "group",
        children: [{ label: "reviewer", prompt: "p", stepType: "code-review" }],
      },
      "op-1",
      0,
      1,
      phaseExtra,
    );
    expect(insertClaudeRun).toHaveBeenCalledWith(expect.objectContaining(expected));
  });

  it("records children a function phase starts", async () => {
    const ctx = buildPhaseFunctionContext(makeManaged(), "op-1", 0, phaseExtra);
    await ctx.runChild("reviewer", "p", { stepType: "code-review" });
    await ctx.runChildGroup([{ label: "reviewer", prompt: "p", stepType: "code-review" }]);
    expect(insertClaudeRun).toHaveBeenCalledTimes(2);
    for (const [run] of mocked(insertClaudeRun).mock.calls) expect(run).toEqual(expect.objectContaining(expected));
  });

  it("records what a child had spent when it was killed before its result", async () => {
    const usage = {
      input_tokens: 1_000_000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 0,
    };
    const block = JSON.stringify({
      type: "assistant",
      message: { id: "m1", model: "claude-opus-5-6", usage, content: [] },
    });
    mocked(runClaude).mockImplementation(
      () =>
        ({
          ...makeProcessStub(),
          onEvent: (handler) => {
            const timestamp = new Date().toISOString();
            setTimeout(() => {
              for (const data of [block, block])
                handler({ type: "output", operationId: "op-1", data, timestamp } as OperationEvent);
              handler({
                type: "complete",
                operationId: "op-1",
                data: JSON.stringify({ exitCode: 143 }),
                timestamp,
              } as OperationEvent);
            }, 0);
          },
        }) as ReturnType<typeof runClaude>,
    );

    await runSinglePhase(
      makeManaged(),
      { kind: "single", label: "reviewer", prompt: "p", stepType: "code-review" },
      "op-1",
      0,
      1,
      phaseExtra,
    );

    expect(insertClaudeRun).toHaveBeenCalledTimes(1);
    expect(insertClaudeRun).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-opus-5-6", costUsd: 4, inputTokens: 1_000_000, numTurns: 1 }),
    );
  });

  describe("runChildGroup with retryFailed", () => {
    const finishing = (lines: string[], exitCode: number) =>
      ({
        ...makeProcessStub(),
        onEvent: (handler: (event: OperationEvent) => void) => {
          const timestamp = new Date().toISOString();
          setTimeout(() => {
            for (const data of lines)
              handler({ type: "output", operationId: "op-1", data, timestamp } as OperationEvent);
            handler({
              type: "complete",
              operationId: "op-1",
              data: JSON.stringify({ exitCode }),
              timestamp,
            } as OperationEvent);
          }, 0);
        },
      }) as ReturnType<typeof runClaude>;
    const children = [
      { label: "a", prompt: "a" },
      { label: "b", prompt: "b" },
    ];

    it("reruns only the child that failed", async () => {
      let failed = false;
      mocked(runClaude).mockImplementation((_id, prompt) => {
        if (prompt !== "b" || failed) return finishing([], 0);
        failed = true;
        return finishing([], 1);
      });
      const ctx = buildPhaseFunctionContext(makeManaged(), "op-1", 0, phaseExtra);
      expect(await ctx.runChildGroup(children, { retryFailed: true })).toEqual([true, true]);
      expect(
        mocked(runClaude)
          .mock.calls.map((c) => c[1])
          .sort(),
      ).toEqual(["a", "b", "b"]);
    });

    it("fails a refused child even on exit 0, and does not send it again", async () => {
      const refusal = JSON.stringify({ type: "result", subtype: "success", stop_reason: "refusal" });
      mocked(runClaude).mockImplementation((_id, prompt) => finishing(prompt === "b" ? [refusal] : [], 0));
      const managed = makeManaged();
      const ctx = buildPhaseFunctionContext(managed, "op-1", 0, phaseExtra);
      expect(await ctx.runChildGroup(children, { retryFailed: true })).toEqual([true, false]);
      expect(runClaude).toHaveBeenCalledTimes(2);
      expect(managed.refused).toBe(true);
    });
  });

  it("keeps the operation running when recording fails", async () => {
    mocked(insertClaudeRun).mockImplementation(() => {
      throw new Error("disk full");
    });
    const ok = await runSinglePhase(
      makeManaged(),
      { kind: "single", label: "reviewer", prompt: "p", stepType: "code-review" },
      "op-1",
      0,
      1,
      phaseExtra,
    );
    expect(ok).toBe(true);
  });
});
