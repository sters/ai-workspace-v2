import type { ClaudeEffort, ClaudeProcess } from "@/types/claude";
import type { StepType } from "@/types/pipeline";
import { insertClaudeRun } from "@/lib/db";
import { parseRunUsage, type RunUsage } from "@/lib/parsers/run-usage";
import { priceRun } from "@/lib/pricing";
import type { OperationEvent } from "@/types/operation";
import type { ManagedOperation, WireChildResult } from "./types";
import { emitEvent, emitStatus, setPendingAsk } from "./events";

/**
 * Recompute managed.hasPendingAsk from the event stream, mirroring the client's
 * findPendingAsk() in src/components/operation/log/display-nodes.ts: a pending
 * ask exists only if some AskUserQuestion tool_use has no matching tool_result
 * AND its emitting child process has not already finished. This keeps the
 * server flag (which drives the dashboard "asking" badge) consistent with what
 * the UI actually renders, including across concurrent children.
 */
export function recomputeHasPendingAsk(managed: ManagedOperation): void {
  const answeredIds = new Set<string>();
  // Ordered markers of asks and child completions as they appear in the stream.
  // Order matters: a completion only dismisses asks that came BEFORE it. Child
  // labels are reused across autonomous cycles (the same repo runs in Cycle 1
  // and Cycle 2), so an earlier-cycle completion must not suppress a genuine
  // pending ask emitted by the same label in a later cycle.
  type Marker = { kind: "ask"; id: string; childLabel?: string } | { kind: "finish"; childLabel: string };
  const markers: Marker[] = [];

  for (const evt of managed.events) {
    if (evt.type === "complete" && evt.childLabel) {
      markers.push({ kind: "finish", childLabel: evt.childLabel });
    }
    try {
      const data = JSON.parse(evt.data);
      if (data.type === "result" && evt.childLabel) {
        markers.push({ kind: "finish", childLabel: evt.childLabel });
      } else if (data.type === "user") {
        for (const block of data.message?.content ?? []) {
          if (block.type === "tool_result") answeredIds.add(block.tool_use_id);
        }
      } else if (data.type === "assistant") {
        for (const block of data.message?.content ?? []) {
          if (block.type === "tool_use" && block.name === "AskUserQuestion") {
            markers.push({ kind: "ask", id: block.id, childLabel: evt.childLabel });
          }
        }
      }
    } catch {
      // ignore parse errors (non-JSON status/terminal payloads)
    }
  }

  // Walk backward; a childLabel seen finishing later in the stream marks any
  // earlier same-label ask as stale.
  const finishedAfter = new Set<string>();
  let pending = false;
  for (let i = markers.length - 1; i >= 0; i--) {
    const m = markers[i];
    if (m.kind === "finish") {
      finishedAfter.add(m.childLabel);
      continue;
    }
    if (!answeredIds.has(m.id) && !(m.childLabel && finishedAfter.has(m.childLabel))) {
      pending = true;
      break;
    }
  }
  setPendingAsk(managed, pending);
}

/**
 * Emit synthetic tool_result events for any unanswered AskUserQuestion from a
 * specific childLabel. This ensures findPendingAsk() on the client won't keep
 * showing stale ask inputs after the child process has finished.
 */
function dismissPendingAsksForChild(
  managed: ManagedOperation,
  childLabel: string,
  phaseExtra?: { phaseIndex?: number; phaseLabel?: string; parentChildLabel?: string },
): void {
  const answeredIds = new Set<string>();
  const pendingAskIds: string[] = [];

  for (const evt of managed.events) {
    if (evt.childLabel !== childLabel) continue;
    try {
      const data = JSON.parse(evt.data);
      if (data.type === "user") {
        for (const block of data.message?.content ?? []) {
          if (block.type === "tool_result") answeredIds.add(block.tool_use_id);
        }
      } else if (data.type === "assistant") {
        for (const block of data.message?.content ?? []) {
          if (block.type === "tool_use" && block.name === "AskUserQuestion") {
            pendingAskIds.push(block.id);
          }
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  for (const toolId of pendingAskIds) {
    if (answeredIds.has(toolId)) continue;
    emitEvent(managed, {
      type: "output",
      operationId: managed.operation.id,
      data: JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: toolId,
              content: "(dismissed — child process ended)",
            },
          ],
        },
      }),
      timestamp: new Date().toISOString(),
      childLabel,
      ...(phaseExtra?.phaseIndex !== undefined && { phaseIndex: phaseExtra.phaseIndex }),
      ...(phaseExtra?.phaseLabel && { phaseLabel: phaseExtra.phaseLabel }),
      ...(phaseExtra?.parentChildLabel && { parentChildLabel: phaseExtra.parentChildLabel }),
    });
  }

  // Recompute the global flag from the full event stream: another child may
  // still be waiting on its own ask.
  recomputeHasPendingAsk(managed);
}

