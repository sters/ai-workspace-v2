import { getInboxItem, resolveInboxItem } from "@/lib/db/inbox";
import { inboxResolveSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

/** A person marks an item done or lets it go; a later message reopens it. */
export async function POST(request: Request) {
  const parsed = parseBody(inboxResolveSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { itemId, as } = parsed.data;
  if (!getInboxItem(itemId)) return Response.json({ error: "Inbox item not found" }, { status: 404 });
  resolveInboxItem(itemId, as === "done" ? "person" : "dismissed");
  return Response.json({ ok: true });
}
