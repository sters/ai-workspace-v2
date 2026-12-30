import type { OperationEvent } from "@/types/operation";
import type { ManagedOperation } from "./types";
import { sendAskNotification, sendCompletionNotification } from "@/lib/web-push";
import { appendEvents, bufferEvent, stopAutoFlush } from "@/lib/db";
import { extractResultSummary } from "@/lib/parsers/stream";

/** Set whether the operation waits on a person's answer, timing the wait. */
export function setPendingAsk(managed: ManagedOperation, pending: boolean) {
  const pause = (managed.askPause ??= { totalMs: 0 });
  if (pending && pause.since === undefined) pause.since = Date.now();
  if (!pending && pause.since !== undefined) {
    pause.totalMs += Date.now() - pause.since;
    pause.since = undefined;
  }
  managed.hasPendingAsk = pending;
}

/** Total time the operation has waited on answers, including a wait still in progress. */
export function askPausedMs(managed: ManagedOperation): number {
  const pause = managed.askPause;
  if (!pause) return 0;
  return pause.totalMs + (pause.since !== undefined ? Date.now() - pause.since : 0);
}

export function emitEvent(managed: ManagedOperation, event: OperationEvent) {
  // A cancelled child writes on for a moment. In memory such a line would stand
  // in for the whole stored log, and nothing flushes its buffer any more.
  if (managed.settled) {
    try {
      appendEvents([event]);
    } catch (err) {
      console.warn("[pipeline] Failed to store a late event:", err);
    }
    return;
  }

  managed.events.push(event);
  if (managed.events.length > 5000) {
    managed.events = managed.events.slice(-3000);
  }

  bufferEvent(managed.operation.id, event);

  if (event.type === "output" && event.data.includes('"AskUserQuestion"')) {
    try {
      const parsed = JSON.parse(event.data);
      if (parsed.type === "assistant" && Array.isArray(parsed.message?.content)) {
        for (const block of parsed.message.content) {
          if (block.type === "tool_use" && block.name === "AskUserQuestion") {
            setPendingAsk(managed, true);
            sendAskNotification(managed.operation.id, managed.operation.workspace ?? undefined);
            break;
          }
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  for (const listener of managed.listeners) {
    listener(event);
  }
}

export function emitStatus(
  managed: ManagedOperation,
  message: string,
  extra?: { childLabel?: string; phaseIndex?: number; phaseLabel?: string },
) {
  emitEvent(managed, {
    type: "status",
    operationId: managed.operation.id,
    data: message,
    timestamp: new Date().toISOString(),
    childLabel: extra?.childLabel,
    phaseIndex: extra?.phaseIndex,
    phaseLabel: extra?.phaseLabel,
  });
}

export function markComplete(managed: ManagedOperation, success: boolean) {
  if (managed.operation.status !== "running") return;
  managed.operation.status = success ? "completed" : "failed";
  managed.operation.completedAt = new Date().toISOString();
  managed.completedAt = Date.now();

  // A scheduled run that succeeds sends its own notice carrying what it found.
  if (managed.operation.type !== "scheduled-task" || !success) {
    sendCompletionNotification(managed.operation.id, success, managed.operation.workspace ?? undefined);
  }

  // Emit the complete event BEFORE clearing listeners so SSE clients receive it
  emitEvent(managed, {
    type: "complete",
    operationId: managed.operation.id,
    data: JSON.stringify({ exitCode: success ? 0 : 1 }),
    timestamp: new Date().toISOString(),
  });

  stopAutoFlush(managed.operation.id);

  // The listing renders a completed operation's result without the card being
  // expanded, and this managed entry is what it reads until GC drops it. The
  // events it comes from are cleared below, so it is extracted here — and the
  // row is written from this same value, so memory and disk cannot disagree.
  managed.resultSummary = extractResultSummary(managed.events);
  const operationSnapshot = { ...managed.operation };
  const summarySnapshot = managed.resultSummary;
  // Clear events synchronously to avoid a data loss window. Late-connecting
  // SSE clients will query events from SQLite via getOperationEvents.
  managed.events.length = 0;
  // Persist operation metadata (status, completedAt, resultSummary) to SQLite.
  // Events are already flushed above, so this only updates the operation row.
  import("../operation-store")
    .then(({ writeOperationLog }) => {
      writeOperationLog(operationSnapshot, summarySnapshot);
    })
    .catch((err) => console.warn("[pipeline] Failed to persist operation log:", err));

  managed.childProcesses.clear();
  managed.pendingAsks.clear();
  managed.listeners.clear();
  managed.claudeProcess = null;
  managed.settled = true;
}
