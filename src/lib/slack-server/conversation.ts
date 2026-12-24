/**
 * Free-form Slack conversation backed by the Claude CLI.
 *
 * Each Slack thread maps to one Claude CLI session, continued with `--resume`. The
 * mapping is in SQLite (`slack_conversation_sessions`), so it survives a restart.
 *
 * The session has the host's ambient Claude permissions. The write policy is in
 * the system prompt (`slack-chat.ts`), with deny rules behind it for the usual
 * forms of what no request may do (`DENIED_COMMANDS`): read-only unless the user
 * explicitly asks for a write, and no git, codebase or destructive changes at all.
 * Those go through the WebUI, `init`, or operations started over this server's MCP.
 * Requested files go to the thread's scratch directory (`chat-scratch.ts`).
 *
 * A thread bound to a workspace (`ws`) runs inside it under `slack-workspace-chat`:
 * the worktrees are writable, committing and publishing are not.
 *
 * With `slack.memoryEnabled`, the conversation may read and write a separate SQLite
 * file (`memory-db.ts`) to remember facts across threads. The prompt limits it to
 * the current user's rows.
 *
 * Each `converse` call is recorded once it settles as a completed `slack-chat`
 * operation, under the bound workspace or the `slack-chat` label. It is never
 * written while running: that row would read as the workspace's running operation.
 */

import path from "node:path";
import { runClaude } from "@/lib/claude";
import { AIW_MCP_SERVER } from "@/lib/claude/aiw-mcp";
import { getConfig, getResolvedWorkspaceRoot } from "@/lib/config";
import { appendEvents, insertOperation, updateOperationMeta } from "@/lib/db";
import { deleteSession, getSession, setSession } from "@/lib/db/slack-sessions";
import type { OperationEvent } from "@/types/operation";
import { buildSlackChatPrompt, buildSlackWorkspaceChatPrompt } from "@/lib/templates/prompts";
import { ensureGlobalSystemPrompt } from "@/lib/workspace/prompts";
import { getSlackScratchDir } from "./chat-scratch";
import { ensureSlackMemoryDb } from "./memory-db";
import { summarizeProgress } from "./progress-summary";

/** Where an unbound thread's turns are filed, in place of a workspace. */
export const SLACK_CHAT_LABEL = "slack-chat";

export interface ConverseOptions {
  /** Slack user id of the mention author, used to scope memory. */
  userId?: string;
  /** Reads the transcript of the surrounding Slack thread; called when a session starts, to fold it into the first turn. */
  fetchThreadContext?: () => Promise<string>;
  /**
   * Called periodically (every `slack.chatHeartbeatMs`) while the turn is still
   * running, with a one-line summary of the assistant's progress so far
   * (produced by `slack.chatProgressModel`, default haiku). The string is empty
   * when the model has only run tools, summarization is disabled, or the
   * summarizer failed — the caller should render a bare "still working" marker
   * in that case. Errors thrown by the callback are ignored.
   */
  onProgress?: (progress: string) => void | Promise<void>;
  /**
   * The workspace the thread is bound to (by a `ws` mention). The turn then
   * runs inside it, under the workspace-bound system prompt, which may change
   * its worktrees.
   */
  workspace?: BoundWorkspace;
}

export interface BoundWorkspace {
  /** Absolute path to the workspace directory, the turn's cwd. */
  path: string;
  /** Created for this very message, so the first turn writes its README's Task heading and Goal. */
  newWorkspace?: boolean;
  /** Type of an operation running on the workspace now; the turn is then read-only. */
  runningOperation?: string;
}

/**
 * Threads whose last turn was killed at the hard cap. The resumed session's
 * history just stops there, so the next turn is told why.
 */
const g = globalThis as unknown as { __slackCutOffThreads?: Set<string> };
const cutOffThreads = (g.__slackCutOffThreads ??= new Set());

const CUT_OFF_NOTE =
  "--- Note from this app ---\nYour previous turn was stopped at its time limit before you replied, and anything it was running was stopped with it. The user was told so. Check what that turn had finished before repeating a step that changes something.";

/**
 * What both system prompts forbid even on request. Rules match a command as
 * written, so they catch the usual form of each and not every spelling.
 */
const DENIED_COMMANDS = [
  ...["commit", "push", "rebase", "reset", "checkout", "switch", "stash", "merge"].map((c) => `Bash(git ${c}:*)`),
  ...["create", "edit", "merge"].map((c) => `Bash(gh pr ${c}:*)`),
  "Bash(rm -rf:*)",
];

