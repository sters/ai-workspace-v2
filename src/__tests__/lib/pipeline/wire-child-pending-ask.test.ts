import { describe, expect, it, vi } from "bun:test";
import type { ClaudeProcess } from "@/types/claude";
import type { OperationEvent } from "@/types/operation";
import type { ManagedOperation } from "@/lib/pipeline/types";
import { wireChild } from "@/lib/pipeline/wire-child";
import { submitAnswer } from "@/lib/pipeline/controls";
import { emitEvent, markComplete } from "@/lib/pipeline/events";
import { operations } from "@/lib/pipeline/store";

const { appendEvents } = vi.hoisted(() => ({ appendEvents: vi.fn() }));

vi.mock("@/lib/db", () => ({
  bufferEvent: vi.fn(),
  stopAutoFlush: vi.fn(),
  appendEvents,
  getOperation: vi.fn(),
  updateOperationStatus: vi.fn(),
}));

vi.mock("@/lib/operation-store", () => ({
  writeOperationLog: vi.fn(),
}));

vi.mock("@/lib/web-push", () => ({
  sendAskNotification: vi.fn(),
  sendCompletionNotification: vi.fn(),
}));

function makeManaged(): ManagedOperation {
  return {
    operation: {
      id: "op-1",
      type: "autonomous",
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

function makeMockProcess(): {
  process: ClaudeProcess;
  fire: (event: OperationEvent) => void;
} {
  let handler: (event: OperationEvent) => void = () => {};
  const process = {
    onEvent: (fn: (event: OperationEvent) => void) => {
      handler = fn;
    },
    kill: vi.fn(),
    submitAnswer: vi.fn(() => false),
    getResultText: () => "done",
  } as unknown as ClaudeProcess;
  return {
    process,
    fire: (event) => handler(event),
  };
}

const askEvent = (toolId: string): OperationEvent => ({
  type: "output",
  operationId: "op-1",
  data: JSON.stringify({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: toolId,
          name: "AskUserQuestion",
          input: { questions: [{ question: "Empty diff intended?", options: [] }] },
        },
      ],
    },
  }),
  timestamp: new Date().toISOString(),
});

const toolResultEvent = (toolId: string, content: string): OperationEvent => ({
  type: "output",
  operationId: "op-1",
  data: JSON.stringify({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: toolId, content, is_error: true }],
    },
  }),
  timestamp: new Date().toISOString(),
});

const completeEvent = (exitCode: number): OperationEvent => ({
  type: "complete",
  operationId: "op-1",
  data: JSON.stringify({ exitCode }),
  timestamp: new Date().toISOString(),
});

describe("wireChild — hasPendingAsk lifecycle", () => {
  it("clears hasPendingAsk when a skipAskUserQuestion child auto-answered its ask then finished", async () => {
    const managed = makeManaged();
    managed.operation.children = [{ id: "c1", label: "review-foo", status: "running" }];
    const { process, fire } = makeMockProcess();

    const done = wireChild(managed, "c1", "review-foo", process);

    // The CLI emitted an AskUserQuestion (skipAskUserQuestion mode), which set
    // the pending flag, then auto-errored it and the process completed.
    fire(askEvent("toolu_ask"));
    expect(managed.hasPendingAsk).toBe(true);
    fire(toolResultEvent("toolu_ask", "Answer questions?"));
    fire(completeEvent(0));

    await done;

    expect(managed.hasPendingAsk).toBe(false);
  });

  it("stays pending while another child's question is unanswered", () => {
    const managed = makeManaged();
    operations.set("op-1", managed);
    const answers = { process: { submitAnswer: (id: string) => id === "a" } as unknown as ClaudeProcess };
    managed.childProcesses.set("c1", { ...answers, childLabel: "one" });
    emitEvent(managed, { ...askEvent("a"), childLabel: "one" });
    emitEvent(managed, { ...askEvent("b"), childLabel: "two" });

    expect(submitAnswer("op-1", "a", { q: "yes" })).toBe(true);
    expect(managed.hasPendingAsk).toBe(true);
    // Not a live question any more: the stale one is dismissed.
    expect(submitAnswer("op-1", "b", { q: "yes" })).toBe(false);
    expect(managed.hasPendingAsk).toBe(false);
    operations.delete("op-1");
  });

  it("stores what arrives after the operation ended, without keeping it in memory", () => {
    const managed = makeManaged();
    markComplete(managed, false);
    emitEvent(managed, { ...completeEvent(143), childLabel: "one" });
    expect(managed.events).toEqual([]);
    expect(appendEvents).toHaveBeenCalledTimes(1);
  });

  it("keeps hasPendingAsk for a later-cycle ask when an earlier cycle reused the same childLabel and finished", async () => {
    const managed = makeManaged();

    // Cycle 1: the repo child asked, was answered, then finished.
    emitEvent(managed, { ...askEvent("toolu_c1"), childLabel: "repo [batch 1/2]" });
    emitEvent(managed, { ...toolResultEvent("toolu_c1", "Yes"), childLabel: "repo [batch 1/2]" });
    emitEvent(managed, { ...completeEvent(0), childLabel: "repo [batch 1/2]" });

    // Cycle 2: the SAME repo label asks again and is still pending.
    emitEvent(managed, { ...askEvent("toolu_c2"), childLabel: "repo [batch 1/2]" });

    // Force a recompute (as a sibling child finishing would trigger).
    const { process, fire } = makeMockProcess();
    const done = wireChild(managed, "c-other", "other-repo", process);
    fire(completeEvent(0));
    await done;

    expect(managed.hasPendingAsk).toBe(true);
  });

  it("keeps hasPendingAsk when another still-running child has a genuine unanswered ask", async () => {
    const managed = makeManaged();
    managed.operation.children = [{ id: "c1", label: "review-foo", status: "running" }];

    // A genuine, unanswered ask from a different child that is still running.
    emitEvent(managed, { ...askEvent("toolu_live"), childLabel: "review-bar" });
    expect(managed.hasPendingAsk).toBe(true);

    const { process, fire } = makeMockProcess();
    const done = wireChild(managed, "c1", "review-foo", process);
    fire(askEvent("toolu_ask"));
    fire(toolResultEvent("toolu_ask", "Answer questions?"));
    fire(completeEvent(0));

    await done;

    // review-bar's ask is still pending, so the flag must remain set.
    expect(managed.hasPendingAsk).toBe(true);
  });
});
