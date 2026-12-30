import { getConfig } from "@/lib/config";
import { getInboxItem, setInboxItemDraft, settleInboxEntries } from "@/lib/db/inbox";
import { listInboxReactions } from "@/lib/db/settings-lists";
import { addSlackReaction } from "@/lib/inbox/slack-api";
import { inboxReactSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

/** Reacts as the person to the item's latest message, one of the configured inbox reactions, and settles what it answers. */
export async function POST(request: Request) {
  const parsed = parseBody(inboxReactSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { itemId, reaction } = parsed.data;
  if (!listInboxReactions().includes(reaction))
    return Response.json({ error: `${reaction} is not an inbox reaction` }, { status: 400 });
  const item = getInboxItem(itemId);
  const latest = item?.source === "slack" ? item.entries.at(-1) : undefined;
  if (!item || !latest) return Response.json({ error: "Slack inbox item not found" }, { status: 404 });

  const reacted = await addSlackReaction(item, latest.key, reaction, getConfig().slack.userToken);
  if (!reacted.ok) return Response.json({ error: `Could not react: ${reacted.error}` }, { status: 502 });
  settleInboxEntries(itemId, { settledBy: "reply", upTo: latest.occurredAt });
  setInboxItemDraft(itemId, null, null);
  return Response.json({ ok: true });
}
