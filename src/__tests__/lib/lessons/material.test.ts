import { describe, expect, it } from "bun:test";
import { lessonMaterialHash, selectHumanCommits, type LessonMaterial } from "@/lib/lessons/material";
import type { PrReviewThread, WorkspacePullRequest } from "@/types/pull-request";

const commit = (oid: string, committedDate: string) => ({ oid, committedDate, messageHeadline: oid });

describe("selectHumanCommits", () => {
  const windows = [
    { startedAt: "2026-01-01T10:00:00Z", completedAt: "2026-01-01T11:00:00Z" },
    { startedAt: "2026-01-02T10:00:00Z" },
  ];

  it("keeps only commits made while no operation ran", () => {
    const picked = selectHumanCommits(
      [
        commit("during-op", "2026-01-01T10:30:00Z"),
        commit("between-ops", "2026-01-01T15:00:00Z"),
        commit("during-running-op", "2026-01-02T12:00:00Z"),
      ],
      windows,
      "2026-01-03T00:00:00Z",
    );
    expect(picked.map((c) => c.oid)).toEqual(["between-ops"]);
  });

  it("drops a commit whose date cannot be read rather than guessing who made it", () => {
    expect(selectHumanCommits([commit("x", "not a date")], [], "2026-01-03T00:00:00Z")).toEqual([]);
  });
});

describe("lessonMaterialHash", () => {
  const thread = (id: string, over: Partial<PrReviewThread> = {}): PrReviewThread => ({
    id,
    kind: "review-thread",
    isResolved: false,
    isOutdated: false,
    path: "a.ts",
    line: 1,
    comments: [
      { url: `https://example.com/${id}`, author: "alice", body: "Fix this", createdAt: "2026-01-01T00:00:00Z" },
    ],
    ...over,
  });
  const material = (pr: Partial<WorkspacePullRequest>): LessonMaterial => ({
    repoKey: "github.com/acme/widgets",
    repoName: "widgets",
    pr: {
      url: "https://example.com/pull/1",
      state: "MERGED",
      threads: [thread("a"), thread("b")],
      ...pr,
    } as WorkspacePullRequest,
    closedByArchive: false,
    events: [],
    humanCommits: [],
    findings: [],
    priorFindings: [],
  });
  const base = lessonMaterialHash(material({}));

  it("is the same when only the order, CI or line anchors moved", () => {
    const moved = material({
      updatedAt: "2026-02-01T00:00:00Z",
      mergeable: "UNKNOWN",
      threads: [thread("b", { isOutdated: true, line: null }), thread("a")],
    });
    expect(lessonMaterialHash(moved)).toBe(base);
  });

  it("changes with the PR's outcome, a resolved thread or a reply", () => {
    const reply = { url: "https://example.com/r", author: "bob", body: "Done", createdAt: "2026-01-02T00:00:00Z" };
    for (const pr of [
      { state: "CLOSED" },
      { threads: [thread("a", { isResolved: true }), thread("b")] },
      { threads: [thread("a", { comments: [...thread("a").comments, reply] }), thread("b")] },
    ]) {
      expect(lessonMaterialHash(material(pr))).not.toBe(base);
    }
  });
});
