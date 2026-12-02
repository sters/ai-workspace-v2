import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetConfig, _setConfigFilePath } from "@/lib/config/resolver";
import { parseScheduledTaskPlan } from "@/lib/pipelines/scheduled-task";
import type { ScheduledTask } from "@/types/scheduled-task";

const existing = { id: 3, request: "watch CI" } as ScheduledTask;
const plan = { title: " Watch CI ", cron: "0 9 * * 1-5", overlap: "queue", prompt: " Check main. " };

describe("parseScheduledTaskPlan", () => {
  it("takes a well-formed plan, trimmed, as a disabled instruction task carrying the request", () => {
    expect(parseScheduledTaskPlan(JSON.stringify({ ...plan, kind: "command" }), "watch CI", [])).toEqual({
      task: {
        title: "Watch CI",
        cron: "0 9 * * 1-5",
        overlap: "queue",
        prompt: "Check main.",
        request: "watch CI",
        kind: "prompt",
        enabled: false,
        model: null,
        effort: null,
      },
      updates: null,
    });
  });

  it("takes the recommended model and effort, an empty one meaning the default", () => {
    const parsed = parseScheduledTaskPlan(JSON.stringify({ ...plan, model: "claude-haiku-5-5", effort: "" }), "r", []);
    expect(parsed).toMatchObject({ task: { model: "claude-haiku-5-5", effort: null } });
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

      expect(parseScheduledTaskPlan(JSON.stringify({ ...plan, model: "claude-opus-5-5" }), "r", [])).toMatchObject({ task: { model: "claude-opus-5-5" } });
      expect(parseScheduledTaskPlan(JSON.stringify({ ...plan, model: "claude-haiku-5-5" }), "r", [])).toEqual({ error: expect.any(String) });
    });
  });

  it("targets an existing task it was offered, carrying both requests", () => {
    const parsed = parseScheduledTaskPlan(JSON.stringify({ ...plan, updatesTaskId: 3 }), "also deploys", [existing]);
    expect(parsed).toMatchObject({ task: { request: "watch CI\n\nalso deploys" }, updates: existing });
  });

  it("plans a new task when the target was not offered", () => {
    expect(parseScheduledTaskPlan(JSON.stringify({ ...plan, updatesTaskId: 7 }), "r", [existing])).toMatchObject({ updates: null });
  });

  it.each([
    ["an unparsable answer", "not json"],
    ["an invalid cron expression", JSON.stringify({ ...plan, cron: "every morning" })],
    ["a cron expression that never comes due", JSON.stringify({ ...plan, cron: "0 0 30 2 *" })],
    ["an unknown overlap", JSON.stringify({ ...plan, overlap: "later" })],
    ["an empty instruction", JSON.stringify({ ...plan, prompt: "  " })],
    ["an unknown model", JSON.stringify({ ...plan, model: "gpt" })],
  ])("rejects %s with a reason", (_name, raw) => {
    expect(parseScheduledTaskPlan(raw, "r", [])).toEqual({ error: expect.any(String) });
  });
});
