import z from "zod";
import { parsePrUrl } from "./github-pr-url";
import { quickWorkspaceName } from "./naming";
import { getConfig } from "@/lib/config/resolver";
import { SCHEDULED_TASK_EFFORTS, SCHEDULED_TASK_KINDS, SCHEDULED_TASK_OVERLAPS, SCHEDULED_TASK_STEP_KINDS } from "@/types/scheduled-task";
import { SNIPPET_KINDS } from "@/types/snippet";

/** Interaction level enum — shared between client and server. */
export const interactionLevelEnum = z.enum(["low", "mid", "high"]);

export const initSchema = z.object({
  description: z.string().min(1, "description is required"),
  interactionLevel: interactionLevelEnum.optional(),
});

export const workspaceSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
});

/**
 * Create a workspace and its worktrees with no model call anywhere — the
 * caller supplies everything `init` would have asked Claude to infer. The task
 * type is an enum rather than free text because it prefixes both the workspace
 * directory and every branch, and the rest of the pipeline reads those four
 * values (see `INIT_ANALYSIS_SCHEMA`).
 */
/**
 * The name is optional because the note already says what the change is:
 * `quickWorkspaceName` derives one from its first line. One of the two has to
 * be there, since a workspace with neither has nothing to be called — unless
 * a repository entry is a PR URL, whose title the server reads and names it by.
 */
export const quickCreateWorkspaceSchema = z
  .object({
    name: z.string().trim().default(""),
    taskType: z.enum(["feature", "bugfix", "research", "review"]).default("feature"),
    repositories: z
      .array(z.string().trim().min(1))
      .min(1, "select at least one repository")
      .transform((repos) => [...new Set(repos)]),
    note: z.string().optional(),
    /**
     * Whether the server starts what follows the create (a task chat on the
     * note, or a review of a PR). Off for a caller that runs its own session
     * on the workspace, such as the Slack bot.
     */
    followUp: z.boolean().default(true),
  })
  .refine(
    (input) =>
      quickWorkspaceName(input.name, input.note ?? "") !== "" ||
      input.repositories.some((repo) => parsePrUrl(repo) !== null),
    { message: "name or note is required", path: ["name"] },
  );

export const executeSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  repository: z.string().optional(),
  interactionLevel: interactionLevelEnum.optional(),
});

export const reviewSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  repository: z.string().optional(),
  interactionLevel: interactionLevelEnum.optional(),
  /**
   * Fast-forward each worktree onto the branch it tracks before reviewing — the
   * re-review path, for a PR that moved since it was checked out.
   */
  refreshFromRemote: z.coerce.boolean().optional(),
});

export const createPrSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  draft: z.coerce.boolean().optional(),
  repository: z.string().optional(),
  interactionLevel: interactionLevelEnum.optional(),
});

export const updateReadmeSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  instruction: z.string().min(1, "instruction is required"),
  interactionLevel: interactionLevelEnum.optional(),
  interject: z.coerce.boolean().optional(),
  startAutonomous: z.coerce.boolean().optional(),
});

export const updateTodoSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  instruction: z.string().min(1, "instruction is required"),
  repo: z.string().optional(),
  interactionLevel: interactionLevelEnum.optional(),
  interject: z.coerce.boolean().optional(),
});

/**
 * Merge each open pull request's base branch back into the branch it targets.
 * `repo` narrows it to one worktree, matching the review pipeline's filter —
 * either the worktree directory name or the full repository path.
 */
/** Judge whether the comments proposed for triage still need anything. */
export const checkPrTriageSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
});

export const resolveBaseConflictsSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  repo: z.string().optional(),
});

/**
 * Validate a selection of PR review comments. `threadIds` are GraphQL thread
 * node ids (`PRRT_…`) as the Pull Requests tab showed them; the pipeline
 * re-resolves each one against the live PR, so a stale id is skipped rather
 * than trusted.
 */
