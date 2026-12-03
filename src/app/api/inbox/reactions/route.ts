import { listInboxReactions, setInboxReactions } from "@/lib/db/settings-lists";
import { inboxReactionsSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

export async function GET() {
  return Response.json({ reactions: listInboxReactions() });
}

export async function PUT(request: Request) {
  const parsed = parseBody(inboxReactionsSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  setInboxReactions(parsed.data.reactions);
  return Response.json({ reactions: listInboxReactions() });
}
