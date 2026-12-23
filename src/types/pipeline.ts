import type { AskQuestion, ClaudeEffort, ClaudeModel } from "./claude";
import type { WorkspaceRepo } from "./workspace";

/** All known step type identifiers for config-based model / effort resolution. */
export const STEP_TYPES = {
  CODE_REVIEW: "code-review",
  VERIFY_COMPLETION: "verify-completion",
  VERIFY_FIXES: "verify-fixes",
  EXECUTE: "execute",
  RESEARCH: "research",
  ANALYZE_README: "analyze-readme",
  DISCOVER_CONSTRAINTS: "discover-constraints",
  DISCOVER_GUIDANCE: "discover-guidance",
  PLAN_TODO: "plan-todo",
  COORDINATE_TODOS: "coordinate-todos",
  REVIEW_TODOS: "review-todos",
  CREATE_PR: "create-pr",
  UPDATE_TODO: "update-todo",
  UPDATE_README: "update-readme",
  PLAN_TODO_FROM_REVIEW: "plan-todo-from-review",
  DEEP_SEARCH: "deep-search",
  AUTONOMOUS_GATE: "autonomous-gate",
  README_CLARITY_GATE: "readme-clarity-gate",
  CRITERIA_FEASIBILITY: "criteria-feasibility",
  README_FOLLOW_UP: "readme-follow-up",
  VALIDATE_PR_COMMENT: "validate-pr-comment",
  GROUND_FINDING: "ground-finding",
  RESOLVE_CONFLICTS: "resolve-conflicts",
  AGGREGATE_SUGGESTIONS: "aggregate-suggestions",
  PRUNE_SUGGESTIONS: "prune-suggestions",
  SUGGEST_WORKSPACE: "suggest-workspace",
  VERIFY: "verify",
  VERIFY_REVIEW: "verify-review",
  DISTILL_LESSONS: "distill-lessons",
  JUDGE_PR_TRIAGE: "judge-pr-triage",
  PLAN_SCHEDULED_TASK: "plan-scheduled-task",
  RUN_SCHEDULED_TASK: "run-scheduled-task",
  DRAFT_INBOX_REPLY: "draft-inbox-reply",
} as const;

export type StepType = (typeof STEP_TYPES)[keyof typeof STEP_TYPES];

export interface GroupChild {
  label: string;
  prompt: string;
  /** Working directory for the spawned process. */
  cwd?: string;
  /** Additional directories to expose via --add-dir. */
  addDirs?: string[];
  /** Explicit --allowedTools values. When set, overrides the auto-generated Edit/Write patterns from addDirs. */
  allowedTools?: string[];
  /** Load no tools, for a child that answers from its prompt alone. */
  noTools?: boolean;
  /** Deny rules, applied whatever the settings allow. */
  disallowedTools?: string[];
  /** JSON Schema for structured output via --json-schema. */
  jsonSchema?: Record<string, unknown>;
  /** Called with the model's final text response when the child process completes. */
  onResultText?: (text: string) => void;
  /** When true, skip AskUserQuestion instead of waiting for user input. */
  skipAskUserQuestion?: boolean;
  /** Claude model override for this child. */
  model?: ClaudeModel;
  /** Claude CLI --effort override for this step. */
  effort?: ClaudeEffort;
  /** Step type identifier for config-based model / effort resolution. */
  stepType?: StepType;
  /** Path to a file whose content is appended to Claude's system prompt via --append-system-prompt-file. */
  appendSystemPromptFile?: string;
}

export interface PipelinePhaseSingle {
  kind: "single";
  label: string;
  prompt: string;
  /** Working directory for the spawned process. */
  cwd?: string;
  /** Additional directories to expose via --add-dir. */
  addDirs?: string[];
  /** Explicit --allowedTools values. When set, overrides the auto-generated Edit/Write patterns from addDirs. */
  allowedTools?: string[];
  timeoutMs?: number;
  /** Maximum number of retry attempts on failure (default: 2). Set to 0 to disable. */
  maxRetries?: number;
  /** Delay in ms between retry attempts (default: 3000). */
  retryDelayMs?: number;
  /** Claude model override for this phase. */
  model?: ClaudeModel;
  /** Claude CLI --effort override for this step. */
  effort?: ClaudeEffort;
  /** Step type identifier for config-based model / effort resolution. */
  stepType?: StepType;
  /** Path to a file whose content is appended to Claude's system prompt via --append-system-prompt-file. */
  appendSystemPromptFile?: string;
}

