import { beforeEach, describe, expect, it, vi } from "bun:test";
import { findingMarker, readPostedState } from "@/lib/workspace/pr-review-comments";
import type { FindingsTargetPr } from "@/types/review-findings";

const { runProcess } = vi.hoisted(() => ({ runProcess: vi.fn() }));
vi.mock("@/lib/process/run", () => ({ runProcess }));

const pr = { host: "github.com", owner: "acme", repo: "widgets", number: 1 } as FindingsTargetPr;

/** Serves each list by page, 100 entries at a time. */
function serve(lists: Record<string, unknown[]>) {
  runProcess.mockImplementation(async (args: string[]) => {
    const url = new URL(args[4], "https://api");
    const list = lists[url.pathname.split("/pulls/1")[1]] ?? [];
    const page = Number(url.searchParams.get("page"));
    return { exitCode: 0, stdout: JSON.stringify(list.slice((page - 1) * 100, page * 100)), stderr: "" };
  });
}

describe("readPostedState", () => {
  beforeEach(() => runProcess.mockReset());

  it("finds a finding posted in a review's body, and one past the first page of comments", async () => {
    const filler = Array.from({ length: 100 }, () => ({ body: "x" }));
    serve({
      "/reviews": [{ id: 1, state: "COMMENTED", body: findingMarker("in-body") }],
      "/comments": [...filler, { body: findingMarker("late") }],
    });
    const { postedIds, problem } = await readPostedState(pr, "/ws");
    expect(problem).toBeNull();
    expect([...postedIds].sort()).toEqual(["in-body", "late"]);
  });

  it("reads a pending review's own comments, wherever it is in the list", async () => {
    const filler = Array.from({ length: 100 }, (_, id) => ({ id: id + 10, state: "COMMENTED" }));
    serve({
      "/reviews": [...filler, { id: 7, state: "PENDING" }],
      "/reviews/7/comments": [{ body: findingMarker("pending") }],
    });
    const { postedIds, pendingReviewId } = await readPostedState(pr, "/ws");
    expect(pendingReviewId).toBe(7);
    expect(postedIds.has("pending")).toBe(true);
  });
});
