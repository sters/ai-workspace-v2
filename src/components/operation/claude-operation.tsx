import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useOperation } from "@/hooks/use-operation";
import { CollapsibleOperationLog } from "./collapsible-operation-log";
import { OperationInputs } from "./operation-inputs";
import { OperationSummary, useNow } from "./operation-summary";
import { Button } from "../shared/buttons/button";
import { Spinner } from "../shared/feedback/spinner";
import type { OperationType, OperationContext } from "@/types/operation";
import { showToast } from "../shared/feedback/toast";
import { retryRequest } from "@/lib/operation-retry";
import { whilePending } from "@/lib/while-pending";

/**
 * Runs one Claude operation and shows its status, log and Cancel / Clear buttons.
 * The caller supplies the trigger UI through the `children` render prop.
 */
export function ClaudeOperation({
  storageKey,
  children,
  onRunningChange,
}: {
  /** Persists the active operation, so returning to the page reconnects to it. Omit to remember nothing. */
  storageKey?: string;
  children: (ctx: OperationContext) => ReactNode;
  /** Called when the running state changes. Useful for coordinating multiple independent operations. */
  onRunningChange?: (running: boolean) => void;
}) {
  const { operation, events, isRunning, start, cancel, reset } = useOperation(storageKey);
  const [loading, setLoading] = useState(false);
  const now = useNow(isRunning ? 1000 : 0);

  const handleStart = async (type: OperationType, body: Record<string, string>) => {
    await whilePending(setLoading, async () => {
      try {
        await start(type, body);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to start the operation", "error");
      }
    });
  };

  const effectiveRunning = isRunning || loading;

  const notifyRunningChange = useEffectEvent((running: boolean) => onRunningChange?.(running));
  useEffect(() => {
    notifyRunningChange(effectiveRunning);
  }, [effectiveRunning]);

  const isDone = !effectiveRunning && operation && (operation.status === "completed" || operation.status === "failed");

  const retryBody = operation && retryRequest(operation);

  const actionButtons = operation && (
    <div className="flex items-center gap-2">
      {isRunning ? (
        <Button variant="destructive-sm" onClick={cancel}>
          Cancel
        </Button>
      ) : (
        <>
          {isDone && retryBody && (
            <Button variant="outline" onClick={() => handleStart(operation.type, retryBody)}>
              Retry
            </Button>
          )}
          <Button variant="ghost" onClick={reset}>
            Clear
          </Button>
        </>
      )}
    </div>
  );

  const statusBlock = operation && (
    <div className="flex items-start gap-2">
      <OperationSummary operation={operation} now={now} />
      <div className="shrink-0">{actionButtons}</div>
    </div>
  );

  const childContent = children({
    start: handleStart,
    reset,
    isRunning: effectiveRunning,
    hasOperation: !!operation,
    workspace: operation?.workspace,
    status: operation?.status,
  });

  const showStarting = effectiveRunning && events.length === 0;

  const startingIndicator = showStarting && (
    <div className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm text-muted-foreground">
      <Spinner />
      Operation starting…
    </div>
  );

  const inputsBlock = operation?.inputs && Object.keys(operation.inputs).length > 0 && (
    <OperationInputs inputs={operation.inputs} />
  );

  return (
    <div className="space-y-3">
      {childContent}
      {statusBlock}
      {inputsBlock}
      {startingIndicator}
      {operation && events.length > 0 && (
        <CollapsibleOperationLog operation={operation} isRunning={isRunning} events={events} />
      )}
    </div>
  );
}
