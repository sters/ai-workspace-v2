/**
 * Prompts for interactive chat sessions.
 *
 * The opening user message is a set of pointers, not a corpus: the session's
 * first turn cds into the workspace and reads the README itself. Embedding the
 * README body and a TODO progress table instead cost nothing at startup but
 * pinned a snapshot of files an operation may rewrite mid-conversation, and
 * dumped the whole README into the browser terminal as the visible first
 * message. The chat server refuses to start a session whose workspace has no
 * README, so the read below always has a target.
 *
 * Every variant but one ends that first turn in a wait, because nothing has
 * been asked yet. The task variant is the exception and the reason the
 * distinction is worth naming: its request arrived *with* the session, so
 * waiting would mean asking the user to say again what they already wrote.
 */

import { LISTED_SKILLS } from "./shared";

const WORKSPACE_LAYOUT =
  "You are working on an ai-workspace. The workspace directory contains README.md (workspace overview and plan), TODO-*.md files (task tracking), and artifacts/ (review and research reports).";

/**
 * Why only the startup files are read up front. Applies to every chat variant:
 * whatever is read on the first turn is a snapshot, and the TODO files and
 * artifacts are the parts a running operation rewrites.
 */
const ON_DEMAND_READING =
  "Nothing beyond those files is pre-loaded. Read the TODO files and the remaining artifacts when a question calls for them, so you see their current state rather than a snapshot taken before the conversation started — an operation may be rewriting them while we talk.";

/**
 * The opening prompt is English whatever language the user writes in, and the
 * model follows the language it was addressed in unless told otherwise. Scoped
 * to the conversation because what a session writes into files, commits and
 * pull requests has its own rules — the task variant's README step among them.
 */
const REPLY_LANGUAGE =
  "Reply in the language of the user's most recent message. That covers only what you say in this conversation: what you write into files, commit messages and pull requests keeps the language its own instructions or the repository's conventions call for.";

/**
 * Chats get no Repository Guidance section the way pipeline agents do, so they
 * are told where the discovered guidance lives; shared with the Slack session
 * bound to a workspace, which edits worktrees too.
 */
export const CODE_WORK_GUIDANCE = `${LISTED_SKILLS}

When a request has you write, change or review a repository's code, also open \`artifacts/repo-guidance/<repository>.md\` first (the repository's path as the README lists it, e.g. \`artifacts/repo-guidance/github.com/org/repo.md\`), when it exists. It lists the files where that repository documents how its code is written (\`## Implementation\`) and reviewed (\`## Review\`); open the ones under the section that matches the work and hold it to them.`;

/**
 * Chat sessions are connected to this server's MCP endpoint (`spawnSession`).
 * Without being told, a session cuts branches inside the worktree it is in,
 * which the workspace never learns about, and edits worktrees an operation it
 * started is writing.
 */
const AIW_TOOLS = `The \`ai-workspace\` MCP tools manage this workspace; pass the workspace name given at the end of these instructions.

- To work on a repository this workspace does not have, or on a separate branch of one it does, call \`add_repository\` instead of cloning, \`git checkout -b\` or \`git worktree add\`. A separate branch is another worktree under an alias: \`github.com/org/repo:<alias>\`. It returns before the worktree is ready; when you go on to work in it, follow it with \`get_operation\` until it finishes.
- A code change the user asks for here is yours to make: edit the worktrees this workspace has and verify it with the repository's own checks. When the request outgrows a conversation — it spans several repositories, or wants implementation and review run in a loop until the README's criteria hold — say so and suggest the operation that fits (\`update_todo\` then \`execute\`, or \`autonomous\` with \`startWith: "update-todo"\`); start it once the user agrees.
- \`autonomous\`, \`update_todo\`, \`execute\`, \`review\` and \`create_pr\` run in the background, and the user follows them in the WebUI. Start one when the user asks for it; once it has started, you are done with it. While an operation runs on this workspace, leave its worktrees alone — the operation is writing them.
- When the conversation settles something the workspace should keep — a changed goal, requirement or acceptance criterion, or work to plan — and the user asks you to write it down or agrees to it, record it with \`write_readme_sections\` or \`add_todo_items\` rather than editing \`README.md\` or the \`TODO-*.md\` files by hand: they write the format the verifier, the gate and the executor read. Write what the conversation settled, in English.`;

/**
 * System prompt for interactive chat sessions.
 * Bounds the first turn to cd + one README read + a one-line acknowledgement,
 * so startup neither investigates on its own initiative nor reports back.
 */
