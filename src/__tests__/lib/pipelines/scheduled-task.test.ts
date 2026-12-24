import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetConfig, _setConfigFilePath } from "@/lib/config/resolver";
import { parseScheduledTaskPlan } from "@/lib/pipelines/scheduled-task";
import type { ScheduledTask } from "@/types/scheduled-task";

const existing = { id: 3, request: "watch CI" } as ScheduledTask;
const step = { kind: "prompt", run: " Check main. ", model: "", effort: "" };
const plan = { title: " Watch CI ", cron: "0 9 * * 1-5", overlap: "queue", steps: [step] };

describe("parseScheduledTaskPlan", () => {
  it("takes a well-formed plan, trimmed, as a disabled workflow task carrying the request", () => {
    expect(
      parseScheduledTaskPlan(JSON.stringify({ ...plan, kind: "command", prompt: "rm -rf x" }), "watch CI", []),
    ).toEqual({
      task: {
        title: "Watch CI",
        cron: "0 9 * * 1-5",
        overlap: "queue",
        prompt: "",
        steps: [{ kind: "prompt", run: "Check main.", model: null, effort: null }],
        request: "watch CI",
        kind: "workflow",
        enabled: false,
      },
      updates: null,
      assumptions: "",
    });
  });

  it("keeps the planner's assumptions apart from the task it saves", () => {
    const parsed = parseScheduledTaskPlan(JSON.stringify({ ...plan, assumptions: " - Read only #ci. " }), "r", []);
    expect(parsed).toMatchObject({ assumptions: "- Read only #ci." });
    expect("assumptions" in (parsed as { task: object }).task).toBe(false);
  });

  it("takes the recommended model and effort, an empty one meaning the default", () => {
    const steps = [
      { kind: "command", run: "echo hi", model: "", effort: "" },
      { ...step, model: "claude-haiku-5-5", effort: "low" },
    ];
    const parsed = parseScheduledTaskPlan(JSON.stringify({ ...plan, steps }), "r", []);
    expect(parsed).toMatchObject({
      task: {
        steps: [
          { kind: "command", model: null, effort: null },
          { kind: "prompt", model: "claude-haiku-5-5", effort: "low" },
        ],
      },
    });
  });

  describe("with a configured model list", () => {
    afterEach(() => {
      _setConfigFilePath(null);
      _resetConfig();
    });

    it("takes only the models the list names", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scheduled-task-test-"));
      fs.writeFileSync(path.join(dir, "config.yml"), "claude:\n  models: [claude-opus-5-5]\n");
      _setConfigFilePath(path.join(dir, "config.yml"));
      _resetConfig();

      const withModel = (model: string) => JSON.stringify({ ...plan, steps: [{ ...step, model }] });
      expect(parseScheduledTaskPlan(withModel("claude-opus-5-5"), "r", [])).toMatchObject({
        task: { steps: [{ model: "claude-opus-5-5" }] },
      });
      expect(parseScheduledTaskPlan(withModel("claude-haiku-5-5"), "r", [])).toEqual({ error: expect.any(String) });
    });
  });

  it("targets an existing task it was offered, carrying both requests", () => {
    const parsed = parseScheduledTaskPlan(JSON.stringify({ ...plan, updatesTaskId: 3 }), "also deploys", [existing]);
    expect(parsed).toMatchObject({ task: { request: "watch CI\n\nalso deploys" }, updates: existing });
  });

  it("plans a new task when the target was not offered", () => {
    expect(parseScheduledTaskPlan(JSON.stringify({ ...plan, updatesTaskId: 7 }), "r", [existing])).toMatchObject({
      updates: null,
    });
  });

  it.each([
    ["an unparsable answer", "not json"],
    ["an invalid cron expression", JSON.stringify({ ...plan, cron: "every morning" })],
    ["a cron expression that never comes due", JSON.stringify({ ...plan, cron: "0 0 30 2 *" })],
    ["an unknown overlap", JSON.stringify({ ...plan, overlap: "later" })],
    ["an empty instruction", JSON.stringify({ ...plan, steps: [{ ...step, run: "  " }] })],
    ["no steps", JSON.stringify({ ...plan, steps: [] })],
    ["an unknown step kind", JSON.stringify({ ...plan, steps: [{ ...step, kind: "webhook" }] })],
    ["an unknown model", JSON.stringify({ ...plan, steps: [{ ...step, model: "gpt" }] })],
  ])("rejects %s with a reason", (_name, raw) => {
    expect(parseScheduledTaskPlan(raw, "r", [])).toEqual({ error: expect.any(String) });
  });
});