export interface PipelinePhaseGroup {
  kind: "group";
  children: GroupChild[];
  timeoutMs?: number;
  /** Maximum number of retry attempts on failure (default: 2). Set to 0 to disable. */
  maxRetries?: number;
  /** Delay in ms between retry attempts (default: 3000). */
  retryDelayMs?: number;
}

export interface RunChildOptions {
  /** Give the agent this server's MCP endpoint; `allowedTools` decides which of its tools run. */
  aiwMcp?: boolean;
  /** JSON Schema for structured output via --json-schema. */
  jsonSchema?: Record<string, unknown>;
  /** Called with the model's final text response when the child process completes. */
  onResultText?: (text: string) => void;
  /** Working directory for the spawned process. */
  cwd?: string;
  /** Additional directories to expose via --add-dir. */
  addDirs?: string[];
  /** Explicit --allowedTools values. When set, overrides the auto-generated Edit/Write patterns from addDirs. */
  allowedTools?: string[];
  /** Load no tools, for a child that answers from its prompt alone. */
  noTools?: boolean;
  /** Deny rules, applied whatever the settings allow. */
  disallowedTools?: string[];
  /** When true, skip AskUserQuestion instead of waiting for user input. */
  skipAskUserQuestion?: boolean;
  /** Claude model override for this child. */
  model?: ClaudeModel;
  /** Claude CLI --effort override for this step. */
  effort?: ClaudeEffort;
  /** Step type identifier for config-based model / effort resolution. */
  stepType?: StepType;
  /** Path to a file whose content is appended to Claude's system prompt via --append-system-prompt-file. */
  appendSystemPromptFile?: string;
}

export interface PhaseFunctionContext {
  operationId: string;
  emitStatus: (message: string) => void;
  /** Emit a result message that will be displayed outside the collapsible log. */
  emitResult: (message: string) => void;
  /** Ask the user a question and wait for their answer. Returns the answers keyed by question text. */
  emitAsk: (questions: AskQuestion[], options?: { allowFreeText?: boolean }) => Promise<Record<string, string>>;
  /** Update the operation's workspace identifier. Notifies the FE via a special event. */
  setWorkspace: (workspace: string) => void;
  /** Run a single Claude child query and wait for completion. */
  runChild: (label: string, prompt: string, options?: RunChildOptions) => Promise<boolean>;
  /**
   * Run multiple Claude child queries in parallel and wait for all to complete.
   * With `retryFailed`, the ones that failed run once more, so one failure does not cost its siblings a rerun.
   */
  runChildGroup: (children: GroupChild[], options?: { retryFailed?: boolean }) => Promise<boolean[]>;
  /** Emit raw terminal (PTY) output for xterm.js rendering on the client. */
  emitTerminal: (data: string) => void;
  /** Abort signal that fires when the operation is killed. Use to clean up external processes. */
  signal: AbortSignal;
  /** Dynamically append new phases to the running pipeline. Appended phases execute after the current phase completes. */
  appendPhases: (phases: PipelinePhase[]) => void;
}

export interface PipelinePhaseFunction {
  kind: "function";
  label: string;
  fn: (ctx: PhaseFunctionContext) => Promise<boolean>;
  timeoutMs?: number;
  /** Maximum number of retry attempts on failure (default: 2). Set to 0 to disable. */
  maxRetries?: number;
  /** Delay in ms between retry attempts (default: 3000). */
  retryDelayMs?: number;
}

export type PipelinePhase =
  | PipelinePhaseSingle
  | PipelinePhaseGroup
  | PipelinePhaseFunction;

export interface PipelineOptions {
  onPhaseComplete?: (
    phaseIndex: number,
    phase: PipelinePhase,
    success: boolean,
  ) => "continue" | "skip" | "abort";
}

export interface SetupRepositoryResult extends WorkspaceRepo {
  baseBranch: string;
  branchName: string;
}
