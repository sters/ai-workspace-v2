import type { GroupChild, PipelinePhase, PhaseFunctionContext } from "@/types/pipeline";
import type { RunClaudeOptions } from "@/types/claude";
import type { ManagedOperation } from "./types";
import { emitEvent, emitStatus } from "./events";
import { runChildWaitingOutUsageLimit } from "./usage-limit-wait";
import { runClaude } from "@/lib/claude";
import { resolveEffort, resolveModel } from "@/lib/config";
import { Semaphore } from "@/lib/semaphore";
import { getMaxGroupConcurrency } from "./constants";
import { updateOperationWorkspace } from "@/lib/db";
import { childCwd } from "./child-cwd";

export function buildPhaseFunctionContext(
  managed: ManagedOperation,
  operationId: string,
  phaseIndex: number,
  phaseExtra: { phaseIndex: number; phaseLabel: string },
  appendPhasesFn?: (phases: PipelinePhase[]) => void,
): PhaseFunctionContext {
  const operation = managed.operation;
  let childCounter = 0;

  // Tag native function-phase emissions with childLabel = phaseLabel so they
  // group into a child-group section in the UI, matching how Claude child
  // processes appear (their childLabel is set by wireChild).
  // runChild / runChildGroup keep their own childLabel via wireChild, but get
  // parentChildLabel = phaseLabel so the UI can nest them under this group.
  const fnExtra = { ...phaseExtra, childLabel: phaseExtra.phaseLabel };
  const childPhaseExtra = { ...phaseExtra, parentChildLabel: phaseExtra.phaseLabel };

  return {
    operationId,
    emitStatus: (msg) => emitStatus(managed, msg, fnExtra),
    emitResult: (msg) => {
      emitEvent(managed, {
        type: "output",
        operationId: managed.operation.id,
        data: JSON.stringify({ type: "result", subtype: "success", result: msg }),
        timestamp: new Date().toISOString(),
        ...fnExtra,
      });
    },
    setWorkspace: (ws) => {
      managed.operation.workspace = ws;
      updateOperationWorkspace(managed.operation.id, ws);
      emitStatus(managed, `__setWorkspace:${ws}`, fnExtra);
    },
    emitAsk: (questions, askOptions) => {
      const toolUseId = `fn-ask-${operationId}-${phaseIndex}-${childCounter++}`;
      emitEvent(managed, {
        type: "output",
        operationId: managed.operation.id,
        data: JSON.stringify({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: toolUseId,
                name: "AskUserQuestion",
                input: {
                  questions: questions.map((q) => ({
                    question: q.question,
                    options: q.options,
                    multiSelect: q.multiSelect ?? false,
                  })),
                  allowFreeText: askOptions?.allowFreeText ?? false,
                },
              },
            ],
          },
        }),
        timestamp: new Date().toISOString(),
        ...fnExtra,
      });
      return new Promise<Record<string, string>>((resolve, reject) => {
        const signal = managed.abortController.signal;
        if (signal.aborted) {
          managed.pendingAsks.delete(toolUseId);
          reject(new DOMException("Operation cancelled", "AbortError"));
          return;
        }
        const onAbort = () => {
          managed.pendingAsks.delete(toolUseId);
          reject(new DOMException("Operation cancelled", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        managed.pendingAsks.set(toolUseId, (answers) => {
          signal.removeEventListener("abort", onAbort);
          // Emit a tool_result event so findPendingAsk marks it answered
          emitEvent(managed, {
            type: "output",
            operationId: managed.operation.id,
            data: JSON.stringify({
              type: "user",
              message: {
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: toolUseId,
                    content: Object.values(answers).join(", "),
                  },
                ],
              },
            }),
            timestamp: new Date().toISOString(),
            ...fnExtra,
          });
          resolve(answers);
        });
      });
    },
    runChild: async (label, prompt, childOptions) => {
      const cid = `${operationId}-phase-${phaseIndex}-fn-${childCounter++}`;
      (operation.children ??= []).push({ id: cid, label, status: "running" });
      const model = resolveModel(managed.operation.type, childOptions?.stepType, childOptions?.model);
      const effort = resolveEffort(managed.operation.type, childOptions?.stepType, childOptions?.effort);
      const cwd = await childCwd(managed, childOptions?.cwd);
      const claudeOpts: RunClaudeOptions | undefined =
        childOptions?.jsonSchema ||
        cwd ||
        childOptions?.addDirs ||
        childOptions?.allowedTools ||
        childOptions?.noTools ||
        childOptions?.disallowedTools ||
        childOptions?.skipAskUserQuestion ||
        childOptions?.appendSystemPromptFile ||
        childOptions?.aiwMcp ||
        model ||
        effort
          ? {
              jsonSchema: childOptions?.jsonSchema,
              cwd,
              addDirs: childOptions?.addDirs,
              allowedTools: childOptions?.allowedTools,
              noTools: childOptions?.noTools,
              disallowedTools: childOptions?.disallowedTools,
              skipAskUserQuestion: childOptions?.skipAskUserQuestion,
              appendSystemPromptFile: childOptions?.appendSystemPromptFile,
              aiwMcp: childOptions?.aiwMcp,
              model,
              effort,
            }
          : undefined;
      const result = await runChildWaitingOutUsageLimit(
        managed,
        cid,
        label,
        () => runClaude(cid, prompt, claudeOpts),
        childPhaseExtra,
        { stepType: childOptions?.stepType, effort },
      );
      if (result.resultText && childOptions?.onResultText) {
        childOptions.onResultText(result.resultText);
      }
      return result.success;
    },
    emitTerminal: (data) => {
      emitEvent(managed, {
        type: "terminal",
        operationId: managed.operation.id,
        data,
        timestamp: new Date().toISOString(),
        ...fnExtra,
      });
    },
    signal: managed.abortController.signal,
    appendPhases: (phases) => {
      if (appendPhasesFn) appendPhasesFn(phases);
    },
    runChildGroup: async (children, options) => {
      const sem = new Semaphore(getMaxGroupConcurrency());
      const run = (child: GroupChild) => {
        return sem.run(async () => {
          // Out of time or cancelled while this one waited for its turn.
          if (managed.abortController.signal.aborted) return false;
          const cid = `${operationId}-phase-${phaseIndex}-fn-${childCounter++}`;
          (operation.children ??= []).push({ id: cid, label: child.label, status: "running" });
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
            cid,
            child.label,
            () => runClaude(cid, child.prompt, claudeOpts),
            childPhaseExtra,
            { stepType: child.stepType, effort },
          );
          if (result.resultText && child.onResultText) {
            child.onResultText(result.resultText);
          }
          return result.success;
        });
      };
      const results = await Promise.all(children.map(run));
      if (!options?.retryFailed || results.every(Boolean) || managed.refused || managed.abortController.signal.aborted)
        return results;
      emitStatus(managed, `Retrying ${results.filter((ok) => !ok).length} failed of ${results.length}`, fnExtra);
      return Promise.all(results.map((ok, i) => ok || run(children[i])));
    },
  };
}
