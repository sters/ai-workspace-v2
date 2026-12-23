import { getConfig, getOperationConfig } from "@/lib/config";
import type { OperationType } from "@/types/operation";

/** Get the current max concurrent operations limit (reads config at call time). */
export function getMaxConcurrentOperations(): number {
  return getConfig().operations.maxConcurrent;
}

/**
 * Max Claude children started concurrently within one parallel group. Read at call
 * time, by `runGroupPhase` and `ctx.runChildGroup`. Clamped to >= 1 because
 * `new Semaphore(n)` throws below that.
 */
export function getMaxGroupConcurrency(): number {
  return Math.max(1, Math.floor(getConfig().operations.maxGroupConcurrency));
}

/**
 * Wall-clock allowance per TODO item of batch capacity in an execute phase.
 *
 * Keep it loose: a phase that times out is retried from scratch on the same
 * budget, while a batch that finishes early just proceeds.
 */
export const PER_ITEM_BUDGET_MS = 3 * 60 * 1000;

/**
 * Batch count an execute phase is budgeted to cover when the real count isn't
 * known until run time — which is the case for `autonomous`, whose cycle phases
 * are built before any TODO file is read.
 */
export const ROUTINE_BATCH_COUNT = 2;

/**
 * Budget for an execute phase covering `batchCount` batches of `batchSize`.
 *
 * Sized per item of batch capacity, not per batch, so raising `batchSize` does not
 * shrink the budget for the same work. Rounding up to whole batches over-allocates.
 *
 * Used by `buildExecutePipeline` and by `autonomous`'s cycle phase, whose budget is
 * the only one that applies because `runSubPhases` ignores the inner ones.
 */
export function executePhaseBudgetMs(batchCount: number, batchSize: number): number {
  return Math.max(1, batchCount) * batchSize * PER_ITEM_BUDGET_MS + 5 * 60 * 1000;
}

export class ConcurrencyLimitError extends Error {
  constructor(
    running: number,
    message = `Too many concurrent operations (${running}/${getMaxConcurrentOperations()}). Try again later.`,
  ) {
    super(message);
    this.name = "ConcurrencyLimitError";
  }
}

/**
 * The workspace, or the repository the operation targets, already has a
 * running operation. A `ConcurrencyLimitError` so every route refuses it the
 * same way.
 */
export class WorkspaceBusyError extends ConcurrencyLimitError {
  constructor(workspace: string, runningType: OperationType) {
    super(0, `A ${runningType} operation is already running on ${workspace}. Wait for it to finish.`);
    this.name = "WorkspaceBusyError";
  }
}

/** Get timeout defaults for a specific operation type (respects per-type overrides). */
export function getTimeoutDefaults(type: OperationType): { claudeMs: number; functionMs: number } {
  const cfg = getOperationConfig(type);
  return {
    claudeMs: cfg.claudeTimeoutMinutes * 60 * 1000,
    functionMs: cfg.functionTimeoutMinutes * 60 * 1000,
  };
}
