import { describe, it, expect, vi, beforeEach } from "bun:test";

const mockKillOperation = vi.fn();
const mockWhenOperationFinished = vi.fn();
const mockStartOperationPipeline = vi.fn();
const mockFindRunningOpsByWorkspace = vi.fn();
const mockSubscribeToOperation = vi.fn();
const mockBuildAutonomousPipeline = vi.fn(() => [{ kind: "single" }]);

vi.mock("@/lib/pipeline", () => ({
  killOperation: (...a: unknown[]) => mockKillOperation(...a),
  whenOperationFinished: (...a: unknown[]) => mockWhenOperationFinished(...a),
  startOperationPipeline: (...a: unknown[]) => mockStartOperationPipeline(...a),
  findRunningOpsByWorkspace: (...a: unknown[]) => mockFindRunningOpsByWorkspace(...a),
  subscribeToOperation: (...a: unknown[]) => mockSubscribeToOperation(...a),
}));

vi.mock("@/lib/pipelines/autonomous", () => ({
  buildAutonomousPipeline: (...a: unknown[]) => mockBuildAutonomousPipeline(...a),
}));

const mockBuildUpdateTodoPipeline = vi.fn(async () => [{ kind: "single" }]);
vi.mock("@/lib/pipelines/update-todo", () => ({
  buildUpdateTodoPipeline: (...a: unknown[]) => mockBuildUpdateTodoPipeline(...a),
}));

import {
  acquireInterject,
  releaseInterject,
  killAndAwait,
  scheduleAutonomousRekick,
  scheduleUpdateTodo,
} from "@/lib/pipeline/interject";
import { interjectsInFlight } from "@/lib/pipeline/store";

function flushPromises() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mockKillOperation.mockReset();
  mockWhenOperationFinished.mockReset().mockResolvedValue(undefined);
  mockStartOperationPipeline.mockReset();
  mockFindRunningOpsByWorkspace.mockReset();
  mockSubscribeToOperation.mockReset();
  mockBuildAutonomousPipeline.mockClear();
  interjectsInFlight.clear();
});

describe("acquireInterject / releaseInterject", () => {
  it("returns true on first acquire and false on duplicate", () => {
    expect(acquireInterject("ws-a")).toBe(true);
    expect(acquireInterject("ws-a")).toBe(false);
  });

  it("release allows re-acquire", () => {
    acquireInterject("ws-a");
    releaseInterject("ws-a");
    expect(acquireInterject("ws-a")).toBe(true);
  });
});

describe("killAndAwait", () => {
  it("returns wasAutonomous=false and no inputs when nothing is running", async () => {
    mockFindRunningOpsByWorkspace.mockReturnValue([]);
    const result = await killAndAwait("ws-a");
    expect(result).toEqual({ wasAutonomous: false });
    expect(mockKillOperation).not.toHaveBeenCalled();
    expect(mockWhenOperationFinished).not.toHaveBeenCalled();
  });

  it("kills and awaits when something is running", async () => {
    mockFindRunningOpsByWorkspace.mockReturnValue([
      { operation: { id: "op-1", type: "execute", workspace: "ws-a", status: "running" } },
    ]);
    const result = await killAndAwait("ws-a");
    expect(mockKillOperation).toHaveBeenCalledWith("op-1");
    expect(mockWhenOperationFinished).toHaveBeenCalledWith("op-1");
    expect(result).toEqual({ wasAutonomous: false });
  });

  it("kills every operation running on the workspace", async () => {
    mockFindRunningOpsByWorkspace.mockReturnValue([
      { operation: { id: "op-1", type: "execute", workspace: "ws-a", status: "running", inputs: { repo: "widgets" } } },
      {
        operation: {
          id: "auto-1",
          type: "autonomous",
          workspace: "ws-a",
          status: "running",
          inputs: { repo: "gadgets" },
        },
      },
    ]);
    const result = await killAndAwait("ws-a");
    expect(mockKillOperation.mock.calls).toEqual([["op-1"], ["auto-1"]]);
    expect(mockWhenOperationFinished.mock.calls).toEqual([["op-1"], ["auto-1"]]);
    expect(result).toEqual({ wasAutonomous: true, autonomousInputs: { repo: "gadgets" } });
  });
});