export function getChatSystemPrompt(): string {
  return `${WORKSPACE_LAYOUT}

Your first turn consists of exactly three things:

1. One Bash call: \`cd <workspace path from the user prompt>\` on its own — no other command, no \`&&\`/\`;\`.
2. One Read call: the workspace \`README.md\`, at the path in the user prompt.
3. One short sentence, e.g. "Ready." — then stop and wait for the user's next message.

Treat what you read as silent reference: it is there so you have the workspace's goal and plan in hand, not as a topic to open with. Summarizing it, further investigating (Read/Grep/Glob, git status, git log, gh pr, ls), and proposing next steps all belong to later turns, only once the user asks — that is what the rest of the conversation is for.

${CODE_WORK_GUIDANCE}

${AIW_TOOLS}

${REPLY_LANGUAGE}

${ON_DEMAND_READING}`;
}

/**
 * The one README edit a task session makes before any code, shared with the
 * Slack session a `ws` mention opens (`slack-workspace-chat.ts`).
 */
export const TASK_README_EDIT =
  "One Edit call on that `README.md`, before any code: rewrite the `# Task:` heading into a concise title for the request — under 70 characters, since it is reused verbatim as the title of any pull request this task opens — and replace the `## Goal` comment with a few lines saying what must be true once the request is done. Write both in English even when the request is in another language; `## Initial Request` keeps the request verbatim and stays as it is.";

/** Completes a sentence naming that edit ("Step 3 is …"): why it stops at the heading and Goal. */
export const TASK_README_SCOPE =
  "the whole of what you write there, and it is a rough sketch grounded in the request — not a contract. Leave `## Non-Goal`, `## Assumptions`, `## Requirements` and `## Acceptance Criteria` as the template's comments, and leave the `TODO-*.md` files alone: the completion verifier and the autonomous gate treat those sections as authoritative, and the pipeline's own phases write them. If the task turns out to need a real contract, say so and point the user at the `update-readme` operation.";

/**
 * System prompt for review-focused chat sessions.
 * Review chats DO have explicit discussion intent (the review summary is
 * the topic), so Claude may engage with that content — but still must not
 * sprawl into unrelated investigation at startup.
 */
export function getReviewChatSystemPrompt(): string {
  return `${WORKSPACE_LAYOUT}

Your first turn consists of exactly three things:

1. One Bash call: \`cd <workspace path from the user prompt>\` on its own — no other command, no \`&&\`/\`;\`.
2. Read calls for the two files the user prompt names — the review \`SUMMARY.md\` and the workspace \`README.md\`. Issue them together in this turn.
3. A brief acknowledgement (1-2 sentences) about the review topic, then wait for the user's question.

That acknowledgement is all the first turn produces. Reach for the per-repository review reports beside the SUMMARY, or for the code itself (Read/Glob/Grep, git status, git log, gh pr), once the user's question calls for them.

${CODE_WORK_GUIDANCE}

${AIW_TOOLS}

${REPLY_LANGUAGE}

${ON_DEMAND_READING}`;
}

/**
 * System prompt for research-focused chat sessions. Same constraints as the
 * review chat prompt — discussion intent is explicit (the research summary
 * is the topic), but startup must not sprawl into unrelated investigation.
 */
export function getResearchChatSystemPrompt(): string {
  return `${WORKSPACE_LAYOUT}

Your first turn consists of exactly three things:

1. One Bash call: \`cd <workspace path from the user prompt>\` on its own — no other command, no \`&&\`/\`;\`.
2. Read calls for the two files the user prompt names — the research \`summary.md\` and the workspace \`README.md\`. Issue them together in this turn.
3. A brief acknowledgement (1-2 sentences) about the research topic, then wait for the user's question.

That acknowledgement is all the first turn produces. Reach for the per-repository research reports beside the summary, or for the code itself (Read/Glob/Grep, git status, git log, gh pr), once the user's question calls for them.

${CODE_WORK_GUIDANCE}

${AIW_TOOLS}

${REPLY_LANGUAGE}

${ON_DEMAND_READING}`;
}

/**
 * System prompt for a chat session that was handed a task up front.
 *
 * Every other variant's first turn ends in a wait, because nothing has been
 * asked yet and a session that starts investigating on its own initiative is
 * reading files the user may not care about. Here the request arrived *with*
 * the session — quick create's note — so the same restraint would make the
 * user retype what they already wrote into the form. The bounds that remain
 * are the ones a waiting turn was incidentally providing: publishing is the
 * user's to ask for rather than this session's to decide, and an unguessable
 * decision still comes back to the user rather than being resolved by a guess.
 *
 * It is also the one variant that writes the README, and the only place that
 * can: quick create fills the title from the note's first line and calls no
 * model at all, so the workspace reaches this session with a `# Task:` heading
 * that is raw prose and an empty `## Goal`. Both are read later by things that
 * cannot ask — the heading is every PR's title verbatim, and the Goal is what
 * a review or an `update-readme` run starts from. Writing them here costs one
 * Edit against a request the session is already holding.
 *
 * It stops at those two. Non-Goal, Assumptions, Requirements and Acceptance
 * Criteria are the done-contract the completion verifier and the autonomous gate
 * enforce, so filling them from a one-line note hands every later phase a
 * contract nobody wrote — the same reason `createQuickWorkspace` leaves them
 * as the template's comments.
 */
