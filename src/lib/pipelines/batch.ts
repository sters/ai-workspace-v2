import { CYCLE_BUDGETS_MS, executeCycleBudgetMs } from "@/lib/pipeline/constants";
import { getReviewSessions } from "@/lib/workspace/reader";
import { buildInitPipeline } from "./init";
import { buildExecutePipeline } from "./execute";
import { buildReviewPipeline } from "./review";
import { buildCreatePrPipeline } from "./create-pr";
import { buildUpdateTodoPipeline } from "./update-todo";
import { runSubPhases } from "./actions/run-sub-phases";
import { resolveWorkspace } from "./actions/resolve-workspace";
import type { PipelinePhase } from "@/types/pipeline";
import type { InteractionLevel } from "@/types/prompts";

type BatchMode = "execute-review" | "execute-pr" | "execute-review-pr-gated" | "execute-review-pr";

const DEFAULT_UPDATE_TODO_INSTRUCTION = "Update TODO item statuses to reflect current implementation progress.";

export function buildBatchPipeline(input: {
  mode: BatchMode;
  startWith: "init" | "update-todo" | "execute";
  description?: string;
  workspace?: string;
  instruction?: string;
  draft?: boolean;
  interactionLevel?: InteractionLevel;
  repo?: string;
}): PipelinePhase[] {
  const { mode, startWith, description, workspace, instruction, draft, interactionLevel, repo } = input;
  const phases: PipelinePhase[] = [];

  if (startWith === "init") {
    // Inline all init phases — they share closures for wsName etc.
    phases.push(...buildInitPipeline(description ?? "", interactionLevel));
  } else if (startWith === "update-todo") {
    phases.push({
      kind: "function",
      label: "Update TODOs",
      timeoutMs: CYCLE_BUDGETS_MS.updateTodo,
      fn: async (ctx) => {
        const ws = workspace!;
        const subPhases = await buildUpdateTodoPipeline({
          workspace: ws,
          instruction: instruction || DEFAULT_UPDATE_TODO_INSTRUCTION,
          repo,
        });
        return runSubPhases(ctx, subPhases);
      },
    });
  }

  phases.push({
    kind: "function",
    label: "Execute",
    timeoutMs: executeCycleBudgetMs(),
    fn: async (ctx) => {
      const ws = resolveWorkspace(ctx.operationId, workspace);
      if (!ws) {
        ctx.emitStatus("No workspace found — cannot execute");
        return false;
      }
      ctx.emitStatus(`Executing workspace: ${ws}`);

      const subPhases = await buildExecutePipeline({ workspace: ws, repository: repo });
      return runSubPhases(ctx, subPhases);
    },
  });

  const includeReview = mode !== "execute-pr";
  if (includeReview) {
    phases.push({
      kind: "function",
      label: "Review",
      timeoutMs: CYCLE_BUDGETS_MS.review,
      fn: async (ctx) => {
        const ws = resolveWorkspace(ctx.operationId, workspace);
        ctx.emitStatus(`Reviewing workspace: ${ws}`);

        const subPhases = await buildReviewPipeline({ workspace: ws, repository: repo });
        return runSubPhases(ctx, subPhases);
      },
    });
  }

  let skipPr = false;

  if (mode === "execute-review-pr-gated") {
    phases.push({
      kind: "function",
      label: "Check review results",
      fn: async (ctx) => {
        const ws = resolveWorkspace(ctx.operationId, workspace);
        const sessions = await getReviewSessions(ws);
        if (sessions.length === 0) {
          ctx.emitStatus("No review sessions found — skipping PR creation");
          skipPr = true;
          return true;
        }
        const latest = sessions[0]; // already sorted newest-first
        if (latest.critical > 0) {
          ctx.emitStatus(`Review found ${latest.critical} critical issue(s) — skipping PR creation`);
          ctx.emitResult(`Review gate: **${latest.critical} critical issue(s)** detected. PR creation skipped.`);
          skipPr = true;
        } else {
          ctx.emitStatus("Review passed — no critical issues, proceeding to PR");
        }
        return true;
      },
    });
  }

  const includePr = mode !== "execute-review";
  if (includePr) {
    phases.push({
      kind: "function",
      label: "Create PR",
      timeoutMs: 25 * 60 * 1000,
      fn: async (ctx) => {
        if (skipPr) {
          ctx.emitStatus("PR creation skipped due to review gate");
          return true;
        }
        const ws = resolveWorkspace(ctx.operationId, workspace);
        ctx.emitStatus(`Creating PR for workspace: ${ws}`);

        const subPhases = await buildCreatePrPipeline({
          workspace: ws,
          draft: draft !== false,
          repository: repo,
        });
        return runSubPhases(ctx, subPhases);
      },
    });
  }

  return phases;
}