/** Reset time (epoch ms) of a `rate_limit_event` the CLI emits when it refuses a request. */
function parseRejectedResetsAt(data: string): number | undefined {
  try {
    const info = JSON.parse(data).rate_limit_info;
    if (info?.status === "rejected" && typeof info.resetsAt === "number") return info.resetsAt * 1000;
  } catch {
    // not a stream-json line
  }
  return undefined;
}

/** Whether a stream line is a result the model's safety classifier cut short; the CLI can report it as a success. */
function isRefusedResult(data: string): boolean {
  if (!data.includes('"refusal"')) return false;
  try {
    const json = JSON.parse(data);
    return json.type === "result" && json.stop_reason === "refusal";
  } catch {
    return false;
  }
}

/**
 * Usage of a child killed before its `result` line, which is what carries the
 * CLI's own totals: each response's usage, by message id since the CLI repeats
 * it per content block. Output is a floor, counted when a response starts.
 */
class PartialUsage {
  private readonly byMessage = new Map<string, { model: string; usage: Record<string, unknown> }>();
  private readonly startedAt = Date.now();

  add(data: string): void {
    if (!data.startsWith('{"type":"assistant"')) return;
    try {
      const { message } = JSON.parse(data);
      if (message?.id && message.usage && message.model !== "<synthetic>") this.byMessage.set(message.id, message);
    } catch {
      // not a stream-json line
    }
  }

  total(): RunUsage | undefined {
    const messages = [...this.byMessage.values()];
    if (messages.length === 0) return undefined;
    const sum = (key: string) => messages.reduce((n, m) => n + (Number(m.usage[key]) || 0), 0);
    const tokens = {
      model: messages[0].model,
      inputTokens: sum("input_tokens"),
      cacheCreationTokens: sum("cache_creation_input_tokens"),
      cacheReadTokens: sum("cache_read_input_tokens"),
      outputTokens: sum("output_tokens"),
    };
    return {
      ...tokens,
      costUsd: priceRun({ ...tokens, costUsd: 0 }, "1h"),
      durationMs: Date.now() - this.startedAt,
      numTurns: messages.length,
    };
  }
}

/** What the caller resolved for a child, recorded alongside its cost. */
export interface ChildRunInfo {
  stepType?: StepType;
  effort?: ClaudeEffort;
}

function recordRunCost(
  managed: ManagedOperation,
  childLabel: string,
  usage: RunUsage,
  phaseExtra: { phaseLabel?: string } | undefined,
  run: ChildRunInfo | undefined,
): void {
  try {
    insertClaudeRun({
      operationId: managed.operation.id,
      operationType: managed.operation.type,
      workspace: managed.operation.workspace,
      phaseLabel: phaseExtra?.phaseLabel ?? null,
      childLabel,
      stepType: run?.stepType ?? null,
      effort: run?.effort ?? null,
      ...usage,
    });
  } catch (err) {
    console.warn(`[wire-child] Failed to record run cost for ${childLabel}:`, err);
  }
}

/**
 * Wire a child ClaudeProcess to the parent ManagedOperation.
 * Tags every event with childLabel (and optional phaseExtra) and updates child status on completion.
 */
