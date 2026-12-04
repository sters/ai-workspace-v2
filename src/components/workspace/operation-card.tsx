import { useState, useMemo } from "react";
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
import { extractResultSummary } from "@/lib/parsers/stream";
import type { OperationCardProps } from "@/types/components";
import type { OperationResult } from "@/types/operation";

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

  // Only connect SSE when expanded (for log viewing)
  const sseOperationId = expanded ? operation.id : null;
  const { events, connected } = useSSE(sseOperationId);

  const livePhases = useMemo(
    () => parsePhaseUpdatesFromEvents(events),
    [events],
  );

  // Detect live status from SSE (complete event)
  const liveStatus = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev.type === "complete" && !ev.childLabel) {
        try {
          const d = JSON.parse(ev.data);
          return d.exitCode === 0 ? "completed" : "failed";
        } catch {
          return "failed";
        }
      }
    }
    return operation.status;
  }, [events, operation.status]);

  // Detect pending ask from SSE events (lightweight check on raw events)
  const liveHasPendingAsk = useMemo(() => {
    if (liveStatus !== "running") return false;
    const askIds = new Set<string>();
    const answeredIds = new Set<string>();
    for (const ev of events) {
      if (ev.type !== "output") continue;
      if (ev.data.includes('"AskUserQuestion"')) {
        try {
          const parsed = JSON.parse(ev.data);
          if (parsed.type === "assistant" && Array.isArray(parsed.message?.content)) {
            for (const block of parsed.message.content) {
              if (block.type === "tool_use" && block.name === "AskUserQuestion") {
                askIds.add(block.id);
              }
            }
          }
        } catch { /* ignore */ }
      }
      if (ev.data.includes('"tool_result"')) {
        try {
          const parsed = JSON.parse(ev.data);
          if (parsed.type === "user" && Array.isArray(parsed.message?.content)) {
            for (const block of parsed.message.content) {
              if (block.type === "tool_result" && block.tool_use_id) {
                answeredIds.add(block.tool_use_id);
              }
            }
          }
        } catch { /* ignore */ }
      }
    }
    for (const id of askIds) {
      if (!answeredIds.has(id)) return true;
    }
    return false;
  }, [events, liveStatus]);

  const effectiveOperation = useMemo(() => ({
    ...operation,
    status: liveStatus,
    ...(livePhases && { currentPhase: livePhases.find((p) => p.status === "running") }),
    hasPendingAsk: liveHasPendingAsk || operation.hasPendingAsk,
  }), [operation, liveStatus, livePhases, liveHasPendingAsk]);
  const effectiveIsRunning = liveStatus === "running" && (connected || isRunning);

  // A phase that fanned out over the repositories has one result per repository,
  // and `resultSummary.content` alone is whichever of them finished last. The
  // stream is what carries all of them, so it wins whenever it is loaded — the
  // list item is a collapsed card's only source, and a summary without
  // per-child results holds just the last one.
  const results = useMemo<OperationResult[]>(() => {
    const summary = (events.length > 0 ? extractResultSummary(events) : undefined)
      ?? operation.resultSummary;
    if (!summary) return [];
    const { content, cost, duration } = summary;
    return summary.results ?? [{ content, cost, duration }];
  }, [events, operation.resultSummary]);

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
                operation.type !== "delete" && operation.type !== "slack-chat" && (
                  <Button
                    variant="outline"
                    disabled={retrying}
                    onClick={async () => {
                      setRetrying(true);
                      try {
                        // An autonomous run started from init has its workspace once
                        // init created it; replaying init would create another.
                        const resumesWorkspace =
                          operation.type === "autonomous" &&
                          operation.inputs?.startWith === "init" &&
                          !!operation.workspace;
                        await onStartOperation(operation.type, {
                          workspace: operation.workspace,
                          ...operation.inputs,
                          ...(resumesWorkspace && { startWith: "execute" }),
                        });
                      } finally {
                        setRetrying(false);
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
          <OperationLog
            operationId={operation.id}
            events={events}
            isRunning={effectiveIsRunning}
          />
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
              <ResultBox
                content={result.content}
                cost={result.cost}
                duration={result.duration}
              />
            </div>
          ))}
        </div>
      )}

    </Card>
  );
}
