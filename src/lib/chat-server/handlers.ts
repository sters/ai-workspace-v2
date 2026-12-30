import { pathExists } from "@/lib/fs";
import path from "node:path";
import { spawnClaudeTerminal } from "../claude/cli";
import { clampPtySize, resizeTerminal, DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS } from "../pty";
import type { DataListener } from "@/types/pty";
import {
  buildInitPrompt,
  buildReviewChatPrompt,
  buildResearchChatPrompt,
  buildTaskChatPrompt,
  buildDiscussionChatPrompt,
  buildStartPromptChatPrompt,
} from "@/lib/templates";
import { ensureSessionSystemPrompt, cleanupSessionSystemPrompt } from "@/lib/workspace/prompts";
import type { ChatSession, ClientMessage, ServerMessage, WsData } from "@/types/chat-server";
import { getConfig, getResolvedWorkspaceRoot } from "@/lib/config";
import { unarchiveWorkspace } from "@/lib/db/archives";
import { setSession } from "@/lib/db/slack-sessions";
import { getLatestChatCliSession, setLatestChatCliSession } from "@/lib/db/chat-sessions";

export function send(ws: { send(data: string): void }, msg: ServerMessage) {
  ws.send(JSON.stringify(msg));
}
import { readTurnProgress, UNKNOWN_TURN_PROGRESS } from "./activity";
import { trimBuffer } from "./buffer";
import {
  chatSessions,
  nextSessionId,
  persistSessionCreated,
  persistSessionExited,
  persistSessionDeleted,
} from "./store";
import { runGc } from "./gc";
import { resolveSlackThread } from "./slack-thread";
import { beginChatCost, settleChatCost } from "./cost";
import { aiwMcpConfigArgs } from "@/lib/claude/aiw-mcp";
import { rootConfigArgs } from "@/lib/claude/root-config";
import { trustDirectory } from "@/lib/claude/trust";
import { listWorkspaceRepos } from "@/lib/workspace/git";

type Ws = { send(data: string): void; data: WsData };

type StartMsg = Extract<ClientMessage, { type: "start" }>;

/**
 * Which chat this is: the opening prompt and the system prompt that bounds it,
 * in precedence order. A caller-supplied `initialPrompt` replaces the built
 * one but keeps the plain chat's system prompt, since it is the same kind of
 * session with a different opening line.
 */
function buildChatOpening(msg: StartMsg, workspacePath: string): { prompt: string; agentName: string } {
  if (msg.initialPrompt) {
    return { prompt: msg.initialPrompt, agentName: "chat" };
  }
  if (msg.reviewTimestamp) {
    return {
      prompt: buildReviewChatPrompt(msg.workspaceId, workspacePath, msg.reviewTimestamp),
      agentName: "review-chat",
    };
  }
  if (msg.researchChat) {
    return {
      prompt: buildResearchChatPrompt(msg.workspaceId, workspacePath),
      agentName: "research-chat",
    };
  }
  const discussion = msg.discussion?.trim();
  if (discussion) {
    return {
      prompt: buildDiscussionChatPrompt(msg.workspaceId, workspacePath, discussion),
      agentName: "discussion-chat",
    };
  }
  const task = msg.task?.trim();
  if (task) {
    return {
      prompt: buildTaskChatPrompt(msg.workspaceId, workspacePath, task),
      agentName: "task-chat",
    };
  }
  const startPrompt = msg.startPrompt?.trim();
  if (startPrompt) {
    return {
      prompt: buildStartPromptChatPrompt(msg.workspaceId, workspacePath, startPrompt),
      agentName: "start-prompt-chat",
    };
  }
  return { prompt: buildInitPrompt(msg.workspaceId, workspacePath), agentName: "chat" };
}

function endSession(sessionId: string): void {
  const existing = chatSessions.get(sessionId);
  if (existing && !existing.exited) {
    existing.proc.kill();
  }
  chatSessions.delete(sessionId);
  persistSessionDeleted(sessionId);
}

/**
 * Why `msg` cannot start a session, or null when it can. Every built opening
 * prompt has the session read the README on its first turn, so a workspace
 * without one starts a session that can only go hunting for the file. A
 * caller-supplied prompt opts out, as does a Slack thread, whose session
 * already holds its context.
 */