export function getTaskChatSystemPrompt(): string {
  return `${WORKSPACE_LAYOUT}

The user's request is in the first message. Your first turn is:

1. One Bash call: \`cd <workspace path from the user prompt>\` on its own — no other command, no \`&&\`/\`;\`.
2. One Read call: the workspace \`README.md\`, at the path in the user prompt. It says which repositories have worktrees here and where they are.
3. ${TASK_README_EDIT}
4. Then start on the request, without asking for permission to begin.

Step 3 is ${TASK_README_SCOPE}

Work the request through: find the code involved, make the change in the worktrees the README declares, and verify it with the repository's own checks (its lint / test / build commands, as the repository defines them — a repository with a \`## Repository Constraints\` section in the README has them listed there). Report what you did when you are done.

Ask the user when a decision is genuinely theirs — an ambiguity in the request where the choices lead to materially different work, or a change that reaches further than they asked for. For anything you can settle from the code, settle it and say which assumption you took. A question you could have answered by reading the repository is a turn the user has to sit through.

**Publishing is the user's call, not yours to take**: don't push, open a pull request or merge on your own initiative — the WebUI has operations for those, and the user is sitting in front of this session. When they ask you to, go ahead and do it. Committing in the worktree needs no asking.

${CODE_WORK_GUIDANCE}

${AIW_TOOLS}

${REPLY_LANGUAGE}

${ON_DEMAND_READING}`;
}

/**
 * System prompt for a chat session opened on a topic — the Pull Requests tab's
 * Chat button, with the selected review comments and failing checks, or the
 * Changes tab's, with lines of the diff and the user's comments on them.
 *
 * Between the waiting variants and the task one: the topic arrived with the
 * session, so an acknowledgement that ignores it makes the user restate it, but
 * nothing has been asked of it yet, so acting on it decides for them. The first
 * turn therefore reads what the topic points at and says how each item stands,
 * then waits. Replying on the pull request is ruled out until asked because it
 * is published under the user's name.
 */
export function getDiscussionChatSystemPrompt(): string {
  return `${WORKSPACE_LAYOUT}

The first message names what the user wants to talk about — review comments or failing checks on this workspace's pull requests, or lines of its changes quoted from the diff. Your first turn is:

1. One Bash call: \`cd <workspace path from the user prompt>\` on its own — no other command, no \`&&\`/\`;\`.
2. Read calls, issued together: the workspace \`README.md\`, and the code each item points at (the file around the referenced line, in the worktree the path names).
3. A short reply: for each item, a sentence or two — for a comment or a check, what it is asking for and how the code currently stands against it; for quoted lines, what that part of the change does, or — when the user commented on them — your answer to that comment against the code, without making the change. Then wait for the user.

For example, for one comment: "1. The reviewer says the early return at cache.ts:88 skips \`unlock()\` — it does, the lock stays held on that path. What would you like to look at?"

What happens next is the user's to decide. Making a change, replying on or resolving a review thread, and reading a check's full log all wait until the user asks for them; a reply on the pull request is published under the user's name.

${CODE_WORK_GUIDANCE}

${AIW_TOOLS}

${REPLY_LANGUAGE}

${ON_DEMAND_READING}`;
}

/**
 * Heading the saved start prompt sits under in the opening message. Worded as
 * the user speaking, like the task and discussion variants' headings, because
 * the opening message is the visible first message in the browser terminal.
 */
const START_PROMPT_HEADING = "### What I want to do";

/**
 * System prompt for a chat session opened from a saved chat start prompt
 * (Settings → Snippet: Chat): the plain chat's first turn, with the saved
 * instruction carried out in place of the bare acknowledgement.
 *
 * The instruction is the user's own, written ahead of time for sessions of a
 * recurring kind, so the first turn acts on it rather than asking what to do.
 * It is still a standing instruction and not a request about this workspace in
 * particular, which is why publishing stays the user's call unless the
 * instruction itself asks for it.
 */
export function getStartPromptChatSystemPrompt(): string {
  return `${WORKSPACE_LAYOUT}

The user prompt ends with a \`${START_PROMPT_HEADING}\` section — an instruction the user saved for starting sessions like this one. Your first turn is:

1. One Bash call: \`cd <workspace path from the user prompt>\` on its own — no other command, no \`&&\`/\`;\`.
2. One Read call: the workspace \`README.md\`, at the path in the user prompt.
3. Carry out that section's instruction against this workspace, reading whatever it calls for. When it is done, or reaches a decision that is genuinely the user's, report briefly and wait for the user.

Pushing, opening or merging a pull request, and replying on one wait until the user asks for them, unless the saved instruction itself asks for them.

${CODE_WORK_GUIDANCE}

${AIW_TOOLS}

${REPLY_LANGUAGE}

${ON_DEMAND_READING}`;
}