describe("scheduleAutonomousRekick", () => {
  it("re-kicks autonomous when source op completes with exitCode=0", async () => {
    let listener: ((event: { type: string; data: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });

    scheduleAutonomousRekick("update-op", "ws-a", {
      description: "task",
      maxLoops: "3",
      draft: "false",
    });

    listener!({ type: "complete", data: JSON.stringify({ exitCode: 0 }) });
    await flushPromises();

    expect(mockBuildAutonomousPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        startWith: "execute",
        workspace: "ws-a",
        description: "task",
        maxLoops: 3,
      }),
    );
    expect(mockStartOperationPipeline).toHaveBeenCalledWith(
      "autonomous",
      "ws-a",
      expect.anything(),
      undefined,
      expect.objectContaining({ startWith: "execute", description: "task" }),
    );
  });

  it("does not re-kick when exitCode is non-zero", async () => {
    let listener: ((event: { type: string; data: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });

    scheduleAutonomousRekick("update-op", "ws-a", { description: "task" });
    listener!({ type: "complete", data: JSON.stringify({ exitCode: 1 }) });
    await flushPromises();

    expect(mockBuildAutonomousPipeline).not.toHaveBeenCalled();
    expect(mockStartOperationPipeline).not.toHaveBeenCalled();
  });

  it("ignores non-complete events", async () => {
    let listener: ((event: { type: string; data: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });

    scheduleAutonomousRekick("update-op", "ws-a", { description: "task" });
    listener!({ type: "output", data: "noise" });
    await flushPromises();

    expect(mockBuildAutonomousPipeline).not.toHaveBeenCalled();
  });

  it("surfaces re-kick failure via console.error", async () => {
    let listener: ((event: { type: string; data: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });
    mockStartOperationPipeline.mockImplementationOnce(() => {
      throw new Error("concurrency");
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    scheduleAutonomousRekick("update-op", "ws-a", { description: "task" });
    listener!({ type: "complete", data: JSON.stringify({ exitCode: 0 }) });
    await flushPromises();

    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

describe("scheduleAutonomousRekick startWith", () => {
  it("waits for the operation itself, and leaves the draft choice open when none was made", async () => {
    let listener: ((event: { type: string; data: string; childLabel?: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });
    scheduleAutonomousRekick("update-op", "ws-a", { instruction: "re-plan" });

    listener!({ type: "complete", data: JSON.stringify({ exitCode: 0 }), childLabel: "Update TODOs" });
    await flushPromises();
    expect(mockBuildAutonomousPipeline).not.toHaveBeenCalled();

    listener!({ type: "complete", data: JSON.stringify({ exitCode: 0 }) });
    await flushPromises();
    expect(mockBuildAutonomousPipeline.mock.calls[0][0].draft).toBeUndefined();
  });

  it("restarts from the requested step", async () => {
    let listener: ((event: { type: string; data: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });

    scheduleAutonomousRekick("update-op", "ws-a", { instruction: "re-plan" }, "update-todo");
    listener!({ type: "complete", data: JSON.stringify({ exitCode: 0 }) });
    await flushPromises();

    expect(mockBuildAutonomousPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ startWith: "update-todo", instruction: "re-plan" }),
    );
    expect(mockStartOperationPipeline).toHaveBeenCalledWith(
      "autonomous",
      "ws-a",
      expect.anything(),
      undefined,
      expect.objectContaining({ startWith: "update-todo" }),
    );
  });
});

describe("scheduleUpdateTodo", () => {
  it("starts update-todo only after the source op succeeds", async () => {
    let listener: ((event: { type: string; data: string }) => void) | undefined;
    mockSubscribeToOperation.mockImplementation((_id, l) => {
      listener = l;
      return () => {};
    });

    scheduleUpdateTodo("update-op", "ws-a", "re-plan");
    listener!({ type: "complete", data: JSON.stringify({ exitCode: 1 }) });
    await flushPromises();
    expect(mockStartOperationPipeline).not.toHaveBeenCalled();

    listener!({ type: "complete", data: JSON.stringify({ exitCode: 0 }) });
    await flushPromises();
    expect(mockBuildUpdateTodoPipeline).toHaveBeenCalledWith({ workspace: "ws-a", instruction: "re-plan" });
    expect(mockStartOperationPipeline).toHaveBeenCalledWith("update-todo", "ws-a", expect.anything(), undefined, {
      instruction: "re-plan",
    });
  });
});
