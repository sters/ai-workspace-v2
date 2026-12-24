import { getInboxItem, setInboxItemDraft } from "@/lib/db/inbox";
import { startOperationPipeline, ConcurrencyLimitError } from "@/lib/pipeline";
import { buildDraftInboxReplyPipeline, INBOX_LABEL } from "@/lib/pipelines/draft-inbox-reply";
import { inboxItemIdSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

export async function POST(request: Request) {
  const parsed = parseBody(inboxItemIdSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { itemId } = parsed.data;
  if (getInboxItem(itemId)?.source !== "slack")
    return Response.json({ error: "Slack inbox item not found" }, { status: 404 });

  try {
    const operation = startOperationPipeline(
      "draft-inbox-reply",
      INBOX_LABEL,
      buildDraftInboxReplyPipeline(itemId),
      undefined,
      {
        itemId: String(itemId),
      },
    );
    setInboxItemDraft(itemId, null, operation.id);
    return Response.json(operation);
  } catch (err) {
    if (err instanceof ConcurrencyLimitError) return Response.json({ error: err.message }, { status: 429 });
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
