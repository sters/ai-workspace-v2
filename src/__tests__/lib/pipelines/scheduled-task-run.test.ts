import { describe, expect, it, vi } from "bun:test";
import type { PhaseFunctionContext } from "@/types/pipeline";
import type { ScheduledTask } from "@/types/scheduled-task";

import * as actualConfig from "@/lib/config";
const realConfig = { ...actualConfig };
vi.mock("@/lib/config", () => ({ ...realConfig, getResolvedWorkspaceRoot: () => "/root" }));
vi.mock("@/lib/workspace/prompts", () => ({ ensureGlobalSystemPrompt: vi.fn(async () => "/prompts/runner.md") }));
const sendScheduledTaskNotification = vi.fn();
vi.mock("@/lib/web-push/push", () => ({ sendScheduledTaskNotification }));

const { buildScheduledTaskPipeline } = await import("@/lib/pipelines/scheduled-task");

async function runOptions(task: Partial<ScheduledTask>) {
  const runChild = vi.fn(async (_type: string, _prompt: string, opts: { onResultText?: (text: string) => void }) => {
    opts.onResultText?.(JSON.stringify({ summary: "Nothing new.", details: "" }));
    return true;
  });
  const ctx = { runChild, emitResult: vi.fn(), emitStatus: vi.fn() } as unknown as PhaseFunctionContext;
  const [phase] = buildScheduledTaskPipeline({ id: 1, title: "t", prompt: "p", lastRunAt: null, model: null, effort: null, notify: true, ...task } as ScheduledTask);
  if (phase.kind !== "function") throw new Error("expected a function phase");
  await phase.fn(ctx);
  return (runChild.mock.calls[0] as unknown[])[2] as { model?: string; effort?: string };
}

describe("buildScheduledTaskPipeline", () => {
  it("runs with the task's own model and effort", async () => {
    expect(await runOptions({ model: "claude-haiku-5-5", effort: "low" })).toMatchObject({ model: "claude-haiku-5-5", effort: "low" });
  });

  it("drops a pinned model the configured list no longer names", async () => {
    expect((await runOptions({ model: "claude-retired-1" as ScheduledTask["model"] })).model).toBeUndefined();
  });

  it("leaves model and effort to the step defaults when the task sets none", async () => {
    const options = await runOptions({});
    expect(options.model).toBeUndefined();
    expect(options.effort).toBeUndefined();
  });
});

describe("scheduled task push", () => {
  it("pushes the run's summary", async () => {
    sendScheduledTaskNotification.mockClear();
    await runOptions({});
    expect(sendScheduledTaskNotification).toHaveBeenCalledWith(1, "t", "Nothing new.");
  });

  it("pushes nothing for a task whose push is off", async () => {
    sendScheduledTaskNotification.mockClear();
    await runOptions({ notify: false });
    expect(sendScheduledTaskNotification).not.toHaveBeenCalled();
  });
});