export async function refuseStart(msg: StartMsg): Promise<string | null> {
  if (msg.slackThread) return refuseSlackThread(msg.slackThread, msg.workspaceId);
  if (msg.resumeLatest) return refuseResumeLatest(msg.workspaceId, msg.replaces);
  if (msg.initialPrompt) return null;
  const workspacePath = path.join(getResolvedWorkspaceRoot(), "workspace", msg.workspaceId);
  if (await pathExists(path.join(workspacePath, "README.md"))) return null;
  return `Workspace "${msg.workspaceId}" has no README.md — run init before starting a chat session.`;
}

/** Two chats resuming one CLI session would interleave their turns into its transcript. */
function refuseSlackThread(threadKey: string, workspaceId: string): string | null {
  for (const session of chatSessions.values()) {
    if (session.slackThread === threadKey && !session.exited) {
      return "That Slack conversation is already open in another chat session.";
    }
  }
  const resolved = resolveSlackThread(threadKey, workspaceId, Date.now());
  return resolved.ok ? null : resolved.error;
}

/** Two live chats on one CLI session would interleave their turns; the one being replaced is ending. */
function refuseResumeLatest(workspaceId: string, replaces: string | undefined): string | null {
  const latest = getLatestChatCliSession(workspaceId);
  if (!latest) return `Workspace "${workspaceId}" has no chat session to resume.`;
  for (const session of chatSessions.values()) {
    if (session.cliSessionId === latest.cliSessionId && !session.exited && session.id !== replaces) {
      return "The latest session is still running in another chat.";
    }
  }
  return null;
}

/** How long a start waits for the previous process on its CLI session, before going ahead without it. */
const CLI_SESSION_RELEASE_MS = 10_000;

/**
 * CLI sessions with a process on them, each settling once that process has
 * exited and its cost is recorded. A stopped chat leaves `chatSessions` at once,
 * while its process still has the transcript to finish.
 */
const cliSessionReleases = new Map<string, Promise<void>>();

async function waitForCliSessionRelease(cliSessionId: string): Promise<void> {
  const release = cliSessionReleases.get(cliSessionId);
  if (release) await Promise.race([release, Bun.sleep(CLI_SESSION_RELEASE_MS)]);
}

export type SpawnOutcome = { ok: true; sessionId: string } | { ok: false; error: string };

/**
 * Spawn the session `msg` describes and register it. With `ws` it streams to
 * that connection from the first byte; without one it runs unattended until a
 * browser resumes it, which replays what it wrote meanwhile from the buffer.
 */
