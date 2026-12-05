import { describe, expect, it, beforeEach } from "bun:test";
import { getDb, _resetDb, _setDbPath } from "@/lib/db";
import {
  insertScheduledTask,
  updateScheduledTask,
  getScheduledTask,
  deleteScheduledTask,
  listScheduledTasks,
  ensureBuiltinScheduledTask,
  recordCommandResult,
  proposeScheduledTaskUpdate,
  resolveScheduledTaskProposal,
} from "@/lib/db/scheduled-tasks";
import type { ScheduledTaskInput } from "@/types/scheduled-task";

const NOW = new Date("2026-11-19T10:07:00");

function input(over: Partial<ScheduledTaskInput> = {}): ScheduledTaskInput {
  return {
    title: "Watch CI",
    request: "tell me when main is red",
    prompt: "Check the latest CI run on main.",
    cron: "0 9 * * *",
    overlap: "skip",
    enabled: true,
    kind: "prompt",
    ...over,
  };
}

describe("db/scheduled-tasks", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("schedules an enabled task at its next cron occurrence", () => {
    const task = insertScheduledTask(input(), NOW);
    expect(task.nextRunAt).toBe(new Date("2026-11-20T09:00:00").toISOString());
  });

  it("gives a disabled task no next run", () => {
    expect(insertScheduledTask(input({ enabled: false }), NOW).nextRunAt).toBeNull();
  });

  it("reschedules from the new cron on edit, and clears a queued run when disabled", () => {
    const task = insertScheduledTask(input(), NOW);
    getDb().run("UPDATE scheduled_tasks SET queued = 1 WHERE id = ?", [task.id]);

    const edited = updateScheduledTask(task.id, input({ cron: "30 10 * * *" }), NOW)!;
    expect(edited.nextRunAt).toBe(new Date("2026-11-19T10:30:00").toISOString());
    expect(edited.queued).toBe(true);

    const disabled = updateScheduledTask(task.id, input({ enabled: false }), NOW)!;
    expect(disabled.nextRunAt).toBeNull();
    expect(disabled.queued).toBe(false);
  });

  it("keeps no model or effort unless one is given, and replaces them on edit", () => {
    const task = insertScheduledTask(input(), NOW);
    expect(task).toMatchObject({ model: null, effort: null });

    const edited = updateScheduledTask(task.id, input({ model: "claude-haiku-5-5", effort: "low" }), NOW)!;
    expect(getScheduledTask(edited.id)).toMatchObject({ model: "claude-haiku-5-5", effort: "low" });

    expect(updateScheduledTask(task.id, input({ model: null, effort: null }), NOW)).toMatchObject({ model: null, effort: null });
  });

  it("pushes by default, and keeps a turned-off push across an edit that leaves it out", () => {
    const task = insertScheduledTask(input(), NOW);
    expect(task.notify).toBe(true);

    expect(updateScheduledTask(task.id, input({ notify: false }), NOW)!.notify).toBe(false);
    expect(updateScheduledTask(task.id, input({ cron: "30 10 * * *" }), NOW)!.notify).toBe(false);
    expect(updateScheduledTask(task.id, input({ notify: true }), NOW)!.notify).toBe(true);
  });

  it("reports a missing task on update and delete", () => {
    expect(updateScheduledTask(999, input(), NOW)).toBeNull();
    expect(deleteScheduledTask(999)).toBe(false);
  });

  it("deletes only the task it is given", () => {
    const a = insertScheduledTask(input({ title: "A" }), NOW);
    insertScheduledTask(input({ title: "B" }), NOW);
    expect(deleteScheduledTask(a.id)).toBe(true);
    expect(getScheduledTask(a.id)).toBeNull();
    expect(listScheduledTasks().map((t) => t.title)).toEqual(["B"]);
  });

  it("creates a built-in task once, keeps a person's later edits, and never deletes it", () => {
    const first = ensureBuiltinScheduledTask("pr-watcher", input({ kind: "command", prompt: "watch --every 15" }), NOW);
    updateScheduledTask(first.id, input({ kind: "command", prompt: "watch --every 30", enabled: false }), NOW);

    const again = ensureBuiltinScheduledTask("pr-watcher", input({ kind: "command", prompt: "watch --every 15" }), NOW);
    expect(again).toMatchObject({ id: first.id, builtin: "pr-watcher", prompt: "watch --every 30", enabled: false });
    expect(deleteScheduledTask(first.id)).toBe(false);
    expect(listScheduledTasks()).toHaveLength(1);
  });

  it("keeps a task's kind on edit", () => {
    const task = insertScheduledTask(input({ kind: "command", prompt: "echo hi" }), NOW);
    expect(updateScheduledTask(task.id, input({ kind: "prompt" }), NOW)!.kind).toBe("command");
  });

  it("records a command's exit code and the tail of its output", () => {
    const task = insertScheduledTask(input({ kind: "command", prompt: "echo hi" }), NOW);
    recordCommandResult(task.id, 2, "x".repeat(10_000) + "the end");
    const after = getScheduledTask(task.id)!;
    expect(after.lastExitCode).toBe(2);
    expect(after.lastOutput!.endsWith("the end")).toBe(true);
    expect(after.lastOutput!.length).toBeLessThan(10_000);
  });
  describe("proposed updates", () => {
    const proposal = { title: "Watch CI and deploys", request: "also deploys", prompt: "Check CI and deploys.", cron: "30 10 * * *", overlap: "queue" as const };

    it("holds a proposal without changing the task, and keeps it across an enable toggle", () => {
      const task = insertScheduledTask(input({ enabled: false }), NOW);
      proposeScheduledTaskUpdate(task.id, proposal, NOW);
      updateScheduledTask(task.id, input({ enabled: true }), NOW);

      const after = getScheduledTask(task.id)!;
      expect(after).toMatchObject({ title: "Watch CI", prompt: "Check the latest CI run on main.", enabled: true });
      expect(after.proposedUpdate).toEqual({ ...proposal, proposedAt: NOW.toISOString() });
    });

    it("applies a proposal keeping the task's enabled state and kind, then clears it", () => {
      const task = insertScheduledTask(input(), NOW);
      proposeScheduledTaskUpdate(task.id, proposal, NOW);

      const applied = resolveScheduledTaskProposal(task.id, true, NOW)!;
      expect(applied).toMatchObject({ ...proposal, enabled: true, kind: "prompt", proposedUpdate: null });
      expect(applied.nextRunAt).toBe(new Date("2026-11-19T10:30:00").toISOString());
    });

    it("applies a proposal keeping the task's push setting", () => {
      const task = insertScheduledTask(input({ notify: false }), NOW);
      proposeScheduledTaskUpdate(task.id, proposal, NOW);
      expect(resolveScheduledTaskProposal(task.id, true, NOW)!.notify).toBe(false);
    });

    it("applies a proposal's model and effort", () => {
      const task = insertScheduledTask(input({ model: "opus", effort: "high" }), NOW);
      proposeScheduledTaskUpdate(task.id, { ...proposal, model: "claude-haiku-5-5", effort: null }, NOW);
      expect(resolveScheduledTaskProposal(task.id, true, NOW)).toMatchObject({ model: "claude-haiku-5-5", effort: null });
    });

    it("dismisses a proposal leaving the task as it was", () => {
      const task = insertScheduledTask(input(), NOW);
      proposeScheduledTaskUpdate(task.id, proposal, NOW);
      expect(resolveScheduledTaskProposal(task.id, false, NOW)).toMatchObject({ title: "Watch CI", proposedUpdate: null });
    });

    it("proposes nothing to a command task or a missing one, and applies nothing without a proposal", () => {
      const command = insertScheduledTask(input({ kind: "command", prompt: "echo hi" }), NOW);
      expect(proposeScheduledTaskUpdate(command.id, proposal, NOW)).toBeNull();
      expect(proposeScheduledTaskUpdate(999, proposal, NOW)).toBeNull();

      const task = insertScheduledTask(input(), NOW);
      expect(resolveScheduledTaskProposal(task.id, true, NOW)).toBeNull();
      expect(getScheduledTask(task.id)!.title).toBe("Watch CI");
    });
  });
});
