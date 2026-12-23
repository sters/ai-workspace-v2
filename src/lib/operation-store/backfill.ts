import type { OperationEvent, OperationResultSummary } from "@/types/operation";
import { extractResultSummary } from "../parsers/stream";
import { getEvents, fillMissingOperationResultSummary } from "../db";
import { validateId } from "./constants";

/**
 * Derive a settled operation's result from its persisted events and record it, for
 * an operation that never reached `markComplete` (the server was killed mid-run) or
 * whose write failed. Without it a collapsed card shows no result, since it reads
 * only the stored summary.
 *
 * Returns the summary when one was written. A row that already has one is kept.
 */
export function backfillResultSummary(
  operationId: string,
  events?: OperationEvent[],
): OperationResultSummary | undefined {
  if (!validateId(operationId)) return undefined;

  const summary = extractResultSummary(events ?? getEvents(operationId));
  if (!summary) return undefined;

  return fillMissingOperationResultSummary(operationId, summary) ? summary : undefined;
}
