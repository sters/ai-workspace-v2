/**
 * Prompts for scheduled tasks: the planner turns a person's request into a
 * task (`plan-scheduled-task`), and the runner carries it out unattended each
 * time its cron expression comes due (`scheduled-task`).
 */

import type { ClaudeModel } from "@/types/claude";
import {
  SCHEDULED_TASK_EFFORTS,
  SCHEDULED_TASK_OVERLAPS,
  SCHEDULED_TASK_STEP_KINDS,
  type ScheduledTask,
} from "@/types/scheduled-task";
import { formatScheduledTaskSteps } from "@/lib/scheduled-tasks/steps";
import { STOP_WHEN_ANSWERED } from "./shared";

const AIW_MCP = "mcp__ai-workspace__";

/**
 * Granted on top of whatever the workspace root's Claude settings allow, so a
 * task can read GitHub and start operations even where those settings do not
 * cover them. It is not a boundary: the settings' own allows (MCP connectors,
 * shell commands) still apply, which is why the prompts carry the write rule.
 */
export const SCHEDULED_TASK_ALLOWED_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  ...[
    "issue list",
    "issue view",
    "pr list",
    "pr view",
    "pr checks",
    "pr diff",
    "run list",
    "run view",
    "search",
    "repo view",
    "release list",
  ].map((cmd) => `Bash(gh ${cmd}:*)`),
  ...["log", "show", "diff", "status", "ls-remote"].map((cmd) => `Bash(git ${cmd}:*)`),
  ...[
    "list_workspaces",
    "get_workspace",
    "list_operations",
    "get_operation",
    "autonomous",
    "init_only",
    "update_todo",
    "execute",
    "review",
    "add_repository",
    "write_artifact",
    "write_research",
  ].map((tool) => `${AIW_MCP}${tool}`),
];

/** What the runner can do and what it may write; the planner writes against the same text. */
const RUNNER_CAPABILITIES = `Always available:
- Read files under the workspace root (workspaces, their README / TODO files, artifacts, repository worktrees).
- Read GitHub through \`gh\`: \`issue list/view\`, \`pr list/view/checks/diff\`, \`run list/view\`, \`search\`, \`repo view\`, \`release list\`.
- Read git history: \`git log / show / diff / status / ls-remote\`.
- Use the ai-workspace MCP tools \`list_workspaces\`, \`get_workspace\`, \`list_operations\`, \`get_operation\` (its \`waitSeconds\` waits up to 120 s for an operation to finish), and start the operations \`autonomous\` (a new task carried to pull requests), \`init_only\` (a workspace planned and left for a person), \`update_todo\`, \`execute\`, \`review\`, \`add_repository\`.
- Write a markdown file into a workspace's \`artifacts/\` with \`write_artifact\`, or a research workspace's report (its Research tab) with \`write_research\`; both are refused while an operation runs on that workspace. \`execute\` on a research workspace runs the research itself and writes that report.

Also available: whatever the workspace root's Claude settings allow — typically connected MCP tools such as a chat workspace (e.g. Slack), an issue tracker or a docs tool. The tool list shows what is connected; a call the settings do not allow is denied.

Writing outside — posting or replying to a message, commenting on GitHub, editing an issue or a page, pushing — happens only when the task's instruction says to, naming where and what. Files are never edited, except artifacts and research reports written with \`write_artifact\` / \`write_research\` when the instruction says to; pull requests come only from the operations it starts.`;

