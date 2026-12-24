import { beforeEach, describe, expect, it, vi } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetConfig, _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import { addInboxEntry, getInboxItem, setInboxItemReasons, upsertInboxItem } from "@/lib/db/inbox";
import { operations } from "@/lib/pipeline/store";
import type { ManagedOperation } from "@/lib/pipeline/types";
import type { PrReviewThread, WorkspacePullRequest } from "@/types/pull-request";

const startOperationPipeline = vi.hoisted(() => vi.fn());
const listWorkspacePullRequests = vi.hoisted(() => vi.fn());
const fetchPrCheckFailureLogs = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pipeline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pipeline")>()),
  startOperationPipeline,
}));
vi.mock("@/lib/workspace/pr-threads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/pr-threads")>()),
  listWorkspacePullRequests,
}));
vi.mock("@/lib/workspace/pr-check-logs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/pr-check-logs")>()),
  fetchPrCheckFailureLogs,
}));

const { POST } = await import("@/app/api/inbox/pr-action/route");

function thread(id: string, url: string): PrReviewThread {
  return {
    id,
    kind: "review-thread",
    isResolved: false,
    isOutdated: false,
    path: "src/cache.ts",
    line: 10,
    comments: [{ url, author: "reviewer", body: `comment ${id}`, createdAt: "2026-12-01T00:00:00Z" }],
  };
}

const widgets = {
  repoName: "widgets",
  repoPath: "github.com/acme/widgets",
  worktreePath: "/ws/feat/widgets",
  url: "https://github.com/acme/widgets/pull/1",
  title: "Cache",
  state: "OPEN",
  baseRefName: "main",
  threads: [thread("T1", "u1"), thread("T2", "u2")],
  checks: { checks: [{ name: "test", state: "failure", url: "https://ci/1" }] },
} as unknown as WorkspacePullRequest;

function prItem() {
  const id = upsertInboxItem({
    source: "pr",
    key: "feat",
    section: "pr",
    workspace: "feat",
    title: "feat",
    url: null,
    meta: {},
  });
  const entry = (key: string, state: "open" | "done") => ({
    key,
    author: "reviewer",
    authorName: null,
    body: key,
    url: key,
    occurredAt: "2026-12-01T00:00:00.000Z",
    state,
    settledBy: state === "done" ? ("github" as const) : null,
  });
  addInboxEntry(id, entry("u1", "open"));
  addInboxEntry(id, entry("u2", "done"));
  setInboxItemReasons(id, [{ kind: "ci-failing", repoName: "widgets", since: null }]);
  return id;
}

const act = (itemId: number, action: string) =>
  POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify({ itemId, action }) }));

describe("/api/inbox/pr-action", () => {
  beforeEach(() => {
    _resetDb();
    _resetConfig();
    _resetWorkspaceRoot();
    setWorkspaceRoot(fs.mkdtempSync(path.join(os.tmpdir(), "aiw-inbox-pr-action-")));
    _setDbPath(":memory:");
    getDb();
    operations.clear();
    startOperationPipeline.mockReset();
    startOperationPipeline.mockReturnValue({ id: "op-1" });
    listWorkspacePullRequests.mockReset();
    listWorkspacePullRequests.mockResolvedValue({ pullRequests: [widgets], problems: [] });
    fetchPrCheckFailureLogs.mockReset();
    fetchPrCheckFailureLogs.mockResolvedValue([
      { repoName: "widgets", name: "test", url: "https://ci/1", excerpt: "FAIL cache.test.ts", truncated: false },
    ]);
  });

  it("triages the open comments and failing CI in one run scoped to their repository", async () => {
    const id = prItem();
    const res = await act(id, "triage");
    expect(res.status).toBe(200);

    const [type, workspace, , , inputs] = startOperationPipeline.mock.calls[0];
    expect([type, workspace]).toEqual(["autonomous", "feat"]);
    expect(inputs).toMatchObject({ startWith: "update-todo", repo: "widgets" });
    expect(inputs.instruction).toContain("comment T1");
    expect(inputs.instruction).not.toContain("comment T2");
    expect(inputs.instruction).toContain("FAIL cache.test.ts");

    const item = getInboxItem(id)!;
    expect(item.entries.find((e) => e.key === "u1")).toMatchObject({ state: "in_progress", operationId: "op-1" });
    expect(item.reasonsDismissedAt).not.toBeNull();
  });

  it("validates the open comments only", async () => {
    const id = prItem();
    expect((await act(id, "validate")).status).toBe(200);
    const [type, , , , inputs] = startOperationPipeline.mock.calls[0];
    expect(type).toBe("validate-pr-comments");
    expect(inputs.commentUrls).toBe("u1");
    expect(getInboxItem(id)!.entries.find((e) => e.key === "u1")!.state).toBe("open");
  });

  it("refuses while an operation runs on the workspace", async () => {
    const id = prItem();
    operations.set("busy", { operation: { workspace: "feat", status: "running" } } as unknown as ManagedOperation);
    expect((await act(id, "triage")).status).toBe(409);
    expect(startOperationPipeline).not.toHaveBeenCalled();
  });

  it("refuses a triage with nothing open left on the PRs", async () => {
    const id = prItem();
    listWorkspacePullRequests.mockResolvedValue({ pullRequests: [{ ...widgets, state: "MERGED" }], problems: [] });
    expect((await act(id, "triage")).status).toBe(409);
    expect(startOperationPipeline).not.toHaveBeenCalled();
  });

  it("acts only on a PR item", async () => {
    const id = upsertInboxItem({
      source: "slack",
      key: "C1:1.0",
      section: "personal",
      title: "#general",
      url: null,
      meta: {},
    });
    expect((await act(id, "check")).status).toBe(404);
  });
});
