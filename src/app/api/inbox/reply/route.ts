import { getConfig } from "@/lib/config";
import { getInboxItem, setInboxItemDraft, settleInboxEntries } from "@/lib/db/inbox";
import { postSlackReply } from "@/lib/inbox/slack-api";
import { slackTsToIso } from "@/lib/inbox/slack";
import { inboxReplySchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

/** Posts the person's reply as them, in the item's thread or DM, and settles what it answers. */
export async function POST(request: Request) {
  const parsed = parseBody(inboxReplySchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { itemId, text } = parsed.data;
  const item = getInboxItem(itemId);
  if (!item || item.source !== "slack") return Response.json({ error: "Slack inbox item not found" }, { status: 404 });

  const posted = await postSlackReply(item, text, getConfig().slack.userToken);
  if (!posted.ok) return Response.json({ error: `Could not post: ${posted.error}` }, { status: 502 });
  settleInboxEntries(itemId, { settledBy: "reply", upTo: slackTsToIso(posted.ts) });
  setInboxItemDraft(itemId, null, null);
  return Response.json({ ok: true });
}