export function wireChild(
  managed: ManagedOperation,
  childId: string,
  childLabel: string,
  process: ClaudeProcess,
  phaseExtra?: { phaseIndex?: number; phaseLabel?: string; parentChildLabel?: string },
  run?: ChildRunInfo,
): Promise<WireChildResult> {
  managed.childProcesses.set(childId, {
    process,
    childLabel,
    phaseIndex: phaseExtra?.phaseIndex,
    phaseLabel: phaseExtra?.phaseLabel,
  });
  emitStatus(managed, "Initializing...", { childLabel, ...phaseExtra });

  // If the ClaudeProcess supports process tracking (CLI backend),
  // register a callback so that when submitAnswer spawns a new subprocess,
  // the childProcesses entry stays current. This ensures the timeout handler
  // can find and kill the resumed process.
  if ("onProcessSpawned" in process && typeof process.onProcessSpawned === "function") {
    // The ClaudeProcess wrapper's kill() already uses the closure variable
    // currentProc, so the entry in childProcesses doesn't need updating for
    // kill to work. However, registering the callback ensures any future
    // tracking code that accesses the raw subprocess will have the right ref.
    (process as ClaudeProcess & { onProcessSpawned: (cb: (p: unknown) => void) => void }).onProcessSpawned(() => {
      // Re-register the entry so it's visible for any future lookups.
      // The ClaudeProcess wrapper itself hasn't changed, just the internal subprocess.
      if (!managed.childProcesses.has(childId)) {
        managed.childProcesses.set(childId, {
          process,
          childLabel,
          phaseIndex: phaseExtra?.phaseIndex,
          phaseLabel: phaseExtra?.phaseLabel,
        });
      }
    });
  }

  return new Promise<WireChildResult>((resolve) => {
    let resolved = false;
    let rejectedResetsAt: number | undefined;
    let refused = false;
    let costRecorded = false;
    const partial = new PartialUsage();
    const recordPartialCost = () => {
      const usage = costRecorded ? undefined : partial.total();
      if (usage) recordRunCost(managed, childLabel, usage, phaseExtra, run);
    };
    const signal = managed.abortController.signal;

    // Abort listener — cleaned up when the complete event fires
    const onAbort = () => {
      if (resolved) return;
      resolved = true;
      process.kill();
      recordPartialCost();
      dismissPendingAsksForChild(managed, childLabel, phaseExtra);
      const child = managed.operation.children?.find((c) => c.id === childId);
      if (child) child.status = "failed";
      managed.childProcesses.delete(childId);
      resolve({ success: false, resultText: undefined });
    };

    process.onEvent((event) => {
      const tagged: OperationEvent = {
        ...event,
        operationId: managed.operation.id,
        childLabel,
        ...phaseExtra,
      };
      emitEvent(managed, tagged);

      // After an abort the partial cost is already on record.
      if (event.type === "output" && !resolved) {
        partial.add(event.data);
        const usage = parseRunUsage(event.data);
        if (usage) {
          costRecorded = true;
          recordRunCost(managed, childLabel, usage, phaseExtra, run);
        }
      }

      if (event.type === "output" && isRefusedResult(event.data)) {
        refused = true;
        managed.refused = true;
        emitStatus(managed, "The model declined this request (safety classifier); not retrying it", {
          childLabel,
          ...phaseExtra,
        });
      }

      if (event.type === "output" && event.data.includes('"rate_limit_event"')) {
        rejectedResetsAt = parseRejectedResetsAt(event.data) ?? rejectedResetsAt;
      }

      if (event.type === "complete") {
        if (resolved) return;
        resolved = true;
        // Remove abort listener to avoid holding references after completion
        signal.removeEventListener("abort", onAbort);
        recordPartialCost();
        // Wrap JSON.parse in try/catch so a single malformed event
        // doesn't crash the entire operation.
        let success: boolean;
        try {
          const data = JSON.parse(event.data);
          success = data.exitCode === 0 && !refused;
        } catch (err) {
          console.warn(`[wire-child] Failed to parse complete event data for ${childId}:`, err);
          success = false;
        }
        dismissPendingAsksForChild(managed, childLabel, phaseExtra);
        const child = managed.operation.children?.find((c) => c.id === childId);
        if (child) child.status = success ? "completed" : "failed";
        managed.childProcesses.delete(childId);
        resolve({
          success,
          resultText: refused ? undefined : process.getResultText(),
          ...(!success && rejectedResetsAt !== undefined && { usageLimitResetsAt: rejectedResetsAt }),
        });
      }
    });

    // If the operation is cancelled, resolve immediately as failed
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}
