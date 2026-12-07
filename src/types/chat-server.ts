import type { DataListener, TerminalSubprocess } from "@/types/pty";
import type { TurnProgress } from "@/lib/chat-server/activity";

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export interface ChatSession {
  id: string;
  workspaceId: string;
  /** The Claude CLI session this PTY runs, whose transcript holds the chat's cost. */
  cliSessionId: string;
  proc: TerminalSubprocess;
  listeners: Set<DataListener>;
  exited: boolean;
  exitCode: number | null;
  outputBuffer: Uint8Array[];
  activeWs: { send(data: string): void } | null;
  exitedAt: number | null;
  startedAt: number;
  /**
   * When the PTY last wrote. Seeded with `startedAt`, so a session that has not
   * drawn its first frame yet reads as working rather than as idle.
   */
  lastOutputAt: number;
  /**
   * When the browser last sent keystrokes. Seeded with `startedAt`, so the
   * opening turn — which nobody typed — reads as work rather than as echo.
   */
  lastInputAt: number;
  /** Whether Claude has a turn open, per the TUI's progress marker. */
  progress: TurnProgress;
  /** See `ChatActivityState` in `lib/chat-server/activity.ts`. */
  waitingDecidedForOutputAt: number | null;
  /** The Slack thread whose conversation this session continues. */
  slackThread?: string;
  /** Size the PTY currently has, so a no-op resize can be skipped. */
  cols: number;
  rows: number;
}

// ---------------------------------------------------------------------------
// WebSocket data attached to each connection
// ---------------------------------------------------------------------------

export interface WsData {
  sessionId: string | null;
}

// ---------------------------------------------------------------------------
// Client → Server messages
// ---------------------------------------------------------------------------

interface StartMessage {
  type: "start";
  workspaceId: string;
  initialPrompt?: string;
  reviewTimestamp?: string;
  researchChat?: boolean;
  /**
   * What the user wants done, handed to the session as its opening request.
   * Unlike `initialPrompt`, which replaces the built prompt wholesale, this is
   * folded into one — the session still reads the README first — and it
   * selects the system prompt that has the session get on with the work
   * instead of acknowledging and waiting.
   */
  task?: string;
  /**
   * What the user wants to talk about — the Pull Requests tab's selection. It
   * becomes the opening message, and its system prompt has the session read
   * what the topic points at and say how it stands before waiting.
   */
  discussion?: string;
  /**
   * Content of a saved chat start prompt. Appended to the plain chat's opening
   * message, under a system prompt that has the first turn carry it out.
   */
  startPrompt?: string;
  /**
   * The session this start takes the place of. A new chat opens a new
   * connection, which holds no session, so without it the displaced session
   * keeps running with nothing left to reach it from the chat tab.
   */
  replaces?: string;
  /**
   * Key of a Slack thread bound to this workspace. The session resumes that
   * thread's CLI session instead of opening on a prompt of its own.
   */
  slackThread?: string;
  /**
   * Reopen the CLI session of the workspace's latest plain chat with
   * `--resume`, so a chat whose process ended keeps its conversation.
   */
  resumeLatest?: boolean;
  /** Size of the browser terminal, so the PTY is born at the right size. */
  cols?: number;
  rows?: number;
}

interface InputMessage {
  type: "input";
  data: string;
}

interface ResizeMessage {
  type: "resize";
  cols: number;
  rows: number;
}

interface KillMessage {
  type: "kill";
}

interface ResumeMessage {
  type: "resume";
  sessionId: string;
  /** Size of the reconnecting browser terminal; may differ from the PTY's. */
  cols?: number;
  rows?: number;
}

export type ClientMessage = StartMessage | InputMessage | ResizeMessage | KillMessage | ResumeMessage;

// ---------------------------------------------------------------------------
// Server → Client messages
// ---------------------------------------------------------------------------

interface ServerOutputMessage {
  type: "output";
  data: string;
}

interface ServerStartedMessage {
  type: "started";
  sessionId: string;
}

interface ServerExitedMessage {
  type: "exited";
  code: number;
}

interface ServerErrorMessage {
  type: "error";
  message: string;
}

interface ServerResumedMessage {
  type: "resumed";
  sessionId: string;
  exited: boolean;
  exitCode?: number;
  bufferedChunks: number;
}

interface ServerReplayDoneMessage {
  type: "replay_done";
}

export type ServerMessage =
  | ServerOutputMessage
  | ServerStartedMessage
  | ServerExitedMessage
  | ServerErrorMessage
  | ServerResumedMessage
  | ServerReplayDoneMessage;
