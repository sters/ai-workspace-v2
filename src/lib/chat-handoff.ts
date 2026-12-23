/**
 * What a page hands to the chat page it navigates to: a task, a topic, an
 * instruction, or which chat variant to open.
 *
 * Kept in `sessionStorage`, not the URL: the text can be longer than a query string
 * allows, and a URL would start the session again on every reload. It stays readable
 * until the chat page reports it delivered. The TTL drops one that never was, so a
 * later visit does not start an unwanted session.
 */

export interface ChatHandoff {
  /** Start a task chat on this request (quick create). */
  task?: string;
  /** Start a new session whose opening message is this topic (Pull Requests and Changes tabs). */
  discussion?: string;
  /** Start a new session that carries this instruction out (Verify tab). */
  startPrompt?: string;
  /** Open a chat about this review session. */
  reviewTimestamp?: string;
  /** Open a chat about the research report. */
  researchChat?: boolean;
}

export const CHAT_HANDOFF_TTL_MS = 10 * 60 * 1000;

function key(workspaceId: string): string {
  return `aiw-chat-handoff:${workspaceId}`;
}

export function stashChatHandoff(
  workspaceId: string,
  handoff: ChatHandoff,
  now: number = Date.now(),
): void {
  try {
    sessionStorage.setItem(key(workspaceId), JSON.stringify({ handoff, at: now }));
  } catch {
    // Storage unavailable: the chat page then opens as if navigated to directly.
  }
}

export function peekChatHandoff(workspaceId: string, now: number = Date.now()): ChatHandoff | null {
  try {
    const raw = sessionStorage.getItem(key(workspaceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { handoff?: ChatHandoff; at?: number };
    if (!parsed.handoff || typeof parsed.at !== "number" || now - parsed.at > CHAT_HANDOFF_TTL_MS) {
      sessionStorage.removeItem(key(workspaceId));
      return null;
    }
    return parsed.handoff;
  } catch {
    return null;
  }
}

export function clearChatHandoff(workspaceId: string): void {
  try {
    sessionStorage.removeItem(key(workspaceId));
  } catch {
    // nothing to clear
  }
}

export function chatPagePath(workspaceId: string): string {
  return `/workspace/${encodeURIComponent(workspaceId)}/chat/interactive`;
}