interface TurnResult {
  text: string;
  /** Whether the turn produced a usable answer. */
  ok: boolean;
  /**
   * Why the turn failed. `"stale-session"` (the CLI no longer has the session
   * being resumed) is the one a fresh session fixes.
   */
  reason?: "error" | "stale-session" | "timeout";
}

/**
 * Answer one conversation turn for the given Slack thread.
 *
 * `threadKey` should be stable per Slack thread (e.g. `thread_ts ?? ts`). The
 * first turn sends full instructions (working dir, memory, any thread
 * transcript); resume turns send only the message and rely on the CLI session
 * for context.
 *
 * Returns the assistant's reply text. Never throws — on failure it returns a
 * short human-readable error string suitable for posting to Slack.
 */
export async function converse(threadKey: string, message: string, opts: ConverseOptions = {}): Promise<string> {
  const now = Date.now();
  const startedAt = new Date(now).toISOString();
  const events: OperationEvent[] = [];
  const resumeSessionId = getSession(threadKey, now);
  const workspaceRoot = getResolvedWorkspaceRoot();
  const config = getConfig();

  // Memory DB path is only needed when building a first-turn prompt, so ensure
  // it lazily (and never on plain resume turns, which don't fold it in).
  let memoryDbPath: string | undefined;
  const memoryOpts = (): { memoryDbPath?: string; userId?: string } => {
    if (!config.slack.memoryEnabled || !opts.userId) return {};
    if (!memoryDbPath) memoryDbPath = ensureSlackMemoryDb(workspaceRoot);
    return { memoryDbPath, userId: opts.userId };
  };

  const wasCutOff = cutOffThreads.delete(threadKey);
  const runAttempt = async (resume: string | undefined): Promise<TurnResult> => {
    const isFirstTurn = resume === undefined;
    const threadContext = isFirstTurn ? await opts.fetchThreadContext?.() : undefined;
    const withNote = (prompt: string) => (wasCutOff && !isFirstTurn ? `${CUT_OFF_NOTE}\n\n${prompt}` : prompt);
    const bound = opts.workspace;
    if (bound) {
      const prompt = buildSlackWorkspaceChatPrompt(bound.path, message, isFirstTurn, {
        newWorkspace: bound.newWorkspace,
        runningOperation: bound.runningOperation,
        threadContext,
        ...memoryOpts(),
      });
      return runTurn(threadKey, withNote(prompt), resume, config, opts.onProgress, events, {
        cwd: bound.path,
        agent: "slack-workspace-chat",
      });
    }
    const prompt = buildSlackChatPrompt(workspaceRoot, message, isFirstTurn, {
      scratchDir: getSlackScratchDir(workspaceRoot, threadKey),
      threadContext,
      ...memoryOpts(),
    });
    return runTurn(threadKey, withNote(prompt), resume, config, opts.onProgress, events, {
      cwd: workspaceRoot,
      agent: "slack-chat",
    });
  };

  let result = await runAttempt(resumeSessionId);
  if (result.reason === "timeout") cutOffThreads.add(threadKey);

  // The persisted session id may point at a CLI session that no longer exists
  // (e.g. after a restart, or once Claude pruned it). Drop it and retry once as
  // a fresh conversation so the thread doesn't get wedged.
  if (!result.ok && result.reason === "stale-session" && resumeSessionId !== undefined) {
    deleteSession(threadKey);
    result = await runAttempt(undefined);
  }

  recordTurn({
    workspace: opts.workspace ? path.basename(opts.workspace.path) : SLACK_CHAT_LABEL,
    inputs: { message, thread: threadKey },
    startedAt,
    events,
    result,
  });
  return result.text;
}

/** Best-effort: a turn whose log cannot be written still answers in Slack. */
function recordTurn(turn: {
  workspace: string;
  inputs: Record<string, string>;
  startedAt: string;
  events: OperationEvent[];
  result: TurnResult;
}): void {
  const id = crypto.randomUUID();
  try {
    insertOperation({
      id,
      type: "slack-chat",
      workspace: turn.workspace,
      status: turn.result.ok ? "completed" : "failed",
      startedAt: turn.startedAt,
      completedAt: new Date().toISOString(),
      inputs: turn.inputs,
    });
    appendEvents(turn.events.map((event) => ({ ...event, operationId: id })));
    updateOperationMeta(id, { resultSummary: { content: turn.result.text } });
  } catch (err) {
    console.warn("[slack-chat] could not record the turn's log:", err instanceof Error ? err.message : String(err));
  }
}

