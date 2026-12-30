import { useState } from "react";
import Link from "@/lib/router/link";
import { OperationSummary, useNow } from "@/components/operation/operation-summary";
import { OperationInputs } from "@/components/operation/operation-inputs";
import { OperationLog } from "@/components/operation/log";
import { Button, buttonVariants } from "@/components/shared/buttons/button";
import { Card } from "@/components/shared/containers/card";
import { Spinner } from "@/components/shared/feedback/spinner";
import { ResultBox } from "@/components/shared/feedback/result-box";
import { useSSE } from "@/hooks/use-sse";
import { parsePhaseUpdatesFromEvents } from "@/lib/parse-phase-updates";
import { eventLogEntries, extractResultSummary } from "@/lib/parsers/stream";
import type { OperationCardProps } from "@/types/components";
import type { OperationEvent, OperationResult } from "@/types/operation";
import { showToast } from "@/components/shared/feedback/toast";
import { retryRequest } from "@/lib/operation-retry";
import { whilePending } from "@/lib/while-pending";

/** How the pipeline ended, or null while its own complete event has not come. */
function readSettledStatus(events: OperationEvent[]): "completed" | "failed" | null {
  const complete = events.findLast((ev) => ev.type === "complete" && !ev.childLabel);
  if (!complete) return null;
  try {
    return JSON.parse(complete.data).exitCode === 0 ? "completed" : "failed";
  } catch {
    return "failed";
  }
}

function hasUnansweredAsk(events: OperationEvent[]): boolean {
  const askIds = new Set<string>();
  const answeredIds = new Set<string>();
  for (const ev of events) {
    if (ev.type !== "output") continue;
    for (const entry of eventLogEntries(ev)) {
      if (entry.kind === "ask") askIds.add(entry.toolId);
      else if (entry.kind === "tool_result") answeredIds.add(entry.toolId);
    }
  }
  for (const id of askIds) {
    if (!answeredIds.has(id)) return true;
  }
  return false;
}

export function OperationCard({
  operation,
  onStartOperation,
  onCancel,
  defaultExpanded,
  viewHref,
}: OperationCardProps) {
  const isRunning = operation.status === "running";
  const isDone = operation.status === "completed" || operation.status === "failed";
  const [expanded, setExpanded] = useState(defaultExpanded ?? isRunning);
  const [retrying, setRetrying] = useState(false);
  const now = useNow(isRunning ? 1000 : 0);
  const retryBody = retryRequest(operation);

  // Only connect SSE when expanded (for log viewing)
  const sseOperationId = expanded ? operation.id : null;
  const { events, connected } = useSSE(sseOperationId);

  const livePhases = parsePhaseUpdatesFromEvents(events);

  // Detect live status from SSE (complete event)
  const liveStatus = readSettledStatus(events) ?? operation.status;

  // Detect pending ask from SSE events (lightweight check on raw events)
  const liveHasPendingAsk = liveStatus === "running" && hasUnansweredAsk(events);

  // The stream does not say when a phase started or how long it may take.
  const livePhase = livePhases?.find((p) => p.status === "running");
  const listedPhase = operation.currentPhase?.index === livePhase?.index ? operation.currentPhase : undefined;

  const effectiveOperation = {
    ...operation,
    status: liveStatus,
    ...(livePhases && { currentPhase: livePhase && { ...listedPhase, ...livePhase } }),
    // The listing may be from before the question was answered.
    hasPendingAsk: events.length > 0 ? liveHasPendingAsk : operation.hasPendingAsk,
  };
  const effectiveIsRunning = liveStatus === "running" && (connected || isRunning);

  // A phase that fanned out over the repositories has one result per repository,
  // and `resultSummary.content` alone is whichever of them finished last. The
  // stream is what carries all of them, so it wins whenever it is loaded — the
  // list item is a collapsed card's only source, and a summary without
  // per-child results holds just the last one.
  const summary = (events.length > 0 ? extractResultSummary(events) : undefined) ?? operation.resultSummary;
  const results: OperationResult[] = summary
    ? (summary.results ?? [{ content: summary.content, cost: summary.cost, duration: summary.duration }])
    : [];

  return (
    <Card variant="flush">
      <div className="flex items-center gap-2 p-3">
        <Button
          variant="ghost-toggle"
          onClick={() => setExpanded(!expanded)}
          className="shrink-0"
          aria-label={expanded ? "Collapse operation" : "Expand operation"}
        >
          {expanded ? "\u25BC" : "\u25B6"}
        </Button>
        <OperationSummary operation={effectiveOperation} now={now} />
        <div className="flex shrink-0 items-center gap-2">
          {effectiveIsRunning ? (
            <Button variant="destructive-sm" onClick={() => onCancel(operation.id)}>
              Cancel
            </Button>
          ) : isDone ? (
            <>
              {viewHref ? (
                <Link href={viewHref} className={buttonVariants("outline")}>
                  View
                </Link>
              ) : (
                retryBody && (
                  <Button
                    variant="outline"
                    disabled={retrying}
                    onClick={async () => {
                      try {
                        await whilePending(setRetrying, () => onStartOperation(operation.type, retryBody));
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : "Failed to start the operation", "error");
                      }
                    }}
                  >
                    {retrying ? "Starting…" : "Retry"}
                  </Button>
                )
              )}
            </>
          ) : null}
        </div>
      </div>

      {expanded && operation.inputs && Object.keys(operation.inputs).length > 0 && (
        <div className="border-t p-3">
          <OperationInputs inputs={operation.inputs} />
        </div>
      )}

      {expanded && events.length > 0 && (
        <div className="border-t p-3">
          <OperationLog operationId={operation.id} events={events} isRunning={effectiveIsRunning} />
        </div>
      )}

      {expanded && effectiveIsRunning && events.length === 0 && (
        <div className="border-t p-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            Operation starting…
          </div>
        </div>
      )}

      {/* Result summary (always visible when done, even when collapsed) */}
      {!effectiveIsRunning && results.length > 0 && (
        <div className="space-y-2 border-t p-3">
          {results.map((result, i) => (
            <div key={result.label ?? i}>
              {results.length > 1 && result.label && (
                <div className="mb-1 text-xs text-muted-foreground">{result.label}</div>
              )}
              <ResultBox content={result.content} cost={result.cost} duration={result.duration} />
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
