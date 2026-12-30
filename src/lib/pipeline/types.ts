import type { ClaudeProcess } from "@/types/claude";
import type { OperationEvent, Operation, OperationResultSummary } from "@/types/operation";

export interface ChildProcessEntry {
  process: ClaudeProcess;
  childLabel?: string;
  phaseIndex?: number;
  phaseLabel?: string;
}

export interface ManagedOperation {
  operation: Operation;
  claudeProcess: ClaudeProcess | null;
  childProcesses: Map<string, ChildProcessEntry>;
  events: OperationEvent[];
  listeners: Set<(event: OperationEvent) => void>;
  /** Pending ask resolvers for function-phase emitAsk calls, keyed by toolUseId. */
  pendingAsks: Map<string, (answers: Record<string, string>) => void>;
  /** True when the operation is waiting for user input (AskUserQuestion). */
  hasPendingAsk: boolean;
  /** Abort controller for cancelling function-phase work (e.g. PTY processes). */
  abortController: AbortController;
  /** Someone cancelled the operation, as opposed to a phase running out of time. */
  cancelled?: boolean;
  /** The outcome is recorded; events that still arrive belong in the stored log only. */
  settled?: boolean;
  /** Timestamp (ms) when the operation completed. Used for GC. */
  completedAt?: number;
  /**
   * The operation's results, computed when it completed. `events` is cleared at
   * that point, so this is the only in-memory source for the listing.
   */
  resultSummary?: OperationResultSummary;
  /** A child of the current phase attempt was declined by the model's safety classifier; the phase is then not retried. */
  refused?: boolean;
  /** Time spent waiting for a person's answer, credited back to the phase timeout (`askPausedMs`). */
  askPause?: { since?: number; totalMs: number };
  /** Time children spent waiting out a usage limit, credited back to the phase timeout. */
  usageLimitPause?: {
    active: number;
    since: number;
    totalMs: number;
    /** Epoch ms the latest in-progress wait ends; 0 when nothing is waiting. */
    until: number;
  };
}

export interface WireChildResult {
  success: boolean;
  resultText?: string;
  /** Epoch ms the exhausted allowance resets, when the child failed on a usage limit. */
  usageLimitResetsAt?: number;
}
