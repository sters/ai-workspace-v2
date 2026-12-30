import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, beforeEach, afterEach, vi } from "bun:test";
import { _resetConfig, _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";
import { getDb, _resetDb, _setDbPath } from "@/lib/db";
import { getPrSnapshot, listPrEvents, listStoredPullRequests, savePrObservation } from "@/lib/db/pr-watch";
import type { WorkspacePullRequest, RepoPullRequestRead } from "@/types/pull-request";

vi.mock("@/lib/workspace/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspace/helpers")>()),
  // `gh api user`, for the gh user's login.
  execArgs: async () => "me",
}));

import { observeRepoPr, recordPrRead, syncPrInbox } from "@/lib/pr-watcher";
const repo = { repoPath: "github.com/acme/widgets", repoName: "widgets", worktreePath: "/ws/widgets" };
const watchWorkspacePrs = (ws: string, read: Parameters<typeof observeRepoPr>[2]) => observeRepoPr(ws, repo, read);

function pr(overrides: Partial<WorkspacePullRequest> = {}): WorkspacePullRequest {
  return {
    repoName: "widgets",
    repoPath: "github.com/acme/widgets",
    worktreePath: "/ws/widgets",
    host: "github.com",
    owner: "acme",
    repo: "widgets",
    number: 7,
    url: "https://github.com/acme/widgets/pull/7",
    title: "t",
    state: "OPEN",
    isDraft: false,
    headRefName: "feat",
    headSha: "aaa",
    baseRefName: "main",
    author: "me",
    updatedAt: "",
    mergeable: "MERGEABLE",
    threads: [],
    checks: {
      checks: [],
      counts: { success: 1, failure: 0, running: 0, queued: 0, skipped: 0, cancelled: 0, unknown: 0 },
      reported: true,
    },
    ...overrides,
  };
}

describe("observeRepoPr", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("records a transition across two cycles", async () => {
    await watchWorkspacePrs("ws", async () => ({ pr: pr() }));
    await watchWorkspacePrs("ws", async () => ({ pr: pr({ state: "MERGED" }) }));
    expect(listPrEvents("ws").map((e) => e.kind)).toEqual(["merged"]);
    expect(getPrSnapshot("ws", "widgets")?.state).toBe("MERGED");
  });

  it("stops reading a PR once it is merged or closed", async () => {
    savePrObservation(
      {
        workspace: "ws",
        repoName: "widgets",
        prUrl: pr().url,
        state: "CLOSED",
        headSha: "aaa",
        ci: "passing",
        mergeable: "MERGEABLE",
        seenComments: [],
        settledComments: [],
      },
      [],
    );
    const read = vi.fn(async (): Promise<RepoPullRequestRead> => ({ pr: pr() }));
    await watchWorkspacePrs("ws", read);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps the PR it read where the tabs read it, and which time it was read", async () => {
    await watchWorkspacePrs("ws", async () => ({ pr: pr({ title: "Add cache" }) }));
    const [stored] = listStoredPullRequests("ws");
    expect(stored).toMatchObject({ repoName: "widgets", pr: { title: "Add cache" } });
    expect(Number.isNaN(Date.parse(stored.checkedAt))).toBe(false);
  });

  it("records a read made elsewhere the way a watcher pass does, and not a partial one", async () => {
    await recordPrRead("ws", { pr: pr(), problem: { repoName: "widgets", reason: "graphql failed" } });
    expect(listStoredPullRequests("ws")).toEqual([]);
    await recordPrRead("ws", { pr: pr() });
    await recordPrRead("ws", { pr: pr({ state: "MERGED" }) });
    expect(listPrEvents("ws").map((e) => e.kind)).toEqual(["merged"]);
  });

  it("skips a read whose threads and CI could not be fetched", async () => {
    await watchWorkspacePrs("ws", async () => ({ pr: pr() }));
    await watchWorkspacePrs("ws", async () => ({
      pr: pr({ checks: { checks: [], counts: pr().checks.counts, reported: false } }),
      problem: { repoName: "widgets", reason: "graphql failed" },
    }));
    await watchWorkspacePrs("ws", async () => ({ pr: pr() }));
    expect(listPrEvents("ws")).toEqual([]);
  });
});

describe("syncPrInbox", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join("/tmp", "aiw-pr-suggest-"));
    const worktree = path.join(root, "workspace", "ws", "github.com", "acme", "widgets");
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, ".git"), "gitdir: elsewhere\n");
    _resetDb();
    _resetConfig();
    setWorkspaceRoot(root);
    _setDbPath(":memory:");
    getDb();
  });
  afterEach(() => {
    _resetDb();
    _resetConfig();
    _resetWorkspaceRoot();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("leaves out the PR of a worktree removed from the workspace", async () => {
    const snapshot = {
      workspace: "ws",
      prUrl: pr().url,
      headSha: "aaa",
      ci: "passing",
      mergeable: "MERGEABLE",
      seenComments: [],
      settledComments: [],
    } as const;
    savePrObservation({ ...snapshot, repoName: "widgets", state: "MERGED" }, []);
    savePrObservation({ ...snapshot, repoName: "gadgets", state: "OPEN" }, []);
    expect((await syncPrInbox("ws")).snapshots.map((s) => s.repoName)).toEqual(["widgets"]);
  });

  it("creates no item for a workspace with nothing to show", async () => {
    savePrObservation(
      {
        workspace: "ws",
        repoName: "widgets",
        prUrl: pr().url,
        state: "OPEN",
        headSha: "aaa",
        ci: "passing",
        mergeable: "MERGEABLE",
        seenComments: [],
        settledComments: [],
      },
      [],
    );
    expect((await syncPrInbox("ws")).item).toBeNull();
  });

  it("keeps a reviewer's comment open until GitHub settles it, and failing CI as a reason while it fails", async () => {
    const url = "https://github.com/acme/widgets/pull/7#discussion_r1";
    const snapshot = {
      workspace: "ws",
      repoName: "widgets",
      prUrl: pr().url,
      state: "OPEN",
      headSha: "aaa",
      mergeable: "MERGEABLE",
      seenComments: [url],
    } as const;
    savePrObservation({ ...snapshot, ci: "failing", settledComments: [] }, [
      {
        workspace: "ws",
        repoName: "widgets",
        prUrl: pr().url,
        kind: "comment",
        author: "reviewer",
        body: "fix",
        url,
        occurredAt: "2026-11-01T00:00:00Z",
      },
    ]);
    const first = (await syncPrInbox("ws")).item!;
    expect(first.entries.map((e) => [e.url, e.state])).toEqual([[url, "open"]]);
    expect(first.reasons.map((r) => r.kind)).toEqual(["ci-failing"]);

    savePrObservation({ ...snapshot, ci: "passing", settledComments: [url] }, []);
    const settled = (await syncPrInbox("ws")).item!;
    expect(settled.entries[0]).toMatchObject({ state: "done", settledBy: "github" });
    expect(settled).toMatchObject({ reasons: [], status: "done" });
  });
});