export const validatePrCommentsSchema = z
  .object({
    workspace: z.string().min(1, "workspace is required"),
    threadIds: z.array(z.string().min(1)).default([]),
    /** Comments by permalink, as the inbox has them: each selects the thread holding it. */
    commentUrls: z.array(z.string().min(1)).default([]),
    /** What the human wrote on a selected thread, keyed by thread id. */
    notes: z.record(z.string(), z.string()).optional(),
  })
  .refine((d) => d.threadIds.length + d.commentUrls.length > 0, {
    message: "at least one threadId or commentUrl is required",
  });

/**
 * Read the logs of a selection of failing checks, for the tab's triage of a CI
 * failure. The checks are named as the tab showed them — `url` is GitHub's
 * details url, which is what locates the Actions job whose log to fetch.
 */
export const prCheckLogsSchema = z.object({
  checks: z
    .array(
      z.object({
        repoName: z.string().min(1),
        name: z.string().min(1),
        url: z.string().nullable().optional(),
      }),
    )
    .min(1, "at least one check is required")
    .max(50, "too many checks"),
});

/**
 * A post of selected review findings. Only ids cross the wire: everything that
 * decides where a comment lands is re-read server-side from the review's own
 * findings file, and the comment text itself is written by the grounding pass, so
 * a client can neither aim a comment at a location the reviewer never named nor
 * choose its wording.
 */
export const postReviewFindingsSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  reviewTimestamp: z.string().min(1, "reviewTimestamp is required"),
  findingIds: z
    .array(z.string().min(1))
    .min(1, "at least one finding is required")
    .max(50, "too many findings"),
  /** Omitted or false leaves the review pending for a human to submit. */
  submit: z.coerce.boolean().optional(),
});

export const createTodoSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  reviewTimestamp: z.string().min(1, "reviewTimestamp is required"),
  instruction: z.string().optional(),
  interactionLevel: interactionLevelEnum.optional(),
});

export const deleteSchema = workspaceSchema;

/**
 * Prune scope flag. Parsed strictly rather than with `z.coerce.boolean()`, which
 * reads the string `"false"` the operation forms send as `true`. Defaults to the
 * narrower scope, so a caller that says nothing deletes only what was archived.
 */
const archivedOnlyFlag = z
  .union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")])
  .default(true);

export const workspacePruneSchema = z.object({
  days: z.coerce.number().positive().optional(),
  archivedOnly: archivedOnlyFlag,
});

export const operationPruneSchema = z.object({
  days: z.coerce.number().positive().optional(),
  archivedOnly: archivedOnlyFlag,
});

export const repositoryPruneSchema = z.object({
  repositories: z
    .array(z.string().min(1))
    .min(1, "at least one repository is required"),
});

export const operationKillSchema = z.object({
  operationId: z.string().min(1, "operationId is required"),
});

export const operationClearSchema = z.object({
  operationId: z.string().min(1, "operationId is required"),
});

export const batchSchema = z.object({
  mode: z.enum(["execute-review", "execute-pr", "execute-review-pr-gated", "execute-review-pr"]),
  startWith: z.enum(["init", "update-todo", "execute"]),
  description: z.string().optional(),
  workspace: z.string().optional(),
  instruction: z.string().optional(),
  draft: z.coerce.boolean().optional(),
  interactionLevel: interactionLevelEnum.optional(),
  repo: z.string().optional(),
});

export const autonomousSchema = z.object({
  startWith: z.enum(["init", "update-todo", "execute"]),
  description: z.string().optional(),
  workspace: z.string().optional(),
  instruction: z.string().optional(),
  draft: z.coerce.boolean().optional(),
  interactionLevel: interactionLevelEnum.optional(),
  repo: z.string().optional(),
  maxLoops: z.coerce.number().min(1).max(5).optional(),
});

export const operationAnswerSchema = z.object({
  operationId: z.string().min(1, "operationId is required"),
  toolUseId: z.string().min(1, "toolUseId is required"),
  answers: z.record(z.string(), z.string()),
});

export const searchSchema = z.object({
  query: z.string().min(1, "query is required"),
});

