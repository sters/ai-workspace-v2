import { getOperationSummaries } from "@/lib/pipeline-manager";
import { listStoredOperations, listRecentFinishedOperations } from "@/lib/operation-store";
import type { OperationListFilter, OperationListItem } from "@/types/operation";

const COMPLETED_LIMIT_DEFAULT = 50;
const COMPLETED_LIMIT_MAX = 200;

function parseLimit(raw: string | null): number {
  const parsed = raw == null ? NaN : parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return COMPLETED_LIMIT_DEFAULT;
  return Math.min(parsed, COMPLETED_LIMIT_MAX);
}

/** A comma-separated list; absent is undefined (no narrowing), empty is [] (matches nothing). */
function listParam(params: URLSearchParams, key: string): string[] | undefined {
  const raw = params.get(key);
  return raw === null ? undefined : raw.split(",").filter(Boolean);
}

/**
 * `type` and `outcome` (completed / failed), each a comma-separated list
 * matching any of its values, and `q` (part of the workspace name). An
 * `outcome` never matches a running operation.
 */
function parseFilter(params: URLSearchParams): OperationListFilter {
  return {
    types: listParam(params, "type"),
    statuses: listParam(params, "outcome")?.filter((o): o is "completed" | "failed" => o === "completed" || o === "failed"),
    workspace: params.get("q")?.trim() || undefined,
  };
}

function matches(op: OperationListItem, filter: OperationListFilter): boolean {
  return (
    (!filter.types || filter.types.includes(op.type)) &&
    (!filter.statuses || filter.statuses.includes(op.status as "completed" | "failed")) &&
    (!filter.workspace || op.workspace.toLowerCase().includes(filter.workspace.toLowerCase()))
  );
}

export function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const workspace = url.searchParams.get("workspace");
    const status = url.searchParams.get("status");
    const filter = parseFilter(url.searchParams);

    // Fast path: only return in-memory running operations (no disk I/O)
    if (status === "running") {
      let running = getOperationSummaries().filter((op) => op.status === "running" && matches(op, filter));
      if (workspace) {
        running = running.filter((op) => op.workspace === workspace);
      }
      running.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
      return Response.json(running);
    }

    // Recent finished (completed + failed). Merges in-memory non-running with stored,
    // dedups by id (in-memory wins), sorts by completedAt desc, caps at limit.
    if (status === "completed") {
      const limit = parseLimit(url.searchParams.get("limit"));
      const finishedInMemory = getOperationSummaries().filter((op) => op.status !== "running");
      const inMemoryIds = new Set(finishedInMemory.map((op) => op.id));
      const inMemory = finishedInMemory.filter((op) => matches(op, filter));
      const stored = listRecentFinishedOperations(limit, filter).filter((op) => !inMemoryIds.has(op.id));
      let merged: OperationListItem[] = [...inMemory, ...stored];
      if (workspace) {
        merged = merged.filter((op) => op.workspace === workspace);
      }
      merged.sort((a, b) => {
        const at = new Date(a.completedAt ?? a.startedAt).getTime();
        const bt = new Date(b.completedAt ?? b.startedAt).getTime();
        return bt - at;
      });
      return Response.json(merged.slice(0, limit));
    }

    // Full listing: merge in-memory summaries with disk-stored summaries
    const inMemory = getOperationSummaries();
    const inMemoryIds = new Set(inMemory.map((op) => op.id));

    // When workspace is specified, only scan that directory on disk
    const stored = listStoredOperations(workspace ?? undefined).filter((op) => !inMemoryIds.has(op.id));
    let merged: OperationListItem[] = [...inMemory, ...stored];

    // Filter in-memory operations by workspace (disk ones are already filtered)
    if (workspace) {
      merged = merged.filter((op) => op.workspace === workspace);
    }

    // Sort: running first, then by startedAt descending
    merged.sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (a.status !== "running" && b.status === "running") return 1;
      return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
    });

    return Response.json(merged);
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