export async function spawnSession(msg: StartMsg, ws: Ws | null): Promise<SpawnOutcome> {
  const workspacePath = path.join(getResolvedWorkspaceRoot(), "workspace", msg.workspaceId);

  // Run GC opportunistically
  runGc();

  // Every session runs in the workspace directory, which is also where the
  // CLI keeps its project-scoped history, so a resume finds it there.
  // `--resume` goes first and no prompt goes last: the session opens on its
  // history and waits.
  let opening: { leadingArgs: string[]; trailingArgs: string[]; agentName: string };
  let slack: { threadKey: string; cliSessionId: string } | null = null;
  // A known CLI session id is what lets the chat's cost be read back from its transcript.
  let cliSessionId: string;
  const latest = msg.resumeLatest && !msg.slackThread ? getLatestChatCliSession(msg.workspaceId) : null;
  if (msg.slackThread) {
    const resolved = resolveSlackThread(msg.slackThread, msg.workspaceId, Date.now());
    if (!resolved.ok) return { ok: false, error: resolved.error };
    slack = { threadKey: msg.slackThread, cliSessionId: resolved.cliSessionId };
    cliSessionId = resolved.cliSessionId;
    opening = { leadingArgs: ["--resume", resolved.cliSessionId], trailingArgs: [], agentName: "chat" };
  } else if (msg.resumeLatest) {
    if (!latest) return { ok: false, error: `Workspace "${msg.workspaceId}" has no chat session to resume.` };
    cliSessionId = latest.cliSessionId;
    opening = { leadingArgs: ["--resume", latest.cliSessionId], trailingArgs: [], agentName: latest.agentName };
  } else {
    const built = buildChatOpening(msg, workspacePath);
    cliSessionId = crypto.randomUUID();
    opening = { leadingArgs: ["--session-id", cliSessionId], trailingArgs: [built.prompt], agentName: built.agentName };
  }
  await waitForCliSessionRelease(cliSessionId);
  await beginChatCost({ workspace: msg.workspaceId, agentName: opening.agentName }, cliSessionId, {
    resumed: slack !== null || latest !== null,
  });

  const sessionId = nextSessionId();
  if (ws) ws.data.sessionId = sessionId;

  const listeners = new Set<DataListener>();

  const systemPromptFile = await ensureSessionSystemPrompt(workspacePath, opening.agentName, sessionId, {
    workspaceId: msg.workspaceId,
  });

  const config = getConfig();
  const modelArgs = config.chat.model ? ["--model", config.chat.model] : [];
  const mcpArgs = aiwMcpConfigArgs();
  const rootArgs = await rootConfigArgs(workspacePath);
  // An interactive session asks for trust in its cwd, which aiw created.
  await trustDirectory(workspacePath).catch((err) =>
    console.warn("[chat] marking the workspace trusted failed (non-critical):", err),
  );
  // The session runs from the workspace directory, which lists none of the
  // worktrees' skills; each worktree has to be added for its repository's own
  // skills to be listed.
  const worktreeArgs = (await listWorkspaceRepos(msg.workspaceId)).flatMap((r) => ["--add-dir", r.worktreePath]);

  // The browser's xterm is the real viewport, so the PTY is born its size;
  // at any other size Claude's TUI draws boxes and status lines at a width the
  // viewport does not have. An unattended start has no viewport: the resume
  // that attaches one resizes.
  const size = msg.cols != null && msg.rows != null ? clampPtySize(msg.cols, msg.rows) : null;

  let proc;
  try {
    proc = spawnClaudeTerminal({
      args: [
        ...opening.leadingArgs,
        ...rootArgs,
        ...mcpArgs,
        ...worktreeArgs,
        "--append-system-prompt-file",
        systemPromptFile,
        ...modelArgs,
        ...opening.trailingArgs,
      ],
      cwd: workspacePath,
      listeners,
      ...(size && { cols: size.cols, rows: size.rows }),
    });
  } catch (err) {
    void cleanupSessionSystemPrompt(systemPromptFile);
    return { ok: false, error: `Failed to spawn claude: ${err}` };
  }

  const startedAt = Date.now();
  const session: ChatSession = {
    id: sessionId,
    workspaceId: msg.workspaceId,
    cliSessionId,
    proc,
    listeners,
    exited: false,
    exitCode: null,
    outputBuffer: [],
    activeWs: ws,
    exitedAt: null,
    startedAt,
    lastOutputAt: startedAt,
    lastInputAt: startedAt,
    progress: UNKNOWN_TURN_PROGRESS,
    waitingDecidedForOutputAt: null,
    cols: size?.cols ?? DEFAULT_PTY_COLS,
    rows: size?.rows ?? DEFAULT_PTY_ROWS,
    ...(slack && { slackThread: slack.threadKey }),
  };
  chatSessions.set(sessionId, session);
  persistSessionCreated(session);
  if (!slack) setLatestChatCliSession(msg.workspaceId, cliSessionId, opening.agentName);
  unarchiveWorkspace(msg.workspaceId);

  // Forward PTY output to buffer (raw bytes) + active WebSocket (decoded text)
  const outputListener: DataListener = (data, rawData) => {
    session.lastOutputAt = Date.now();
    session.progress = readTurnProgress(data, session.progress);
    session.outputBuffer.push(rawData);
    session.outputBuffer = trimBuffer(session.outputBuffer);
    if (session.activeWs) {
      send(session.activeWs, { type: "output", data });
    }
  };
  listeners.add(outputListener);

  // Track process exit and clean up per-session system prompt file
  const release = proc.exited.then(async (code) => {
    session.exited = true;
    session.exitCode = code;
    session.exitedAt = Date.now();
    persistSessionExited(sessionId, code);
    // The thread's session idles out on its last Slack turn; the turns typed
    // here count as activity too.
    if (slack) setSession(slack.threadKey, slack.cliSessionId, Date.now());
    if (session.activeWs) {
      send(session.activeWs, { type: "exited", code });
    }
    void cleanupSessionSystemPrompt(systemPromptFile);
    await settleChatCost(cliSessionId).catch((err) =>
      console.warn(`[chat-server] Failed to record cost for ${sessionId}:`, err),
    );
  });
  const settled = release
    .catch((err) => console.error(`[chat-server] Exit handling failed for ${sessionId}:`, err))
    .finally(() => {
      if (cliSessionReleases.get(cliSessionId) === settled) cliSessionReleases.delete(cliSessionId);
    });
  cliSessionReleases.set(cliSessionId, settled);

  console.log(`[chat-server] Session ${sessionId} started for workspace "${msg.workspaceId}"`);
  return { ok: true, sessionId };
}