export const mcpAuthSchema = z.object({
  serverName: z.string().min(1, "serverName is required"),
  forceReauth: z.union([z.boolean(), z.string()]).optional(),
});

export const mcpAddSchema = z.object({
  name: z.string().min(1, "name is required"),
  transport: z.enum(["stdio", "sse", "http"], {
    error: "transport must be one of: stdio, sse, http",
  }),
  url: z.string().min(1, "url is required"),
  scope: z.enum(["project", "local"]).optional(),
});

export const mcpRemoveSchema = z.object({
  name: z.string().min(1, "name is required"),
  scope: z.enum(["project", "local", "user"]).optional(),
});

export const chatSessionKillSchema = z.object({
  sessionId: z.string().min(1, "sessionId is required"),
});

export const claudeSettingsWriteSchema = z.object({
  scope: z.enum(["project", "local", "user"], {
    error: "Invalid scope. Must be one of: project, local, user",
  }),
  content: z.string().min(1, "content is required"),
});

export const suggestionDismissSchema = z.object({
  id: z.string().min(1, "id is required"),
});

export const suggestionAcceptSchema = z.object({
  id: z.string().min(1, "id is required"),
});

export const openSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  openerName: z.string().min(1, "openerName is required"),
  subPath: z.string().optional(),
});

export const memoSaveSchema = z.object({
  content: z.string(),
});

export const aiwSettingsSchema = z.object({
  content: z.string({
    error: "content is required",
  }),
});

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string(),
    auth: z.string(),
  }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url(),
});

export const snippetCreateSchema = z.object({
  title: z.string().min(1, "title is required"),
  content: z.string().min(1, "content is required"),
  kind: z.enum(SNIPPET_KINDS).default("init"),
});

export const snippetUpdateSchema = z.object({
  id: z.coerce.number().int().positive("id is required"),
  title: z.string().min(1, "title is required"),
  content: z.string().min(1, "content is required"),
});

export const snippetDeleteSchema = z.object({
  id: z.coerce.number().int().positive("id is required"),
});

export const chatStartPromptCreateSchema = z.object({
  title: z.string().trim().min(1, "title is required"),
  content: z.string().trim().min(1, "content is required"),
});

export const chatStartPromptUpdateSchema = chatStartPromptCreateSchema.extend({
  id: z.coerce.number().int().positive("id is required"),
});

export const chatStartPromptDeleteSchema = z.object({
  id: z.coerce.number().int().positive("id is required"),
});

const cronExpression = z
  .string()
  .trim()
  .refine((v) => {
    try {
      return Bun.cron.parse(v, new Date()) !== null;
    } catch {
      return false;
    }
  }, "cron must be a five-field cron expression (minute hour day month weekday)");

const scheduledTaskStepSchema = z.object({
  kind: z.enum(SCHEDULED_TASK_STEP_KINDS),
  run: z.string().trim().min(1, "every step needs a command or an instruction"),
  model: z
    .string()
    .refine((m) => getConfig().claude.models.includes(m), "model must be one of claude.models")
    .nullish(),
  effort: z.enum(SCHEDULED_TASK_EFFORTS).nullish(),
});

const scheduledTaskFields = z.object({
  title: z.string().trim().min(1, "title is required"),
  request: z.string().trim(),
  kind: z.enum(SCHEDULED_TASK_KINDS).default("workflow"),
  prompt: z.string().trim().default(""),
  steps: z.array(scheduledTaskStepSchema).default([]),
  cron: cronExpression,
  overlap: z.enum(SCHEDULED_TASK_OVERLAPS),
  enabled: z.boolean(),
  notify: z.boolean().optional(),
});

function requireBody(task: { kind: string; prompt: string; steps: unknown[] }, ctx: z.RefinementCtx) {
  if (task.kind === "command" && !task.prompt) ctx.addIssue({ code: "custom", path: ["prompt"], message: "command is required" });
  if (task.kind === "workflow" && task.steps.length === 0) ctx.addIssue({ code: "custom", path: ["steps"], message: "a workflow needs at least one step" });
}