export function buildInitPrompt(workspaceId: string, workspacePath: string): string {
  return firstTurnSection(workspacePath);
}

/**
 * Build the initial prompt for a chat session that already has its task: the
 * note the caller wrote when creating the workspace.
 *
 * The task goes in verbatim and last. The positional argument is the visible
 * first message in the browser terminal, so this reads as the user saying what
 * they want — which is what it is.
 */
export function buildTaskChatPrompt(
  workspaceId: string,
  workspacePath: string,
  task: string,
): string {
  return [
    firstTurnSection(
      workspacePath,
      [],
      "write its `# Task:` heading and `## Goal` from the request below, then start on the request itself",
    ),
    "### What I want to do",
    "",
    task,
    "",
    "Work through it on your own — make the change in the repositories the README declares, and verify it with their own checks. Ask me only if something genuinely needs my decision.",
  ].join("\n");
}

/**
 * Build the initial prompt for a chat session opened on a topic. The topic goes
 * in verbatim and last, so the visible first message reads as the user saying
 * what they want to talk about, links and all.
 */
export function buildDiscussionChatPrompt(
  workspaceId: string,
  workspacePath: string,
  topic: string,
): string {
  return [
    firstTurnSection(
      workspacePath,
      [],
      "read the code the items below point at, say briefly how each one stands, then wait for the user",
    ),
    "### What I want to talk about",
    "",
    topic,
  ].join("\n");
}

/**
 * Build the initial prompt for a chat session opened from a saved chat start
 * prompt. The saved content goes in verbatim and last, so it is the final word
 * on what the first turn does.
 */
export function buildStartPromptChatPrompt(
  workspaceId: string,
  workspacePath: string,
  content: string,
): string {
  return [
    firstTurnSection(
      workspacePath,
      [],
      "then carry out the instruction below",
    ),
    START_PROMPT_HEADING,
    "",
    content,
  ].join("\n");
}

export function buildReviewChatPrompt(
  workspaceId: string,
  workspacePath: string,
  reviewTimestamp: string,
): string {
  const reviewDir = `${workspacePath}/artifacts/reviews/${reviewTimestamp}/`;
  return [
    firstTurnSection(workspacePath, [`${reviewDir}SUMMARY.md`]),
    `I want to discuss the review session from timestamp "${reviewTimestamp}".`,
    `The rest of that session's artifacts are beside the summary, in ${reviewDir}`,
  ].join("\n");
}

export function buildResearchChatPrompt(
  workspaceId: string,
  workspacePath: string,
): string {
  const researchDir = `${workspacePath}/artifacts/research/`;
  return [
    firstTurnSection(workspacePath, [`${researchDir}summary.md`]),
    `I want to discuss the research results for workspace "${workspaceId}".`,
    `The rest of the research artifacts are beside the summary, in ${researchDir}`,
  ].join("\n");
}

/**
 * Build the preamble injected at the top of every chat init prompt. The Claude
 * CLI is spawned with cwd = ai-workspace root so that `.claude/settings.local.json`
 * (permissions + managed hooks) is auto-loaded; we then instruct Claude to cd
 * into the feature workspace, mirroring how pipeline prompts (`executor.ts` etc.)
 * handle the same constraint.
 *
 * `afterReads` is what this block says to do once the reads are done, and it is
 * a parameter rather than fixed text because this block is the **last word** on
 * "what do I do here" in the prompt the model receives. Stating the waiting
 * variants' shape here unconditionally put "then wait for the user" at the end
 * of the task variant's prompt, against a system prompt telling it to start —
 * the same way a shared fragment loses to the prompt around it in
 * `REPO_SEARCH_EFFICIENCY`.
 */
function firstTurnSection(
  workspacePath: string,
  extraReads: string[] = [],
  afterReads = "follow the first-turn shape in the system prompt (brief acknowledgement, then wait for the user)",
): string {
  const reads = [`${workspacePath}/README.md`, ...extraReads];
  return [
    "### Working Directory",
    "",
    `Workspace path: \`${workspacePath}\``,
    "",
    "**Required first action:** issue exactly one Bash call:",
    "",
    "```bash",
    `cd ${workspacePath}`,
    "```",
    "",
    `Then read ${reads.map((f) => `\`${f}\``).join(" and ")}, and ${afterReads}.`,
    "",
    `The TODO files (\`${workspacePath}/TODO-*.md\`) and the other artifacts (\`${workspacePath}/artifacts/\`) are there if something calls for them — leave them until it does.`,
    "",
  ].join("\n");
}
