/**
 * `plan-scheduled-task` turns a person's request into a disabled scheduled
 * task for them to review; `scheduled-task` is one run of an enabled task,
 * started by the scheduler (`scheduled-tasks/scheduler.ts`) or Run now.
 */

import { getConfig, getResolvedWorkspaceRoot } from "@/lib/config";
import { getCleanEnv } from "@/lib/env";
import { runProcess } from "@/lib/process/run";
import {
  insertScheduledTask,
  listScheduledTasks,
  proposeScheduledTaskUpdate,
  recordScheduledTaskSuccess,
} from "@/lib/db/scheduled-tasks";
import { scheduledTaskInputSchema } from "@/lib/schemas";
import {
  buildScheduledTaskPlanPrompt,
  buildScheduledTaskRunPrompt,
  SCHEDULED_TASK_ALLOWED_TOOLS,
  SCHEDULED_TASK_RUN_SCHEMA,
  scheduledTaskPlanSchema,
} from "@/lib/templates/prompts/scheduled-task";
import { sendScheduledTaskNotification } from "@/lib/web-push/push";
import { ensureGlobalSystemPrompt } from "@/lib/workspace/prompts";
import { STEP_TYPES, type PhaseFunctionContext, type PipelinePhase } from "@/types/pipeline";
import type { ScheduledTask, ScheduledTaskInput, ScheduledTaskStep } from "@/types/scheduled-task";

/** What planning operations are filed under in place of a workspace. */
export const SCHEDULED_TASKS_LABEL = "scheduled-tasks";

/** What one task's runs are filed under in place of a workspace, so its history is one listing. */
export function scheduledTaskLabel(taskId: number): string {
  return `scheduled-task-${taskId}`;
}

/**
 * `updates` is the offered task the plan folds the request into, its request
 * kept ahead of the new one; a plan naming a task it was not offered is new.
 */
export function parseScheduledTaskPlan(
  raw: string,
  request: string,
  offered: Pick<ScheduledTask, "id" | "request">[],
):
  | { task: ScheduledTaskInput; updates: Pick<ScheduledTask, "id" | "request"> | null; assumptions: string }
  | { error: string } {
  let parsed: { updatesTaskId?: unknown; steps?: unknown; assumptions?: unknown };
  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return { error: "The planner's answer was not JSON." };
  }
  const updates = offered.find((t) => t.id === parsed.updatesTaskId) ?? null;
  const fullRequest = updates?.request ? `${updates.request}\n\n${request}` : request;
  const steps = Array.isArray(parsed.steps)
    ? (parsed.steps as { model?: unknown; effort?: unknown }[]).map((step) => ({
        ...step,
        // The planner answers "" for "no recommendation, use the default".
        model: step.model || null,
        effort: step.effort || null,
      }))
    : parsed.steps;
  const { assumptions, ...fields } = parsed;
  const result = scheduledTaskInputSchema.safeParse({
    ...fields,
    steps,
    request: fullRequest,
    kind: "workflow",
    prompt: "",
    enabled: false,
  });
  if (!result.success) return { error: result.error.issues.map((i) => i.message).join("; ") };
  return { task: result.data, updates, assumptions: typeof assumptions === "string" ? assumptions.trim() : "" };
}

export function buildPlanScheduledTaskPipeline(request: string): PipelinePhase[] {
  return [
    {
      kind: "function",
      label: "Plan scheduled task",
      timeoutMs: 15 * 60 * 1000,
      maxRetries: 0,
      fn: async (ctx) => {
        const offered = listScheduledTasks().filter((t) => t.kind === "workflow");
        let raw = "";
        const models = getConfig().claude.models;
        const ok = await ctx.runChild("plan-scheduled-task", buildScheduledTaskPlanPrompt(request, models, offered), {
          cwd: getResolvedWorkspaceRoot(),
          aiwMcp: true,
          allowedTools: SCHEDULED_TASK_ALLOWED_TOOLS,
          jsonSchema: scheduledTaskPlanSchema(models),
          skipAskUserQuestion: true,
          stepType: STEP_TYPES.PLAN_SCHEDULED_TASK,
          appendSystemPromptFile: await ensureGlobalSystemPrompt("scheduled-task-planner"),
          onResultText: (text) => {
            raw = text;
          },
        });
        if (!ok) return false;

        const plan = parseScheduledTaskPlan(raw, request, offered);
        if ("error" in plan) {
          ctx.emitResult(`Could not plan the task: ${plan.error}`);
          return false;
        }
        const assumptions = plan.assumptions ? `\n\n## Assumptions\n${plan.assumptions}` : "";
        if (plan.updates) {
          const { kind: _kind, prompt: _prompt, enabled: _enabled, notify: _notify, ...proposal } = plan.task;
          const target = proposeScheduledTaskUpdate(plan.updates.id, proposal);
          if (target) {
            ctx.emitResult(
              `Proposed an update to **${target.title}** (#${target.id}) instead of a new task. Review it in Scheduled Jobs; nothing changes until you apply it.${assumptions}`,
            );
            return true;
          }
        }
        const task = insertScheduledTask(plan.task);
        ctx.emitResult(
          `Planned **${task.title}** (\`${task.cron}\`, overlap: ${task.overlap}, steps: ${task.steps.map((s) => s.kind).join(" → ")}). It is disabled until you review and enable it in Scheduled Jobs.${assumptions}`,
        );
        return true;
      },
    },
  ];
}

