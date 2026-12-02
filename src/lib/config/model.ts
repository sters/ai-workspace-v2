import type { ClaudeEffort, ClaudeModel } from "@/types/claude";
import { CLAUDE_MODELS } from "@/types/claude";
import type { OperationType } from "@/types/operation";
import type { StepType } from "@/types/pipeline";
import { STEP_TYPES } from "@/types/pipeline";
import { getConfig } from "./resolver";

/**
 * Code-level default model and `--effort` per step type — the lowest-priority
 * defaults, which config overrides. Both tables cover every `STEP_TYPES` value
 * (`effort.test.ts`), so a new step type has to pick a pairing.
 *
 * Pick each pairing from the published price list and from independent
 * benchmarks of cost per task against score (e.g. artificialanalysis.ai,
 * agentic-coding benchmarks first), weighed against what a wrong answer from
 * the step costs: the cheapest pairing whose score holds for that kind of work.
 * A smaller model at a higher effort is often both cheaper and stronger than a
 * larger one at `low`; compare across models, not only within one.
 *
 * Benchmarks price a task, not its wall clock. A higher effort can multiply the
 * tokens a step generates — Haiku at `max` thinks tens of thousands of tokens
 * where Opus at `medium` thinks hundreds — so a pairing that is cheap per task
 * can still be many times slower, which matters on the critical path. Measure a
 * candidate with `bun run bench` — cost, time and output tokens, and its
 * answers read next to the current pairing's — before changing a default, and
 * re-check when models or prices change.
 *
 * Currently that comes to:
 *   opus / medium — implementation, review and planning: the agentic-coding work
 *                   where a smaller model scores clearly lower. Also the TODO
 *                   plan reviewer, where Haiku raised findings Opus did not and
 *                   took minutes where Opus took seconds.
 *   sonnet / high — the autonomous gate: one short call over an already
 *                   structured summary whose wrong answer costs a whole cycle.
 *                   It gave opus / high's verdicts and reasons at a fifth to a
 *                   third of the cost, in the least time; Haiku agreed too but
 *                   took up to minutes on the critical path.
 *   haiku / high  — the completion verifier: on a long criteria list it found
 *                   the gaps opus / low passed, with the same verdicts as
 *                   `xhigh` in about half the time.
 *   haiku / xhigh — checking claims and lists against code, bounded lookups and
 *                   mechanics: the same verdicts as opus at a few percent of
 *                   the cost, at a latency that fits beside the parallel steps
 *                   (`max` thinks several times longer for no measured gain).
 *   haiku / low   — reshaping text already handed over.
 *
 * The smaller models are pinned to full IDs because the CLI resolves the bare
 * `sonnet` and `haiku` aliases to a previous generation.
 */