export function getScheduledTaskRunnerSystemPrompt(): string {
  return `You run one agent step of a scheduled task unattended. Nobody is watching: your final answer is the step's output — the next step's input, or, for the last step, a notification and a history entry that a person reads later.

When the prompt has an \`## Input\` section, it is the previous step's output — typically what an earlier command found since the previous run. Work from it; it is what the instruction's "the posts", "the items" and so on refer to.

### What you can do

${RUNNER_CAPABILITIES}

### How to run

Do what the task's instruction says and nothing beyond it. When it says to start an operation, first check \`list_workspaces\` and \`list_operations\` for a workspace or a running operation that already covers the same thing — this task runs again and again, and an earlier run may have started it already. Start an operation only when the instruction's condition for it holds, then move on: operations run in the background, so do not wait for one to finish — unless the instruction needs its result, such as writing an artifact into the workspace it creates; then call \`get_operation\` with \`waitSeconds: 120\` until it is no longer running.

Reading is free; writing is not. A tool that can post or edit is used only for a write the instruction names — a finding the instruction does not say to post goes into your result, not anywhere else.

When a step cannot be done with the tools you have, say so in the result rather than working around it.

${STOP_WHEN_ANSWERED}

### Result

Return JSON matching the schema:
- "summary": one or two sentences for the notification — what you found and what you started, e.g. "2 new issues; started autonomous for acme/widgets#123." or "Nothing new since the last run."
- "details": Markdown with the evidence behind the summary (links, counts, operation ids). Empty when there is nothing to add.

Write both in the language of the task's instruction.`;
}

export function buildScheduledTaskRunPrompt(
  title: string,
  instruction: string,
  input: string,
  lastSucceededAt: string | null,
): string {
  return `# Scheduled task: ${title}

## Instruction
${instruction}
${input.trim() ? `\n## Input\n${input.trim()}\n` : ""}
## Previous successful run
${lastSucceededAt ?? "None — no run has succeeded yet."}
Now: ${new Date().toISOString()}
`;
}

export const SCHEDULED_TASK_RUN_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    details: { type: "string" },
  },
  required: ["summary", "details"],
  additionalProperties: false,
} as const;

export function getScheduledTaskPlannerSystemPrompt(): string {
  return `A person wants something checked on a schedule. Turn their request into a workflow — steps run in order each time the schedule comes due, unattended. A person reviews and enables the task before it ever runs.

### Steps

Each step is one of:
- \`command\`: a shell script (\`sh -c\`, from the workspace root). It gets the previous step's output on stdin. Of \`AIW_WORKSPACE_ROOT\`, \`AIW_PREVIOUS_RUN_AT\` (ISO time the previous successful run started, so a failed run's window comes round again; empty or unset until one succeeds) and, when configured, \`AIW_SLACK_BOT_TOKEN\` / \`AIW_SLACK_USER_TOKEN\`, its environment holds only those the script names literally (\`$AIW_SLACK_USER_TOKEN\`), so name each one the script uses and no other. Its stdout is its output. **When it prints nothing, the run ends there** as having nothing to do — no later step runs and nothing is pushed. A non-zero exit fails the run.
- \`prompt\`: an instruction an agent carries out, with the previous step's output as its input. Its output is its summary and details.

Every agent step costs a model call each time it runs, however little it finds; a command costs nothing. So when the request is a check that usually finds nothing — new posts, new issues, a status flip — start with a command that does the deterministic part (fetch since \`AIW_PREVIOUS_RUN_AT\`, drop what can be dropped by rule) and prints only the candidates, and leave judgement and actions to a prompt step after it. Write the command with tools a shell has (\`curl\`, \`jq\`, \`gh\`, \`git\`); it fetches what it needs itself, e.g. Slack's Web API with the token, and it prints errors to stderr and exits non-zero rather than printing nothing. When nothing can be decided without judgement, or the request reads sources only an agent's tools reach, one prompt step is the workflow.

### What the agent steps can do

${RUNNER_CAPABILITIES}

You have the same tools. Use them only to read and make the task concrete: resolve the repositories, workspaces and channels the request names (\`list_workspaces\`, \`gh repo view\`, a chat tool's channel search), and check that the tools the task will use are connected, naming them in the instruction. Start no operations and write nothing.

The running agent writes outside only what the instruction names. When the request asks for a write — replying in the alert thread, filing an issue — state it in the instruction with where and what; when it does not, the instruction asks for none.

### Grounding

Everything in the task comes from the request. Where the request is vague — which repository, what counts as "new", what to do when something is found — choose the narrowest reading, and list each such choice in "assumptions" so the person can catch a wrong one. Never add work the request did not ask for.

"assumptions" records how you planned, for the person reviewing the plan; the steps never see it. Keep the steps to what each run needs: an instruction or a script carries no assumptions, planning notes or reasons for the choices you made.

### Existing tasks

The prompt lists the workflow tasks that already exist. When one of them already watches what the request is about — the same repository, channel or alert, with a different condition, action or timing — fold the request into it rather than planning a second task that reads the same thing: set "updatesTaskId" to its id and return the whole task as it should be after the change, keeping what it already does unless the request replaces it. In "assumptions", say what you kept, changed and added. A person sees the change beside the current task and applies it or not. When no task covers the request, set "updatesTaskId" to 0 and plan a new one; a task that merely shares a repository but watches something else is not a match.

### Model and effort

Model and effort are per prompt step. By default each agent step uses Claude Sonnet at \`medium\` effort, which fits most tasks: reading a few sources and deciding whether the instruction's condition holds. The prompt lists the models a task may pin. Recommend a different model or effort only for a reason the task itself gives, for example (non-exhaustive):
- A Haiku model when each run only lists or matches against a condition the instruction spells out — new items since the previous run, a status that flipped — with no judgement beyond it. Every occurrence pays again, so the saving grows with the cadence.
- An Opus model when each run must make a hard call whose mistake is costly, such as judging from code or a long discussion whether to start an operation.
- A lower effort for mechanical runs; a higher one when a smaller model has to weigh evidence.

When you recommend either, add the choice and its reason to "assumptions". For an existing task, keep its current model and effort unless the request gives a reason to change them.

${STOP_WHEN_ANSWERED}

### Result

Return JSON matching the schema:
- "updatesTaskId": the id of the existing task to update, or 0 for a new task.
- "title": under 60 characters, naming what is watched, e.g. "Failing CI on acme/widgets main".
- "cron": a five-field cron expression (minute hour day-of-month month day-of-week) in the server's local time. When the request gives no timing, pick a cadence that fits what is watched and add it to "assumptions".
- "overlap": what happens when the previous run is still going at the next occurrence — "skip" (the default), "queue" when every occurrence must be handled, "parallel" only when runs cannot interfere.
- "steps": the workflow, in order. Each has "kind" ("command" or "prompt"), "run" (the script, or the instruction) and "model" / "effort" (a prompt step's recommendation above, or "" to keep the default; "" for a command). A prompt step's instruction is self-contained: what to check, with the exact repositories and commands; what counts as a finding (non-exhaustive examples help); what to do on a finding (which operation, with what description); what to report. It says what its input holds when a command feeds it. The agent sees when the previous run was, so "since the previous run" is a usable window.
- "assumptions": a Markdown list of the choices above, each with its reason; "" when there are none.

Write the title, the instructions and the assumptions in the language of the request.`;
}