export const scheduledTaskInputSchema = scheduledTaskFields.superRefine(requireBody);

export const scheduledTaskUpdateSchema = scheduledTaskFields
  .extend({ id: z.coerce.number().int().positive("id is required") })
  .superRefine(requireBody);

export const scheduledTaskIdSchema = z.object({
  id: z.coerce.number().int().positive("id is required"),
});

export const scheduledTaskProposalSchema = scheduledTaskIdSchema.extend({
  apply: z.boolean(),
});

export const planScheduledTaskSchema = z.object({
  request: z.string().trim().min(1, "request is required"),
});

/** A triage started on these PR comments and failing CI; they are in progress until GitHub settles them. */
export const inboxProgressSchema = z.object({
  workspace: z.string().min(1),
  commentUrls: z.array(z.string()),
  ciRepos: z.array(z.string()),
  operationId: z.string().min(1),
});

/** Check, validate or triage a PR item's open comments (and, for triage, its failing CI) from the inbox. */
export const inboxPrActionSchema = z.object({
  itemId: z.coerce.number().int().positive("itemId is required"),
  action: z.enum(["check", "validate", "triage"]),
});

export const inboxItemIdSchema = z.object({
  itemId: z.coerce.number().int().positive("itemId is required"),
});

export const inboxResolveSchema = inboxItemIdSchema.extend({
  as: z.enum(["done", "dismissed"]),
});

export const inboxReplySchema = inboxItemIdSchema.extend({
  text: z.string().trim().min(1, "text is required"),
});

export const inboxReactSchema = inboxItemIdSchema.extend({
  reaction: z.string().trim().min(1, "reaction is required"),
});

/** Slack emoji names, written with or without the surrounding colons. */
export const inboxReactionsSchema = z.object({
  reactions: z.array(
    z
      .string()
      .trim()
      .transform((s) => s.replace(/^:|:$/g, ""))
      .pipe(z.string().regex(/^[a-z0-9_+'-]+$/i, "an emoji name is letters, digits, _ + - ' only")),
  ),
});

export const openerSchema = z.object({
  name: z.string().trim().min(1, "an opener needs a name"),
  command: z.string().trim().includes("{path}", { message: 'an opener\'s command must contain the "{path}" placeholder' }),
});

export const openersSchema = z.object({
  openers: z
    .array(openerSchema)
    .refine((list) => new Set(list.map((o) => o.name)).size === list.length, "opener names must be unique"),
});

/** Archive toggle; `closeOpenPrs` is required to archive a workspace with open PRs. */
export const archiveWorkspaceSchema = z.object({
  closeOpenPrs: z.boolean().optional(),
});

/** Distill a workspace's outcome into candidate repository lessons. */
/** Repository paths and branch names reach git through a shell, so only plain ones pass. */
const GIT_REF = /^[\w.-]+(\/[\w.-]+)*$/;

export const addRepositorySchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  repository: z
    .string()
    .trim()
    .regex(/^[\w.-]+(\/[\w.-]+)+(:[\w.-]+)?$/, "repository must be a path like github.com/org/repo, optionally with :alias"),
  baseBranch: z.string().trim().regex(GIT_REF, "baseBranch must be a branch name").optional(),
  branch: z.string().trim().regex(GIT_REF, "branch must be a branch name").optional(),
});

export const harvestLessonsSchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
});

/** Review or edit one repository lesson. */
export const repoLessonUpdateSchema = z.object({
  status: z.enum(["candidate", "approved", "rejected"]).optional(),
  text: z.string().trim().min(1).optional(),
  /** Keep the lesson as it is despite its challenges. */
  dismissChallenges: z.literal(true).optional(),
});

/** Check a workspace's change in the running software. */
export const verifySchema = z.object({
  workspace: z.string().min(1, "workspace is required"),
  instruction: z.string().optional().describe("What to check, or how; without one the README's acceptance criteria are checked."),
});
