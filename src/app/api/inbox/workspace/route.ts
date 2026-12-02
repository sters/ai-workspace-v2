import { getConfig } from "@/lib/config";
import { getInboxItem, setInboxItemWorkspace } from "@/lib/db/inbox";
import { readSlackConversation } from "@/lib/inbox/slack-api";
import { inboxItemIdSchema } from "@/lib/schemas";
import { createSlackWorkspace } from "@/lib/slack-server/workspace-create";
import { parseBody } from "@/lib/validate";

const FAILURES = {
  "no-repositories": "No repository fits the conversation; create the workspace by hand.",
  "plan-failed": "Could not decide the repositories for the conversation.",
} as const;

/**
 * Creates a workspace from a Slack item's conversation (quick create, with the
 * repositories picked by a model as Slack's `ws` does) and links the item to it
 * inside aiw only: nothing is posted to Slack and the thread is not bound.
 */
export async function POST(request: Request) {
  const parsed = parseBody(inboxItemIdSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const item = getInboxItem(parsed.data.itemId);
  if (!item || item.source !== "slack") return Response.json({ error: "Slack inbox item not found" }, { status: 404 });
  if (item.workspace) return Response.json({ workspace: item.workspace });

  const config = getConfig();
  const transcript = await readSlackConversation(item, config.slack.userToken);
  const description = [`Slack: ${item.title}${item.url ? ` — ${item.url}` : ""}`, "", transcript].join("\n");
  const created = await createSlackWorkspace(`http://localhost:${config.server.port}`, description);
  if (!created.ok) {
    const error = created.reason === "create-failed" ? created.error : FAILURES[created.reason];
    return Response.json({ error }, { status: 502 });
  }
  setInboxItemWorkspace(item.id, created.workspace);
  return Response.json({ workspace: created.workspace });
}