export async function handleStart(ws: Ws, msg: StartMsg): Promise<void> {
  // Refuse before touching the caller's existing session — a rejected start
  // must not cost them a live one.
  const refusal = await refuseStart(msg);
  if (refusal) {
    send(ws, { type: "error", message: refusal });
    return;
  }

  if (ws.data.sessionId) endSession(ws.data.sessionId);
  // Scoped to the workspace being started, so a stale id cannot end a chat
  // somewhere else.
  if (msg.replaces && chatSessions.get(msg.replaces)?.workspaceId === msg.workspaceId) {
    endSession(msg.replaces);
  }

  const outcome = await spawnSession(msg, ws);
  if (!outcome.ok) {
    send(ws, { type: "error", message: outcome.error });
    return;
  }
  send(ws, { type: "started", sessionId: outcome.sessionId });
}

export function handleResume(ws: Ws, msg: Extract<ClientMessage, { type: "resume" }>): void {
  const session = chatSessions.get(msg.sessionId);
  if (!session) {
    send(ws, { type: "error", message: "Session not found" });
    return;
  }

  session.activeWs = ws;
  ws.data.sessionId = msg.sessionId;

  send(ws, {
    type: "resumed",
    sessionId: session.id,
    exited: session.exited,
    exitCode: session.exitCode ?? undefined,
    bufferedChunks: session.outputBuffer.length,
  });

  // Replay buffered output — re-decode from raw bytes so multi-byte
  // UTF-8 characters that were split across chunks are decoded correctly.
  const replayDecoder = new TextDecoder();
  for (const chunk of session.outputBuffer) {
    const text = replayDecoder.decode(chunk, { stream: true });
    if (text) {
      send(ws, { type: "output", data: text });
    }
  }
  // Flush any trailing bytes held by the streaming decoder
  const trailing = replayDecoder.decode();
  if (trailing) {
    send(ws, { type: "output", data: trailing });
  }

  send(ws, { type: "replay_done" });

  // Only now resize, and only if the reconnecting browser is a different size:
  // the replayed bytes were drawn for the old size, so the SIGWINCH repaint has
  // to land after them or history overwrites the repaint. An identical size
  // needs no repaint — the replay reproduces the frame as it was drawn.
  if (msg.cols != null && msg.rows != null) {
    applyResize(session, msg.cols, msg.rows);
  }

  console.log(
    `[chat-server] Session ${session.id} resumed (${session.outputBuffer.length} buffered chunks, exited=${session.exited})`,
  );
}

/**
 * Push a new size into a live PTY and record it. Skips a resize to the size the
 * PTY already has, since that raises no SIGWINCH and buys nothing.
 */
function applyResize(session: ChatSession, cols: number, rows: number): void {
  if (session.exited) return;
  const next = clampPtySize(cols, rows);
  if (next.cols === session.cols && next.rows === session.rows) return;
  if (!resizeTerminal(session.proc, next.cols, next.rows)) return;
  session.cols = next.cols;
  session.rows = next.rows;
}

export function handleResize(ws: Ws, msg: Extract<ClientMessage, { type: "resize" }>): void {
  const session = ws.data.sessionId ? chatSessions.get(ws.data.sessionId) : null;
  // A resize for a gone session is not worth an error frame — the browser
  // reports one on every layout change, including while a session is ending.
  if (!session) return;
  applyResize(session, msg.cols, msg.rows);
}

export function handleInput(ws: Ws, msg: Extract<ClientMessage, { type: "input" }>): void {
  const session = ws.data.sessionId ? chatSessions.get(ws.data.sessionId) : null;
  if (!session || session.exited) {
    send(ws, {
      type: "error",
      message: "No active session",
    });
    return;
  }
  session.lastInputAt = Date.now();
  session.proc.terminal.write(msg.data);
}

export function handleKill(ws: Ws): void {
  const session = ws.data.sessionId ? chatSessions.get(ws.data.sessionId) : null;
  if (session && !session.exited) {
    session.proc.kill();
  }
  // Explicit kill: remove session entirely
  if (session) {
    chatSessions.delete(session.id);
    persistSessionDeleted(session.id);
  }
}

export function handleClose(ws: Ws): void {
  const wsData = ws.data;
  if (wsData.sessionId) {
    const session = chatSessions.get(wsData.sessionId);
    // Another connection may have resumed the session since; it keeps it.
    if (session && session.activeWs === ws) {
      // Detach WebSocket but keep session alive for resume
      session.activeWs = null;
      console.log(`[chat-server] WebSocket detached from session ${wsData.sessionId} (process continues)`);
    }
  }
}
