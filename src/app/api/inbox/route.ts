import { getConfig } from "@/lib/config";
import { getOperation } from "@/lib/db/operations";
import { listInboxGaps, listInboxItems, pruneInbox } from "@/lib/db/inbox";
import { listInboxReactions } from "@/lib/db/settings-lists";
import { listUnarchivedWorkspaceNames, reopenEntriesOfFailedOperations, syncPrInbox } from "@/lib/pr-watcher";

const GAPS_SHOWN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The inbox: `?workspace=` narrows it to one workspace, `?includeDone=1` keeps
 * closed items. PR items are brought up to date first, and the auto-dismissal
 * and body retention applied.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const workspace = url.searchParams.get("workspace") ?? undefined;
  const includeDone = url.searchParams.get("includeDone") === "1";

  pruneInbox();
  reopenEntriesOfFailedOperations();
  for (const name of workspace ? [workspace] : await listUnarchivedWorkspaceNames()) await syncPrInbox(name);

  const items = listInboxItems({ workspace, includeDone }).map((item) => {
    const draftStatus = item.draftOperationId ? getOperation(item.draftOperationId)?.status : undefined;
    return { ...item, drafting: draftStatus === "running", draftFailed: draftStatus === "failed" && !item.draft };
  });
  const { inboxUserId, userToken } = getConfig().slack;
  return Response.json({
    items,
    gaps: listInboxGaps("slack", new Date(Date.now() - GAPS_SHOWN_MS)),
    slack: {
      collecting: Boolean(inboxUserId),
      canReply: Boolean(inboxUserId && userToken),
      reactions: listInboxReactions(),
    },
  });
}