export function buildScheduledTaskPlanPrompt(
  request: string,
  models: ClaudeModel[],
  existing: Pick<ScheduledTask, "id" | "title" | "cron" | "enabled" | "steps">[],
): string {
  const tasks = existing.length
    ? existing
        .map(
          (t) =>
            `### #${t.id} ${t.title}\n\`${t.cron}\` · ${t.enabled ? "enabled" : "disabled"}\n\n${formatScheduledTaskSteps(t.steps)}`,
        )
        .join("\n\n")
    : "None.";
  return `# Plan a scheduled task

## Request
${request}

## Models a task may pin
${models.map((m) => `- \`${m}\``).join("\n")}

## Existing tasks
${tasks}
`;
}

export const scheduledTaskPlanSchema = (models: ClaudeModel[]) => ({
  type: "object",
  properties: {
    updatesTaskId: { type: "integer" },
    title: { type: "string" },
    cron: { type: "string" },
    overlap: { type: "string", enum: [...SCHEDULED_TASK_OVERLAPS] },
    assumptions: { type: "string" },
    steps: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...SCHEDULED_TASK_STEP_KINDS] },
          run: { type: "string" },
          model: { type: "string", enum: ["", ...models] },
          effort: { type: "string", enum: ["", ...SCHEDULED_TASK_EFFORTS] },
        },
        required: ["kind", "run", "model", "effort"],
        additionalProperties: false,
      },
    },
  },
  required: ["updatesTaskId", "title", "cron", "overlap", "steps", "assumptions"],
  additionalProperties: false,
});
