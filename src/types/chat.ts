export interface ChatSessionInfo {
  id: string;
  workspaceId: string;
  startedAt: number;
  /**
   * Whether the session is working rather than waiting for the user to type, derived on the chat
   * server from the PTY.
   *
   * Optional because the chat server can be running an older build than the web server. Absent means
   * unknown, never `false`.
   */
  busy?: boolean;
  /** The Slack thread whose conversation this session continues. */
  slackThread?: string;
}

export type SessionState = "idle" | "connecting" | "resuming" | "running" | "exited";

export type { ServerMessage } from "./chat-server";
