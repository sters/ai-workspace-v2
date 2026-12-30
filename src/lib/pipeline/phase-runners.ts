import type { PipelinePhase, PipelinePhaseFunction, PipelinePhaseSingle, PipelinePhaseGroup } from "@/types/pipeline";
import type { RunClaudeOptions } from "@/types/claude";
import type { ManagedOperation } from "./types";
import { emitEvent, emitStatus } from "./events";
import { runChildWaitingOutUsageLimit } from "./usage-limit-wait";
import { buildPhaseFunctionContext } from "./context-builder";
import { runClaude } from "@/lib/claude";
import { resolveEffort, resolveModel } from "@/lib/config";
import { Semaphore } from "@/lib/semaphore";
import { getMaxGroupConcurrency } from "./constants";
import { childCwd } from "./child-cwd";

export async function runFunctionPhase(
  managed: ManagedOperation,
  phase: PipelinePhaseFunction,
  operationId: string,
  phaseIndex: number,
  totalPhases: number,
  phaseExtra: { phaseIndex: number; phaseLabel: string },
  appendPhases?: (phases: PipelinePhase[]) => void,
): Promise<boolean> {
  const phaseNum = phaseIndex + 1;
  // Tag with childLabel so the announcement appears inside the phase's frame,
  // grouped together with the phase function's own emitStatus output.
  emitStatus(managed, `Phase ${phaseNum}/${totalPhases}: ${phase.label}`, {
    ...phaseExtra,
    childLabel: phase.label,
  });
  const childId = `${operationId}-phase-${phaseIndex}`;
  (managed.operation.children ??= []).push({ id: childId, label: phase.label, status: "running" });

  let phaseSuccess: boolean;
  try {
    const ctx = buildPhaseFunctionContext(managed, operationId, phaseIndex, phaseExtra, appendPhases);
    phaseSuccess = await phase.fn(ctx);
  } catch (err) {
    if (!managed.abortController.signal.aborted) {
      emitStatus(managed, `Phase ${phaseNum} error: ${err}`, phaseExtra);
    }
    phaseSuccess = false;
  }

  const child = (managed.operation.children ??= []).find((c) => c.id === childId);
  if (child) child.status = phaseSuccess ? "completed" : "failed";

  // Emit a synthetic complete event tagged with the function-phase's own
  // childLabel so the UI's child-group rendering can flip the group from
  // running -> completed. Without this marker, the boxed group in the
  // operation log stays "running" (blue dot) forever even though the phase
  // has finished and the pipeline has advanced.
  emitEvent(managed, {
    type: "complete",
    operationId: managed.operation.id,
    data: JSON.stringify({ exitCode: phaseSuccess ? 0 : 1 }),
    timestamp: new Date().toISOString(),
    childLabel: phase.label,
    phaseIndex: phaseExtra.phaseIndex,
    phaseLabel: phaseExtra.phaseLabel,
  });

  return phaseSuccess;
}

export async function runSinglePhase(
  managed: ManagedOperation,
  phase: PipelinePhaseSingle,
  operationId: string,
  phaseIndex: number,
  totalPhases: number,
  phaseExtra: { phaseIndex: number; phaseLabel: string },
): Promise<boolean> {
  const phaseNum = phaseIndex + 1;
  emitStatus(managed, `Phase ${phaseNum}/${totalPhases}: ${phase.label}`, phaseExtra);
  const childId = `${operationId}-phase-${phaseIndex}`;
  (managed.operation.children ??= []).push({ id: childId, label: phase.label, status: "running" });
  const model = resolveModel(managed.operation.type, phase.stepType, phase.model);
  const effort = resolveEffort(managed.operation.type, phase.stepType, phase.effort);
  const cwd = await childCwd(managed, phase.cwd);
  const singleOpts: RunClaudeOptions | undefined =
    cwd || phase.addDirs || phase.allowedTools || phase.appendSystemPromptFile || model || effort
      ? {
          cwd,
          addDirs: phase.addDirs,
          allowedTools: phase.allowedTools,
          appendSystemPromptFile: phase.appendSystemPromptFile,
          model,
          effort,
        }
      : undefined;
  const result = await runChildWaitingOutUsageLimit(
    managed,
    childId,
    phase.label,
    () => runClaude(childId, phase.prompt, singleOpts),
    phaseExtra,
    { stepType: phase.stepType, effort },
  );
  return result.success;
}

export async function runGroupPhase(
  managed: ManagedOperation,
  phase: PipelinePhaseGroup,
  operationId: string,
  phaseIndex: number,
  totalPhases: number,
  phaseExtra: { phaseIndex: number; phaseLabel: string },
): Promise<boolean> {
  const phaseNum = phaseIndex + 1;
  const groupLabel = phase.children.map((c) => c.label).join(", ");
  emitStatus(managed, `Phase ${phaseNum}/${totalPhases}: parallel [${groupLabel}]`, phaseExtra);

  const groupSem = new Semaphore(getMaxGroupConcurrency());
  const groupPromises = phase.children.map(async (child, j) => {
    return groupSem.run(async () => {
      // Out of time or cancelled while this one waited for its turn.
      if (managed.abortController.signal.aborted) return false;
      const childId = `${operationId}-phase-${phaseIndex}-child-${j}`;
      (managed.operation.children ??= []).push({ id: childId, label: child.label, status: "running" });
      const model = resolveModel(managed.operation.type, child.stepType, child.model);
      const effort = resolveEffort(managed.operation.type, child.stepType, child.effort);
      const cwd = await childCwd(managed, child.cwd);
      const claudeOpts: RunClaudeOptions | undefined =
        cwd ||
        child.addDirs ||
        child.allowedTools ||
        child.noTools ||
        child.disallowedTools ||
        child.jsonSchema ||
        child.skipAskUserQuestion ||
        child.appendSystemPromptFile ||
        model ||
        effort
          ? {
              cwd,
              addDirs: child.addDirs,
              allowedTools: child.allowedTools,
              noTools: child.noTools,
              disallowedTools: child.disallowedTools,
              jsonSchema: child.jsonSchema,
              skipAskUserQuestion: child.skipAskUserQuestion,
              appendSystemPromptFile: child.appendSystemPromptFile,
              model,
              effort,
            }
          : undefined;
      const result = await runChildWaitingOutUsageLimit(
        managed,
        childId,
        child.label,
        () => runClaude(childId, child.prompt, claudeOpts),
        phaseExtra,
        { stepType: child.stepType, effort },
      );
      if (result.resultText && child.onResultText) {
        child.onResultText(result.resultText);
      }
      return result.success;
    });
  });

  const results = await Promise.all(groupPromises);
  emitStatus(
    managed,
    `Phase ${phaseNum} group finished (${results.filter(Boolean).length}/${results.length} succeeded)`,
    phaseExtra,
  );
  return results.every(Boolean);
}