export const STEP_DEFAULT_MODELS: Partial<Record<StepType, ClaudeModel>> = {
  [STEP_TYPES.ANALYZE_README]: "opus",
  [STEP_TYPES.PLAN_TODO]: "opus",
  [STEP_TYPES.PLAN_TODO_FROM_REVIEW]: "opus",
  [STEP_TYPES.EXECUTE]: "opus",
  [STEP_TYPES.CODE_REVIEW]: "opus",
  [STEP_TYPES.COORDINATE_TODOS]: "opus",
  [STEP_TYPES.RESEARCH]: "opus",
  [STEP_TYPES.UPDATE_TODO]: "opus",
  [STEP_TYPES.UPDATE_README]: "opus",
  [STEP_TYPES.RESOLVE_CONFLICTS]: "opus",
  [STEP_TYPES.SUGGEST_WORKSPACE]: "opus",
  // Its verdict reaches someone else's PR with nobody reading it first.
  [STEP_TYPES.GROUND_FINDING]: "opus",
  [STEP_TYPES.REVIEW_TODOS]: "opus",
  [STEP_TYPES.VERIFY]: "opus",

  [STEP_TYPES.AUTONOMOUS_GATE]: CLAUDE_MODELS.SONNET_5_5,
  // Reads a report against the README; reruns nothing itself.
  [STEP_TYPES.VERIFY_REVIEW]: CLAUDE_MODELS.SONNET_5_5,
  [STEP_TYPES.DISTILL_LESSONS]: CLAUDE_MODELS.SONNET_5_5,
  [STEP_TYPES.PLAN_SCHEDULED_TASK]: CLAUDE_MODELS.SONNET_5_5,
  [STEP_TYPES.RUN_SCHEDULED_TASK]: CLAUDE_MODELS.SONNET_5_5,
  // A short reply a person reads and edits before it is sent; not yet benched.
  [STEP_TYPES.DRAFT_INBOX_REPLY]: CLAUDE_MODELS.SONNET_5_5,

  [STEP_TYPES.VERIFY_COMPLETION]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.VERIFY_FIXES]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.CRITERIA_FEASIBILITY]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.VALIDATE_PR_COMMENT]: CLAUDE_MODELS.HAIKU_5_5,

  [STEP_TYPES.DISCOVER_CONSTRAINTS]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.DISCOVER_GUIDANCE]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.README_CLARITY_GATE]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.README_FOLLOW_UP]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.DEEP_SEARCH]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.CREATE_PR]: CLAUDE_MODELS.HAIKU_5_5,

  [STEP_TYPES.PRUNE_SUGGESTIONS]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.AGGREGATE_SUGGESTIONS]: CLAUDE_MODELS.HAIKU_5_5,
  [STEP_TYPES.JUDGE_PR_TRIAGE]: CLAUDE_MODELS.HAIKU_5_5,
};

/**
 * The effort half of each pairing; see `STEP_DEFAULT_MODELS`. A step's
 * importance alone is not a reason to raise it — nearly every step feeds
 * something downstream that treats its output as fact — so a raise needs a
 * measured gain. Raise one via config where a run needs more depth.
 */
export const STEP_DEFAULT_EFFORTS: Partial<Record<StepType, ClaudeEffort>> = {
  // Decides whether to run another cycle from an already-structured summary; a
  // wrong answer burns a cycle or stops with work unfinished.
  [STEP_TYPES.AUTONOMOUS_GATE]: "high",
  [STEP_TYPES.VERIFY_REVIEW]: "high",
  // Once per archived workspace, and a human reads every candidate it writes.
  [STEP_TYPES.DISTILL_LESSONS]: "high",
  // Once per task, and a person reviews the task before enabling it.
  [STEP_TYPES.PLAN_SCHEDULED_TASK]: "high",
  // Runs on every occurrence, so its spend repeats; it reads and dispatches
  // rather than writing code.
  [STEP_TYPES.RUN_SCHEDULED_TASK]: "medium",
  [STEP_TYPES.DRAFT_INBOX_REPLY]: "medium",

  [STEP_TYPES.ANALYZE_README]: "medium",
  [STEP_TYPES.PLAN_TODO]: "medium",
  [STEP_TYPES.PLAN_TODO_FROM_REVIEW]: "medium",
  [STEP_TYPES.RESEARCH]: "medium",
  [STEP_TYPES.COORDINATE_TODOS]: "medium",
  [STEP_TYPES.UPDATE_TODO]: "medium",
  [STEP_TYPES.UPDATE_README]: "medium",
  // The longest-running step, once per batch per repo: it dominates wall clock
  // and spend, so it is the first place to measure a change.
  [STEP_TYPES.EXECUTE]: "medium",
  [STEP_TYPES.CODE_REVIEW]: "medium",
  // A conflict is routinely a symptom — the base renamed or moved what this
  // branch edited — so resolving inside the markers alone is not enough.
  [STEP_TYPES.RESOLVE_CONFLICTS]: "medium",
  [STEP_TYPES.SUGGEST_WORKSPACE]: "medium",
  [STEP_TYPES.GROUND_FINDING]: "medium",
  [STEP_TYPES.REVIEW_TODOS]: "medium",
  [STEP_TYPES.VERIFY]: "medium",

  // Each checks an enumerated list or one stated claim against the code. A
  // `NOT LANDED` from verify-fixes is a hard loop reason for the gate.
  [STEP_TYPES.VERIFY_COMPLETION]: "high",
  [STEP_TYPES.VERIFY_FIXES]: "xhigh",
  [STEP_TYPES.CRITERIA_FEASIBILITY]: "xhigh",
  [STEP_TYPES.VALIDATE_PR_COMMENT]: "xhigh",

  [STEP_TYPES.DISCOVER_CONSTRAINTS]: "xhigh",
  [STEP_TYPES.DISCOVER_GUIDANCE]: "xhigh",
  // A single yes/no, deliberately biased toward proceeding.
  [STEP_TYPES.README_CLARITY_GATE]: "xhigh",
  [STEP_TYPES.README_FOLLOW_UP]: "xhigh",
  [STEP_TYPES.DEEP_SEARCH]: "xhigh",
  [STEP_TYPES.CREATE_PR]: "xhigh",

  [STEP_TYPES.PRUNE_SUGGESTIONS]: "low",
  [STEP_TYPES.AGGREGATE_SUGGESTIONS]: "low",
  // Reads a conversation it is handed, no code; an unsure answer stays open, so
  // shallow reasoning errs toward keeping the proposal.
  [STEP_TYPES.JUDGE_PR_TRIAGE]: "low",
};

