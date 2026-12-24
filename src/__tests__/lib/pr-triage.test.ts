import { describe, expect, it } from "bun:test";
import { pickTriageTargets } from "@/lib/pr-triage";
import type { PrReviewThread, WorkspacePullRequest } from "@/types/pull-request";

function thread(id: string, urls: string[], isResolved = false): PrReviewThread {
  return {
    id,
    kind: "review-thread",
    isResolved,
    isOutdated: false,
    path: "src/a.ts",
    line: 1,
    comments: urls.map((url) => ({
      url,
      author: "reviewer",
      body: `body of ${url}`,
      createdAt: "2026-12-01T00:00:00Z",
    })),
  };
}

function pr(repoName: string, over: Partial<WorkspacePullRequest> = {}): WorkspacePullRequest {
  return {
    repoName,
    repoPath: `github.com/acme/${repoName}`,
    worktreePath: `/ws/${repoName}`,
    host: "github.com",
    owner: "acme",
    repo: repoName,
    number: 1,
    url: `https://github.com/acme/${repoName}/pull/1`,
    title: "t",
    state: "OPEN",
    isDraft: false,
    headRefName: "feat",
    headSha: "abc",
    baseRefName: "main",
    author: "me",
    updatedAt: "",
    threads: [],
    checks: { checks: [] },
    ...over,
  } as WorkspacePullRequest;
}

describe("pickTriageTargets", () => {
  it("takes the unresolved threads holding a comment, by any of their comments", () => {
    const widgets = pr("widgets", {
      threads: [thread("T1", ["u1", "u1-reply"]), thread("T2", ["u2"]), thread("T3", ["u3"], true)],
    });
    const picked = pickTriageTargets([widgets], { commentUrls: ["u1-reply", "u3"], failingRepos: [] });
    expect(picked.threads.map((t) => t.thread.id)).toEqual(["T1"]);
  });

  it("takes only the failing checks, of the failing repositories", () => {
    const failing = { name: "test", state: "failure" as const, url: "https://ci/1" };
    const widgets = pr("widgets", {
      checks: { checks: [failing, { name: "lint", state: "success", url: null }] } as WorkspacePullRequest["checks"],
    });
    const gadgets = pr("gadgets", { checks: { checks: [failing] } as WorkspacePullRequest["checks"] });
    const picked = pickTriageTargets([widgets, gadgets], { commentUrls: [], failingRepos: ["widgets"] });
    expect(picked.checks.map((c) => [c.pr.repoName, c.check.name])).toEqual([["widgets", "test"]]);
  });

  it("leaves a merged PR out, since it takes no more fixes", () => {
    const merged = pr("widgets", {
      state: "MERGED",
      threads: [thread("T1", ["u1"])],
      checks: { checks: [{ name: "test", state: "failure", url: null }] } as WorkspacePullRequest["checks"],
    });
    const picked = pickTriageTargets([merged], { commentUrls: ["u1"], failingRepos: ["widgets"] });
    expect(picked).toEqual({ threads: [], checks: [] });
  });
});
