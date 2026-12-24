import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterAll } from "bun:test";
import { mocked } from "@/__tests__/helpers/mocks";
import type { OperationEvent } from "@/types/operation";
import type { ClaudeProcess } from "@/types/claude";
import type { ManagedOperation } from "@/lib/pipeline/types";
import type { PipelinePhaseSingle, PipelinePhaseGroup } from "@/types/pipeline";
import { runSinglePhase, runGroupPhase } from "@/lib/pipeline/phase-runners";
import { buildPhaseFunctionContext } from "@/lib/pipeline/context-builder";
import { runClaude } from "@/lib/claude";

vi.mock("@/lib/db", () => ({
  bufferEvent: vi.fn(),
  stopAutoFlush: vi.fn(),
  startAutoFlush: vi.fn(),
  updateOperationWorkspace: vi.fn(),
}));

vi.mock("@/lib/web-push", () => ({
  sendAskNotification: vi.fn(),
  sendCompletionNotification: vi.fn(),
}));

vi.mock("@/lib/claude", () => ({
  runClaude: vi.fn(),
}));

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "aiw-child-cwd-"));
fs.mkdirSync(path.join(workspaceDir, "ws-1"));

vi.mock("@/lib/config", () => ({
  resolveModel: vi.fn(),
  resolveEffort: vi.fn(),
  getWorkspaceDir: () => workspaceDir,
  // Both group runners size their semaphore from config at call time.
  getConfig: () => ({ operations: { maxGroupConcurrency: 8 } }),
  getOperationConfig: () => ({ claudeTimeoutMinutes: 20, functionTimeoutMinutes: 3 }),
}));

/** Minimal ClaudeProcess stub that completes successfully on the next tick. */
function makeProcessStub(): ClaudeProcess {
  let handler: ((event: OperationEvent) => void) | null = null;
  const proc: ClaudeProcess = {
    id: "child",
    onEvent: (h) => {
      handler = h;
      setTimeout(() => {
        handler?.({
          type: "complete",
          operationId: "op-1",
          timestamp: new Date().toISOString(),
        } as OperationEvent);
      }, 0);
    },
    kill: () => {},
    submitAnswer: () => false,
    getResultText: () => undefined,
    getSessionId: () => null,
    getAssistantText: () => "",
  };
  return proc;
}

function makeManaged(workspace = "ws-1"): ManagedOperation {
  const managed: ManagedOperation = {
    operation: {
      id: "op-1",
      type: "review",
      workspace,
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
  return managed;
}

const phaseExtra = { phaseIndex: 0, phaseLabel: "Phase" };
const ws1 = path.join(workspaceDir, "ws-1");
const cwdOf = (call: number) => mocked(runClaude).mock.calls[call][2]?.cwd;

afterAll(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

describe("child cwd", () => {
  beforeEach(() => {
    mocked(runClaude).mockReset();
    mocked(runClaude).mockImplementation(() => makeProcessStub());
  });

  it("runs a single phase from its operation's workspace directory", async () => {
    const phase: PipelinePhaseSingle = { kind: "single", label: "Execute", prompt: "p" };
    await runSinglePhase(makeManaged(), phase, "op-1", 0, 1, phaseExtra);
    expect(cwdOf(0)).toBe(ws1);
  });

  it("runs each group child from the workspace directory", async () => {
    const phase: PipelinePhaseGroup = {
      kind: "group",
      children: [
        { label: "a", prompt: "p1" },
        { label: "b", prompt: "p2" },
      ],
    };
    await runGroupPhase(makeManaged(), phase, "op-1", 0, 1, phaseExtra);
    expect([cwdOf(0), cwdOf(1)]).toEqual([ws1, ws1]);
  });

  it("runs runChild and runChildGroup children from the workspace directory", async () => {
    const ctx = buildPhaseFunctionContext(makeManaged(), "op-1", 0, phaseExtra);
    await ctx.runChild("Verify", "prompt");
    await ctx.runChildGroup([{ label: "a", prompt: "p1" }]);
    expect([cwdOf(0), cwdOf(1)]).toEqual([ws1, ws1]);
  });

  it("keeps a cwd the phase names", async () => {
    const ctx = buildPhaseFunctionContext(makeManaged(), "op-1", 0, phaseExtra);
    await ctx.runChild("Verify", "prompt", { cwd: "/elsewhere" });
    expect(cwdOf(0)).toBe("/elsewhere");
  });

  // Scheduled tasks and Slack turns are filed under a label, not a directory.
  it("leaves the cwd to the root when the operation's workspace is not a directory", async () => {
    const phase: PipelinePhaseSingle = { kind: "single", label: "Run", prompt: "p" };
    await runSinglePhase(makeManaged("scheduled-task-1"), phase, "op-1", 0, 1, phaseExtra);
    expect(cwdOf(0)).toBeUndefined();
  });
});
