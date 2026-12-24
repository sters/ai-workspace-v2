import type { ChatSession } from "@/types/chat-server";
import { upsertChatSession, markChatSessionExited, deleteChatSession } from "@/lib/db/chat-sessions";

export const chatSessions = new Map<string, ChatSession>();
let sessionCounter = 0;

export function nextSessionId(): string {
  return `chat-${++sessionCounter}-${Date.now()}`;
}

export function persistSessionCreated(session: ChatSession): void {
  upsertChatSession({
    id: session.id,
    workspaceId: session.workspaceId,
    startedAt: session.startedAt,
  });
}

export function persistSessionExited(id: string, exitCode: number | null): void {
  markChatSessionExited(id, exitCode);
}

export function persistSessionDeleted(id: string): void {
  deleteChatSession(id);
}