/**
 * Resolve the Claude model to use for a given operation type and step.
 *
 * Priority (highest to lowest):
 * 1. `explicitModel` — phase/child direct override
 * 2. `config.operations.typeOverrides[operationType].steps[stepType].model`
 * 3. `config.operations.typeOverrides[operationType].model`
 * 4. `config.operations.model`
 * 5. `STEP_DEFAULT_MODELS[stepType]` — code-level step defaults
 * 6. `undefined` — let CLI use its default
 */
export function resolveModel(
  operationType: OperationType,
  stepType?: StepType,
  explicitModel?: ClaudeModel,
): ClaudeModel | undefined {
  if (explicitModel) return explicitModel;

  const cfg = getConfig();
  const typeOverride = cfg.operations.typeOverrides?.[operationType];

  if (stepType && typeOverride?.steps?.[stepType]?.model) {
    return typeOverride.steps[stepType].model;
  }

  if (typeOverride?.model) {
    return typeOverride.model;
  }

  if (cfg.operations.model) {
    return cfg.operations.model;
  }

  if (stepType) {
    return STEP_DEFAULT_MODELS[stepType];
  }

  return undefined;
}

/**
 * Resolve the Claude CLI `--effort` level for a given operation type and step.
 *
 * Mirrors `resolveModel`'s priority chain:
 * 1. `explicitEffort` — phase/child direct override
 * 2. `config.operations.typeOverrides[operationType].steps[stepType].effort`
 * 3. `config.operations.typeOverrides[operationType].effort`
 * 4. `config.operations.effort`
 * 5. `STEP_DEFAULT_EFFORTS[stepType]` — code-level step defaults
 * 6. `undefined` — let CLI use its default
 */
export function resolveEffort(
  operationType: OperationType,
  stepType?: StepType,
  explicitEffort?: ClaudeEffort,
): ClaudeEffort | undefined {
  if (explicitEffort) return explicitEffort;

  const cfg = getConfig();
  const typeOverride = cfg.operations.typeOverrides?.[operationType];

  if (stepType && typeOverride?.steps?.[stepType]?.effort) {
    return typeOverride.steps[stepType].effort;
  }

  if (typeOverride?.effort) {
    return typeOverride.effort;
  }

  if (cfg.operations.effort) {
    return cfg.operations.effort;
  }

  if (stepType) {
    return STEP_DEFAULT_EFFORTS[stepType];
  }

  return undefined;
}
