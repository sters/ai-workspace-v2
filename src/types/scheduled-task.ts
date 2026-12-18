import { CLAUDE_EFFORTS, type ClaudeEffort, type ClaudeModel } from "./claude";

/**
 * What a due occurrence does while the task's previous run is still going:
 * `skip` drops it, `parallel` starts another run beside it, `queue` runs once
 * the previous run finishes (any number of occurrences coalesce into one).
 */
export const SCHEDULED_TASK_OVERLAPS = ["skip", "parallel", "queue"] as const;
export type ScheduledTaskOverlap = (typeof SCHEDULED_TASK_OVERLAPS)[number];

/**
 * `workflow` runs `steps` in order as one operation in the web server;
 * `command` runs `prompt` as a shell command in the worker, recording no operation.
 */
export const SCHEDULED_TASK_KINDS = ["workflow", "command"] as const;
export type ScheduledTaskKind = (typeof SCHEDULED_TASK_KINDS)[number];

export const SCHEDULED_TASK_EFFORTS = Object.values(CLAUDE_EFFORTS);

export const SCHEDULED_TASK_STEP_KINDS = ["command", "prompt"] as const;
export type ScheduledTaskStepKind = (typeof SCHEDULED_TASK_STEP_KINDS)[number];

/**
 * One step of a workflow. Each step gets the previous step's output: a
 * `command` (`sh -c run`) on stdin, a `prompt` (an instruction an agent carries
 * out) in its prompt. A command's stdout is its output, and a command that
 * prints nothing ends the run as having nothing to do; a prompt's output is its
 * summary and details.
 */
export interface ScheduledTaskStep {
  kind: ScheduledTaskStepKind;
  run: string;
  /**
   * `prompt` only: null leaves the step to the configured / step default
   * (`resolveModel`, `resolveEffort`). The model is one of `claude.models`.
   */
  model?: ClaudeModel | null;
  effort?: ClaudeEffort | null;
}

export interface ScheduledTask {
  id: number;
  title: string;
  /** The request as the person wrote it, before planning. */
  request: string;
  kind: ScheduledTaskKind;
  /** `command` only: the shell command; empty for a workflow. */
  prompt: string;
  /** `workflow` only: run in order; empty for a command. */
  steps: ScheduledTaskStep[];
  /** Five-field cron expression, in the server's local time. */
  cron: string;
  overlap: ScheduledTaskOverlap;
  enabled: boolean;
  /** `workflow` only: push each successful run's summary. A failed run still sends the generic failure notice. */
  notify: boolean;
  /** Set on a task aiw itself registers; such a task cannot be deleted. */
  builtin: string | null;
  /** ISO time of the next occurrence; null while disabled. */
  nextRunAt: string | null;
  /** An occurrence is waiting for the running one to finish (`queue`). */
  queued: boolean;
  lastRunAt: string | null;
  /**
   * When the latest run that succeeded started, a run with nothing to do
   * included. A workflow's next run fetches from here (`AIW_PREVIOUS_RUN_AT`),
   * so a failed run's window is fetched again.
   */
  lastSucceededAt: string | null;
  /** `command` only: the last finished run's exit code and the tail of its output. */
  lastExitCode: number | null;
  lastOutput: string | null;
  /** A planner's replacement for this task's settings; nothing changes until a person applies it. */
  proposedUpdate: ScheduledTaskProposal | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskProposal {
  title: string;
  request: string;
  steps: ScheduledTaskStep[];
  cron: string;
  overlap: ScheduledTaskOverlap;
  proposedAt: string;
}

export interface ScheduledTaskInput {
  title: string;
  request: string;
  /** Fixed at creation; an edit keeps the stored kind. */
  kind: ScheduledTaskKind;
  prompt: string;
  steps: ScheduledTaskStep[];
  cron: string;
  overlap: ScheduledTaskOverlap;
  enabled: boolean;
  /** Omitted: on for a new task, unchanged on an edit. */
  notify?: boolean;
}
