import { describe, expect, it, beforeEach, vi } from "bun:test";
import type { Operation, OperationListItem } from "@/types/operation";
import { getDb, _resetDb, _setDbPath, insertOperation, updateOperationStatus } from "@/lib/db";

const mockGetOperationSummaries = vi.fn<() => OperationListItem[]>();

vi.mock("@/lib/pipeline", () => ({
  getOperationSummaries: () => mockGetOperationSummaries(),
}));

function op(
  id: string,
  type: Operation["type"],
  status: Operation["status"],
  workspace: string,
  minute: number,
): Operation {
  const at = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
  return { id, type, workspace, status, startedAt: at, completedAt: status === "running" ? undefined : at };
}

async function list(query: string): Promise<string[]> {
  const { GET } = await import("@/app/api/operations/route");
  const response = GET(new Request(`http://localhost/api/operations?${query}`));
  expect(response.ok).toBe(true);
  return ((await response.json()) as OperationListItem[]).map((o) => o.id);
}

describe("GET /api/operations filters", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
    for (const o of [
      op("stored-review", "review", "failed", "acme-widgets", 1),
      op("stored-harvest", "harvest-lessons", "completed", "other", 2),
    ]) {
      insertOperation(o);
      updateOperationStatus(o.id, o.status, o.completedAt);
    }
    mockGetOperationSummaries.mockReturnValue([
      op("live-review", "review", "running", "acme-widgets", 3),
      op("live-harvest", "harvest-lessons", "running", "other", 4),
      op("done-review", "review", "completed", "ACME-gadgets", 5),
    ]);
  });

  it("narrows finished operations from memory and the store alike", async () => {
    expect(await list("status=completed&type=review")).toEqual(["done-review", "stored-review"]);
    expect(await list("status=completed&outcome=failed")).toEqual(["stored-review"]);
    expect(await list("status=completed&q=acme")).toEqual(["done-review", "stored-review"]);
    expect(await list("status=completed&type=review,harvest-lessons&outcome=completed")).toEqual([
      "done-review",
      "stored-harvest",
    ]);
    expect(await list("status=completed&type=")).toEqual([]);
  });

  it("finds a workspace's finished operations however many others are newer", async () => {
    mockGetOperationSummaries.mockReturnValue([]);
    expect(await list("status=completed&workspace=acme-widgets&limit=1")).toEqual(["stored-review"]);
  });

  it("narrows running operations by type and workspace, and an outcome leaves none running", async () => {
    expect(await list("status=running&type=harvest-lessons")).toEqual(["live-harvest"]);
    expect(await list("status=running&q=widgets")).toEqual(["live-review"]);
    expect(await list("status=running&outcome=completed")).toEqual([]);
    expect(await list("status=running&type=")).toEqual([]);
  });
});