const STEP_TIMEOUT_MS = 30 * 60 * 1000;
const OUTPUT_TAIL_CHARS = 4000;

/**
 * What a command step sees besides its stdin: of these, only the variables its
 * script names, so a Slack token reaches only a script written to use it.
 */
function commandEnv(task: ScheduledTask, step: ScheduledTaskStep): Record<string, string | undefined> {
  const { botToken, userToken } = getConfig().slack;
  const offered: Record<string, string> = {
    AIW_WORKSPACE_ROOT: getResolvedWorkspaceRoot(),
    AIW_PREVIOUS_RUN_AT: task.lastSucceededAt ?? "",
    AIW_SLACK_BOT_TOKEN: botToken,
    AIW_SLACK_USER_TOKEN: userToken,
  };
  return getCleanEnv(
    Object.fromEntries(Object.entries(offered).filter(([name, value]) => value && step.run.includes(name))),
  );
}

type StepOutcome = { ok: false } | { ok: true; output: string; summary: string };

async function runCommandStep(
  ctx: PhaseFunctionContext,
  task: ScheduledTask,
  step: ScheduledTaskStep,
  input: string,
): Promise<StepOutcome> {
  const r = await runProcess(["sh", "-c", step.run], {
    cwd: getResolvedWorkspaceRoot(),
    env: commandEnv(task, step),
    stdin: input,
    timeoutMs: STEP_TIMEOUT_MS,
    signal: ctx.signal,
  });
  const log = (r.stdout + r.stderr).slice(-OUTPUT_TAIL_CHARS).trim();
  if (log) ctx.emitStatus(log);
  if (!r.success) {
    ctx.emitResult(`The command exited with ${r.exitCode}.\n\n\`\`\`\n${log}\n\`\`\``);
    return { ok: false };
  }
  // Kept as printed, so the next command reads its last line whole.
  return { ok: true, output: r.stdout, summary: r.stdout.trim().split("\n", 1)[0] };
}

async function runPromptStep(
  ctx: PhaseFunctionContext,
  task: ScheduledTask,
  step: ScheduledTaskStep,
  input: string,
): Promise<StepOutcome> {
  let raw = "";
  const ok = await ctx.runChild(
    "scheduled-task",
    buildScheduledTaskRunPrompt(task.title, step.run, input, task.lastSucceededAt),
    {
      cwd: getResolvedWorkspaceRoot(),
      aiwMcp: true,
      allowedTools: SCHEDULED_TASK_ALLOWED_TOOLS,
      jsonSchema: SCHEDULED_TASK_RUN_SCHEMA as unknown as Record<string, unknown>,
      skipAskUserQuestion: true,
      stepType: STEP_TYPES.RUN_SCHEDULED_TASK,
      // A pinned model the list has since dropped falls back like an unpinned one.
      model: step.model && getConfig().claude.models.includes(step.model) ? step.model : undefined,
      effort: step.effort ?? undefined,
      appendSystemPromptFile: await ensureGlobalSystemPrompt("scheduled-task-runner"),
      onResultText: (text) => {
        raw = text;
      },
    },
  );
  if (!ok) return { ok: false };

  let summary = raw.trim();
  let details = "";
  try {
    const parsed = JSON.parse(raw) as { summary?: unknown; details?: unknown };
    if (typeof parsed.summary === "string") summary = parsed.summary.trim();
    if (typeof parsed.details === "string") details = parsed.details.trim();
  } catch {
    // An unstructured answer is still the step's report; keep it as the summary.
  }
  return { ok: true, output: details ? `${summary}\n\n${details}` : summary, summary };
}

/**
 * Runs the workflow's steps in order, each fed the previous one's output. A
 * command that prints nothing ends the run there, successful and unannounced,
 * so a cheap check can keep the agent steps after it from running at all.
 */
export function buildScheduledTaskPipeline(task: ScheduledTask): PipelinePhase[] {
  return [
    {
      kind: "function",
      label: task.title,
      timeoutMs: STEP_TIMEOUT_MS,
      // A retry would repeat operations the first attempt already started.
      maxRetries: 0,
      fn: async (ctx) => {
        const startedAt = new Date().toISOString();
        let last: StepOutcome & { ok: true } = { ok: true, output: "", summary: "" };
        for (const [i, step] of task.steps.entries()) {
          if (ctx.signal.aborted) return false;
          ctx.emitStatus(`Step ${i + 1}/${task.steps.length}: ${step.kind}`);
          const outcome = await (step.kind === "command" ? runCommandStep : runPromptStep)(
            ctx,
            task,
            step,
            last.output,
          );
          if (!outcome.ok) return false;
          if (step.kind === "command" && !outcome.output.trim()) {
            ctx.emitResult(`Nothing to do: step ${i + 1} printed nothing.`);
            recordScheduledTaskSuccess(task.id, startedAt);
            return true;
          }
          last = outcome;
        }
        recordScheduledTaskSuccess(task.id, startedAt);
        ctx.emitResult(last.output.trim());
        if (task.notify) sendScheduledTaskNotification(task.id, task.title, last.summary);
        return true;
      },
    },
  ];
}
