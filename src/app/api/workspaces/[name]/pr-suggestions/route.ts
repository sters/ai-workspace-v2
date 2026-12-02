import { findInboxItemId, resolveInboxItem } from "@/lib/db/inbox";
import { getWorkspacePrSuggestions } from "@/lib/pr-watcher";

/** What the PR tab proposes doing about this workspace's PRs. */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  return Response.json(await getWorkspacePrSuggestions(decodeURIComponent(name)));
}

/** Dismiss the current triage proposal: its comments and failing CI close; only what happens later is proposed again. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const id = findInboxItemId("pr", decodeURIComponent(name));
  if (id !== null) resolveInboxItem(id, "dismissed");
  return Response.json({ ok: true });
}
