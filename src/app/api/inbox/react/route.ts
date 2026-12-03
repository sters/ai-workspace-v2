import { getConfig } from "@/lib/config";
import { getInboxItem, settleInboxEntries } from "@/lib/db/inbox";
import { addSlackReaction } from "@/lib/inbox/slack-api";
import { inboxReactSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

/** Reacts as the person to the item's latest message, one of `slack.inboxReactions`, and settles what it answers. */
export async function POST(request: Request) {
  const parsed = parseBody(inboxReactSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { itemId, reaction } = parsed.data;
  const { inboxReactions, userToken } = getConfig().slack;
  if (!inboxReactions.includes(reaction)) return Response.json({ error: `${reaction} is not in slack.inboxReactions` }, { status: 400 });
  const item = getInboxItem(itemId);
  const latest = item?.source === "slack" ? item.entries.at(-1) : undefined;
  if (!item || !latest) return Response.json({ error: "Slack inbox item not found" }, { status: 404 });

  const reacted = await addSlackReaction(item, latest.key, reaction, userToken);
  if (!reacted.ok) return Response.json({ error: `Could not react: ${reacted.error}` }, { status: 502 });
  settleInboxEntries(itemId, { settledBy: "reply", upTo: latest.occurredAt });
  return Response.json({ ok: true });
}
