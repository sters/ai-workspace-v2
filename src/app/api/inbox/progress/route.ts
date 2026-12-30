import { dismissInboxCiReasons, findInboxItemId, markInboxEntriesInProgress } from "@/lib/db/inbox";
import { inboxProgressSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

/** A triage started from the Pull Requests tab: its comments are in progress and the failing CI of the repositories it covers is let go. */
export async function POST(request: Request) {
  const parsed = parseBody(inboxProgressSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { workspace, commentUrls, ciRepos, operationId } = parsed.data;
  const id = findInboxItemId("pr", workspace);
  if (id !== null) {
    markInboxEntriesInProgress(id, commentUrls, operationId);
    if (ciRepos.length > 0) dismissInboxCiReasons(id, ciRepos);
  }
  return Response.json({ ok: true });
}