async function runTurn(
  threadKey: string,
  prompt: string,
  resumeSessionId: string | undefined,
  config: ReturnType<typeof getConfig>,
  onProgress: ((progress: string) => void | Promise<void>) | undefined,
  events: OperationEvent[],
  where: { cwd: string; agent: "slack-chat" | "slack-workspace-chat" },
): Promise<TurnResult> {
  const proc = runClaude(where.agent, prompt, {
    cwd: where.cwd,
    // Granted on top of the host's ambient Claude permissions, not instead of
    // them; the write policy is the agent's system prompt's.
    aiwMcp: true,
    allowedTools: [AIW_MCP_SERVER],
    disallowedTools: DENIED_COMMANDS,
    appendSystemPromptFile: await ensureGlobalSystemPrompt(where.agent),
    resumeSessionId,
    skipAskUserQuestion: true,
    model: config.slack.chatModel ?? undefined,
    effort: config.slack.chatEffort ?? undefined,
  });

  const heartbeatMs = config.slack.chatHeartbeatMs;
  const maxTurnMs = config.slack.chatMaxTurnMs;

  return new Promise<TurnResult>((resolve) => {
    let settled = false;
    let summarizing = false;
    const finish = (result: TurnResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardCap);
      clearInterval(heartbeat);
      resolve(result);
    };

    // Interim progress: while the turn keeps running (no completion yet),
    // summarize what the assistant has said so far into a one-liner and post it
    // back to the thread. This turns a long investigation into a visible pulse
    // instead of a silent wait, without dumping raw output. Only one summary is
    // in flight at a time; an empty snapshot or disabled/failed summarization
    // yields a bare liveness marker (empty string to onProgress).
    const heartbeat = setInterval(() => {
      if (settled || !onProgress || summarizing) return;
      const progress = proc.getAssistantText().trim();
      const model = config.slack.chatProgressModel;
      if (!progress || !model) {
        void Promise.resolve(onProgress("")).catch(() => {});
        return;
      }
      summarizing = true;
      void summarizeProgress(progress, model)
        .then((summary) => {
          if (settled || !onProgress) return;
          return onProgress(summary ?? "");
        })
        .catch(() => {})
        .finally(() => {
          summarizing = false;
        });
    }, heartbeatMs);

    const hardCap = setTimeout(() => {
      proc.kill();
      // Persist whatever session the CLI reported before the timeout so the
      // next message in this thread resumes it (continuing the work) and the
      // logged id can be inspected via `claude --resume`.
      const sessionId = proc.getSessionId();
      if (sessionId) {
        setSession(threadKey, sessionId, Date.now());
        console.warn(
          `[slack-chat] turn hit the ${maxTurnMs}ms cap; persisted session ${sessionId} for thread ${threadKey} — resume to continue`,
        );
      } else {
        console.warn(`[slack-chat] turn hit the ${maxTurnMs}ms cap for thread ${threadKey} (no session id captured)`);
      }
      finish({
        ok: false,
        reason: "timeout",
        text: "Sorry, that took too long and I gave up. The work so far is saved — reply in this thread to continue.",
      });
    }, maxTurnMs);

    proc.onEvent((event) => {
      events.push(event);
      if (event.type === "error") {
        finish({ ok: false, reason: "error", text: "Sorry, something went wrong while I was thinking." });
        return;
      }
      if (event.type !== "complete") return;

      const sessionId = proc.getSessionId();
      if (sessionId) setSession(threadKey, sessionId, Date.now());
      const text = proc.getResultText()?.trim();
      if (text && text.length > 0) {
        finish({ ok: true, text });
        return;
      }
      const failed = exitCodeOf(event.data) !== 0;
      finish(
        failed
          ? {
              ok: false,
              reason: events.some(
                (e) => e.type === "output" && e.data.includes("No conversation found with session ID"),
              )
                ? "stale-session"
                : "error",
              text: "Sorry, something went wrong while I was thinking.",
            }
          : { ok: true, text: "(no response)" },
      );
    });
  });
}

/** Best-effort parse of `{ exitCode }` from a `complete` event's data. */
function exitCodeOf(data: unknown): number {
  if (typeof data !== "string") return 0;
  try {
    const parsed = JSON.parse(data) as { exitCode?: unknown };
    return typeof parsed.exitCode === "number" ? parsed.exitCode : 0;
  } catch {
    return 0;
  }
}
