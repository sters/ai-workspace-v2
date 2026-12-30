import { beforeEach, describe, expect, it, vi } from "bun:test";
import { getDb, _resetDb, _setDbPath } from "@/lib/db";
import { getScheduledTask, insertScheduledTask } from "@/lib/db/scheduled-tasks";
import type { PhaseFunctionContext } from "@/types/pipeline";
import type { ScheduledTask, ScheduledTaskStep } from "@/types/scheduled-task";

vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  getResolvedWorkspaceRoot: () => process.cwd(),
}));
vi.mock("@/lib/workspace/prompts", () => ({ ensureGlobalSystemPrompt: vi.fn(async () => "/prompts/runner.md") }));
const sendScheduledTaskNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/web-push/push", () => ({ sendScheduledTaskNotification }));

const { buildScheduledTaskPipeline } = await import("@/lib/pipelines/scheduled-task");

const AGENT: ScheduledTaskStep = { kind: "prompt", run: "Judge it." };

let taskId: number;
beforeEach(() => {
  _resetDb();
  _setDbPath(":memory:");
  getDb();
  taskId = insertScheduledTask({
    title: "t",
    request: "",
    kind: "workflow",
    prompt: "",
    steps: [AGENT],
    cron: "* * * * *",
    overlap: "skip",
    enabled: true,
  }).id;
});

async function run(steps: ScheduledTaskStep[], task: Partial<ScheduledTask> = {}) {
  sendScheduledTaskNotification.mockClear();
  const runChild = vi.fn(async (_type: string, _prompt: string, opts: { onResultText?: (text: string) => void }) => {
    opts.onResultText?.(JSON.stringify({ summary: "Nothing new.", details: "" }));
    return true;
  });
  const emitResult = vi.fn();
  const signal = new AbortController().signal;
  const ctx = { runChild, emitResult, emitStatus: vi.fn(), signal } as unknown as PhaseFunctionContext;
  const [phase] = buildScheduledTaskPipeline({
    id: taskId,
    title: "t",
    steps,
    lastRunAt: null,
    lastSucceededAt: null,
    notify: true,
    ...task,
  } as ScheduledTask);
  if (phase.kind !== "function") throw new Error("expected a function phase");
  const ok = await phase.fn(ctx);
  const calls = runChild.mock.calls as unknown as [string, string, { model?: string; effort?: string }][];
  return {
    ok,
    prompts: calls.map((c) => c[1]),
    options: calls.map((c) => c[2]),
    results: emitResult.mock.calls.map((c) => c[0] as string),
  };
}

describe("buildScheduledTaskPipeline", () => {
  it("runs an agent step with its own model and effort", async () => {
    const { options } = await run([{ ...AGENT, model: "claude-haiku-5-5", effort: "low" }]);
    expect(options[0]).toMatchObject({ model: "claude-haiku-5-5", effort: "low" });
  });

  it("drops a pinned model the configured list no longer names", async () => {
    expect(
      (await run([{ ...AGENT, model: "claude-retired-1" as ScheduledTaskStep["model"] }])).options[0].model,
    ).toBeUndefined();
  });

  it("leaves model and effort to the step defaults when the step sets none", async () => {
    const { options } = await run([AGENT]);
    expect(options[0].model).toBeUndefined();
    expect(options[0].effort).toBeUndefined();
  });

  it("feeds each step the previous one's output, and a command the previous successful run's time", async () => {
    const { ok, prompts } = await run(
      [
        { kind: "command", run: "echo found-post" },
        { kind: "command", run: 'cat; echo "since=$AIW_PREVIOUS_RUN_AT"' },
        AGENT,
      ],
      { lastRunAt: "2026-12-18T00:00:00.000Z", lastSucceededAt: "2026-12-17T00:00:00.000Z" },
    );
    expect(ok).toBe(true);
    expect(prompts[0]).toContain("## Input\nfound-post\nsince=2026-12-17T00:00:00.000Z");
    expect(prompts[0]).toContain("## Previous successful run\n2026-12-17T00:00:00.000Z");
  });

  it("gives a command only the variables its script names", async () => {
    const { prompts } = await run(
      [{ kind: "command", run: 'env | grep "^AIW_" | cut -d= -f1 | sort; echo "root=${AIW_WORKSPACE_ROOT}"' }, AGENT],
      { lastRunAt: "2026-12-17T00:00:00.000Z" },
    );
    expect(prompts[0]).toContain("## Input\nAIW_WORKSPACE_ROOT\nroot=");
  });

  it("ends the run without running later steps or pushing when a command prints nothing", async () => {
    const { ok, prompts } = await run([{ kind: "command", run: "echo progress >&2" }, AGENT]);
    expect(ok).toBe(true);
    expect(prompts).toEqual([]);
    expect(sendScheduledTaskNotification).not.toHaveBeenCalled();
  });

  it("fails the run on a command that exits non-zero, with its output in the result", async () => {
    const { ok, prompts, results } = await run([{ kind: "command", run: "echo token expired >&2; exit 3" }, AGENT]);
    expect(ok).toBe(false);
    expect(prompts).toEqual([]);
    expect(results[0]).toContain("token expired");
  });

  it("records a run as the last success from its start, a run with nothing to do included", async () => {
    const before = new Date().toISOString();
    await run([{ kind: "command", run: "true" }, AGENT]);
    const succeeded = getScheduledTask(taskId)!.lastSucceededAt;
    expect(succeeded! >= before).toBe(true);

    await run([{ kind: "command", run: "exit 1" }]);
    expect(getScheduledTask(taskId)!.lastSucceededAt).toBe(succeeded);
  });

  it("leaves the last success alone when a run fails", async () => {
    await run([{ kind: "command", run: "exit 1" }]);
    expect(getScheduledTask(taskId)!.lastSucceededAt).toBeNull();
  });
});

describe("scheduled task push", () => {
  it("pushes the last step's summary", async () => {
    await run([AGENT]);
    expect(sendScheduledTaskNotification).toHaveBeenCalledWith(1, "t", "Nothing new.");
  });

  it("pushes a command's first line when it is the last step", async () => {
    await run([{ kind: "command", run: "printf '2 new posts\\nmore'" }]);
    expect(sendScheduledTaskNotification).toHaveBeenCalledWith(1, "t", "2 new posts");
  });

  it("pushes nothing for a task whose push is off", async () => {
    await run([AGENT], { notify: false });
    expect(sendScheduledTaskNotification).not.toHaveBeenCalled();
  });
});
