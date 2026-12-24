/**
 * `draft-inbox-reply` — the inbox's *Draft a reply* button. One child reads the
 * Slack conversation (with the inbox user's token when there is one) and may
 * look facts up with read-only tools, then returns a draft that is stored on
 * the item for the person to edit and send. Nothing is posted.
 */

import { getConfig, getResolvedWorkspaceRoot, getWorkspaceDir } from "@/lib/config";
import { getInboxItem, setInboxItemDraft } from "@/lib/db/inbox";
import { readSlackConversation } from "@/lib/inbox/slack-api";
import { buildInboxReplyPrompt, INBOX_REPLY_SCHEMA } from "@/lib/templates/prompts/inbox-reply";
import { STEP_TYPES, type PipelinePhase } from "@/types/pipeline";

/** What draft operations are filed under in place of a workspace. */
export const INBOX_LABEL = "inbox";

const AIW_MCP = "mcp__ai-workspace__";

/** Reads only: no edits, no posting, no operations. */
export const INBOX_REPLY_ALLOWED_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  ...[
    "pr view",
    "pr list",
    "pr checks",
    "pr diff",
    "issue view",
    "issue list",
    "run view",
    "run list",
    "search",
    "repo view",
  ].map((cmd) => `Bash(gh ${cmd}:*)`),
  ...["log", "show", "diff", "status"].map((cmd) => `Bash(git ${cmd}:*)`),
  ...["list_workspaces", "get_workspace", "list_operations", "get_operation"].map((tool) => `${AIW_MCP}${tool}`),
];

/** The draft out of the child's answer; null when it gave none. */
export function parseInboxDraft(raw: string): string | null {
  try {
    const draft = (JSON.parse(raw) as { draft?: unknown }).draft;
    return typeof draft === "string" && draft.trim() ? draft.trim() : null;
  } catch {
    return null;
  }
}

export function buildDraftInboxReplyPipeline(itemId: number): PipelinePhase[] {
  return [
    {
      kind: "function",
      label: "Draft a reply",
      timeoutMs: 10 * 60 * 1000,
      maxRetries: 0,
      fn: async (ctx) => {
        const item = getInboxItem(itemId);
        const { inboxUserId, userToken } = getConfig().slack;
        if (!item || item.source !== "slack" || !inboxUserId) {
          ctx.emitResult(
            "Nothing to draft: the item is gone, is not a Slack conversation, or slack.inboxUserId is not set.",
          );
          return false;
        }

        ctx.emitStatus("Reading the conversation...");
        const transcript = await readSlackConversation(item, userToken);
        const workspacePath = item.workspace ? `${getWorkspaceDir()}/${item.workspace}` : null;

        let raw = "";
        const ok = await ctx.runChild(
          "draft-reply",
          buildInboxReplyPrompt({ me: inboxUserId, title: item.title, transcript, workspacePath }),
          {
            cwd: getResolvedWorkspaceRoot(),
            aiwMcp: true,
            allowedTools: INBOX_REPLY_ALLOWED_TOOLS,
            jsonSchema: INBOX_REPLY_SCHEMA as unknown as Record<string, unknown>,
            skipAskUserQuestion: true,
            stepType: STEP_TYPES.DRAFT_INBOX_REPLY,
            onResultText: (text) => {
              raw = text;
            },
          },
        );
        if (!ok) return false;

        const draft = parseInboxDraft(raw);
        if (!draft) {
          ctx.emitResult("The answer carried no draft.");
          return false;
        }
        setInboxItemDraft(itemId, draft, ctx.operationId);
        ctx.emitResult(draft);
        return true;
      },
    },
  ];
}
